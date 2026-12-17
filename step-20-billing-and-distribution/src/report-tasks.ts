import { type McpServer, ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/server";
import { z } from "zod";
import { describeRun, FINISHED, GenerateInput, readRun, type RunRow, type RunStatus, startReportRun, statusText } from "./report-tools";
import type { ForTenant } from "./sales-db";
import { type ReportRunParams, SIZE_ANSWER_EVENT, type SizeAnswerEvent } from "./sales-report-workflow";
import type { TenantContext } from "./tenant";
import { toolError } from "./tool-result";
import type { WriteVerdict } from "./user-state";
import { rateLimitedMessage } from "./write-limit";
import { meterTaskStart, type UsageDeps } from "./billing-tools";
import { currentPlan } from "./billing-store";

// Step 14: the sales report as an MCP task (the Tasks extension,
// io.modelcontextprotocol/tasks).
//
// - The task id IS the Workflow instance id, which is also the run id of the
//   report's row in sales_reports. Nothing about a task lives in the Worker's
//   memory, so any copy of the Worker can answer tasks/get.
// - Every task method first reads the run's row from the caller's company
//   (row-level security). A task id from another company is not found, with
//   the same error as an id that doesn't exist.
// - tasks/get maps the run to a task: working, input_required (a report
//   longer than a year waits for the user to confirm its size), completed
//   (the report is built), failed, or cancelled.
// - tasks/update delivers the size answer to the Workflow, only from the user
//   who started the task. tasks/cancel terminates the Workflow run.

export const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";
export const CONFIRM_KEY = "confirm_size";
const TTL_MS = 7 * 24 * 60 * 60 * 1000;
const POLL_MS = 2000;

type TaskStatus = "working" | "input_required" | "completed" | "failed" | "cancelled";

// The CallToolResult that generate_sales_report would have returned, which a
// completed task carries as its result.
function toolResultFor(status: RunStatus) {
  return { content: [{ type: "text", text: statusText(status) }], structuredContent: status };
}

export function taskFor(run: RunRow, status: RunStatus): Record<string, unknown> {
  const base = { taskId: run.run_id, createdAt: run.created_at, lastUpdatedAt: run.updated_at, ttlMs: TTL_MS, pollIntervalMs: POLL_MS };
  let state: TaskStatus;
  if (status.status === "awaiting_confirmation") state = "input_required";
  else if (status.status === "awaiting_approval" || status.status === "published") state = "completed";
  else if (status.status === "cancelled") state = "cancelled";
  else if (FINISHED.includes(status.status)) state = "failed";
  else state = "working";

  const statusMessage = status.problem ?? status.current_step;
  if (state === "input_required") {
    return {
      ...base,
      status: state,
      statusMessage,
      inputRequests: {
        [CONFIRM_KEY]: {
          method: "elicitation/create",
          params: {
            mode: "form",
            message: run.question ?? "This report covers more than a year. Build it?",
            requestedSchema: {
              type: "object",
              properties: { confirm: { type: "boolean", title: "Build the report", description: "Yes to build it, no to cancel it." } },
              required: ["confirm"],
            },
          },
        },
      },
    };
  }
  if (state === "completed") return { ...base, status: state, statusMessage, result: toolResultFor(status) };
  if (state === "failed") return { ...base, status: state, statusMessage, error: { code: ProtocolErrorCode.InternalError, message: statusMessage } };
  return { ...base, status: state, statusMessage };
}

const unknownTask = () => new ProtocolError(ProtocolErrorCode.InvalidParams, "Unknown task. Check the taskId, or start a new report.");

async function runFor(sales: ForTenant, taskId: string): Promise<RunRow> {
  if (!z.uuid().safeParse(taskId).success) throw unknownTask();
  const run = await readRun(sales, taskId);
  if (!run) throw unknownTask();
  return run;
}

const CANCEL_RUN = `
  UPDATE sales_reports SET status = 'cancelled', current_step = 'cancelled', problem = $3, updated_at = now()
  WHERE org_id = $1 AND run_id = $2::uuid AND status NOT IN ('published', 'refused', 'expired', 'failed', 'cancelled', 'awaiting_approval')`;

export const TASK_SQL = { CANCEL_RUN };

// Registers tasks/get, tasks/update and tasks/cancel on this request's
// server, and advertises the extension in server/discover.
export function registerReportTasks(server: McpServer, tenant: TenantContext, sales: ForTenant, workflow: Workflow<ReportRunParams>): void {
  const low = server.server;

  low.setRequestHandler("tasks/get", { params: z.object({ taskId: z.string().max(100) }) }, async (params) => {
    const run = await runFor(sales, params.taskId);
    return { resultType: "complete", ...taskFor(run, await describeRun(run, workflow)) };
  });

  // The SDK lifts a request's inputResponses out of its params (they are the
  // same field the 2026-07-28 multi-round-trip retries use) and hands them
  // over as ctx.mcpReq.inputResponses: the bare ElicitResult per key.
  low.setRequestHandler(
    "tasks/update",
    { params: z.object({ taskId: z.string().max(100) }) },
    async (params, ctx) => {
      const run = await runFor(sales, params.taskId);
      // Only the user who started the task answers it. The tenant already
      // proved they are still a member of this company on this request.
      if (run.requested_by !== tenant.userId) throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Only the user who started this report can answer it.");
      const responses = (ctx.mcpReq as { inputResponses?: Record<string, unknown> }).inputResponses ?? {};
      const response = responses[CONFIRM_KEY];
      // Responses for unknown or already-answered keys are ignored.
      if (response === undefined || run.status !== "awaiting_confirmation") return { resultType: "complete" };
      const parsed = z.object({ action: z.enum(["accept", "decline", "cancel"]), content: z.object({ confirm: z.boolean() }).partial().optional() }).safeParse(response);
      if (!parsed.success) throw new ProtocolError(ProtocolErrorCode.InvalidParams, `The ${CONFIRM_KEY} answer must be an elicitation result.`);
      await sendSizeAnswer(workflow, run.run_id, tenant, parsed.data.action === "accept" && parsed.data.content?.confirm === true);
      return { resultType: "complete" };
    },
  );

  low.setRequestHandler("tasks/cancel", { params: z.object({ taskId: z.string().max(100) }) }, async (params) => {
    const run = await runFor(sales, params.taskId);
    if (run.requested_by !== tenant.userId && tenant.role !== "admin") {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Only the user who started this report, or an admin, can cancel it.");
    }
    if (FINISHED.includes(run.status) || run.status === "awaiting_approval") return { resultType: "complete" };
    try {
      await (await workflow.get(run.run_id)).terminate();
    } catch (error) {
      // Already finished in the engine: nothing left to stop.
      console.error("report terminate failed", { orgId: tenant.orgId, requestId: tenant.requestId, runId: run.run_id, message: (error as Error)?.message });
    }
    await sales((db) => db.query(CANCEL_RUN, [run.run_id, "Cancelled at the user's request."]), { write: true });
    return { resultType: "complete" };
  });

  low.registerCapabilities({ extensions: { [TASKS_EXTENSION]: {} } });

  // The same answer for clients without Tasks (Claude and ChatGPT today):
  // a plain tool, with the same rule that only the user who started the
  // report answers it.
  server.registerTool(
    "answer_report_size",
    {
      title: "Confirm a long sales report",
      description:
        "Answer the question a sales report longer than a year asks before it is built: confirm true to build it, false to cancel it. Only the user who started the report can answer, and only while get_report_status shows awaiting_confirmation. Ask the user first; don't answer for them.",
      inputSchema: z.strictObject({ run_id: z.string().max(36).refine((s) => z.uuid().safeParse(s).success, { message: "run_id must be a run_id this server returned." }).describe("The report's run_id."), confirm: z.boolean().describe("true builds the report, false cancels it.") }),
      outputSchema: z.object({ run_id: z.string(), answer_sent: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input) => {
      const run = await readRun(sales, input.run_id).catch(() => undefined);
      if (!run) return toolError("This company has no report run with that run_id.");
      if (run.requested_by !== tenant.userId) return toolError("Only the user who started this report can answer it.");
      if (run.status !== "awaiting_confirmation") return toolError(`This report is ${run.status.replace("_", " ")}, so there is nothing to confirm.`);
      await sendSizeAnswer(workflow, run.run_id, tenant, input.confirm);
      return {
        content: [{ type: "text" as const, text: input.confirm ? "Confirmed: the report is being built now. Check it with get_report_status." : "The report will be cancelled." }],
        structuredContent: { run_id: run.run_id, answer_sent: true },
      };
    },
  );
}

async function sendSizeAnswer(workflow: Workflow<ReportRunParams>, runId: string, tenant: TenantContext, confirm: boolean): Promise<void> {
  const answer: SizeAnswerEvent = { confirm, userId: tenant.userId };
  await (await workflow.get(runId)).sendEvent({ type: SIZE_ANSWER_EVENT, payload: answer });
}

// ---------------------------------------------------------------------------
// Creating the task. The SDK checks every tools/call result against the
// CallToolResult shape, which a task handle isn't. So for a client that
// declared the Tasks extension, generate_sales_report is answered here,
// before the MCP handler, with a CreateTaskResult. Every other client falls
// through to the normal tool, which returns a plain result.

interface RpcBody {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: { name?: string; arguments?: unknown; _meta?: Record<string, unknown> };
}

function clientWantsTasks(body: RpcBody): boolean {
  const caps = body.params?._meta?.["io.modelcontextprotocol/clientCapabilities"] as { extensions?: Record<string, unknown> } | undefined;
  return caps?.extensions?.[TASKS_EXTENSION] !== undefined;
}

export async function maybeStartReportTask(
  request: Request,
  tenant: TenantContext,
  deps: { sales: ForTenant; workflow: Workflow<ReportRunParams>; checkWrite: () => Promise<WriteVerdict>; billing?: UsageDeps },
): Promise<Response | null> {
  if (request.method !== "POST" || request.headers.get("Mcp-Method") !== "tools/call" || request.headers.get("Mcp-Name") !== "generate_sales_report") return null;
  let body: RpcBody;
  try {
    body = (await request.clone().json()) as RpcBody;
  } catch {
    return null;
  }
  if (body.method !== "tools/call" || body.params?.name !== "generate_sales_report" || !clientWantsTasks(body)) return null;
  const input = GenerateInput.safeParse(body.params.arguments ?? {});
  // Bad arguments: let the normal handler give its usual validation error.
  if (!input.success) return null;

  const reply = (result: Record<string, unknown>) => Response.json({ jsonrpc: "2.0", id: body.id ?? null, result });
  const verdict = await deps.checkWrite();
  if (!verdict.allowed) return reply({ ...toolError(rateLimitedMessage(verdict)) });
  // Step 20: the plan check. A report big enough to confirm goes to the
  // normal handler, which asks the user first (a task can't).
  let plan: Awaited<ReturnType<typeof currentPlan>> | undefined;
  if (deps.billing) {
    let charged;
    try {
      charged = await meterTaskStart(deps.billing, "generate_sales_report", input.data);
      plan = await currentPlan(deps.billing.shared, tenant.orgId);
    } catch {
      return reply({ ...toolError("The plan check didn't answer just now, so nothing was done. Try the same call again in a moment.") });
    }
    if (charged === "use_normal_handler") return null;
    if (charged) return reply({ ...charged });
  }

  let started;
  try {
    started = await startReportRun(deps.sales, deps.workflow, tenant, input.data.first_year, input.data.last_year ?? input.data.first_year, plan?.plan_id);
  } catch {
    return reply({ ...toolError("The sales database didn't answer just now. Try the same call again in a moment.") });
  }
  if (!started.ok) return reply({ ...toolError(started.message) });
  const run = await readRun(deps.sales, started.runId);
  const task = taskFor(run!, await describeRun(run!, deps.workflow));
  // The task row and the Workflow instance exist before this answer is sent.
  return reply({ resultType: "task", ...task });
}
