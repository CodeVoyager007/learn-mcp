import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { type Approve, approvalFields } from "./approvals";
import { inSpan } from "./observability";
import type { ForTenant } from "./sales-db";
import { APPROVAL_EVENT, type ReportRunParams, type YearReport, yearsPeriod } from "./sales-report-workflow";
import { type TenantContext, tenantEnvelope } from "./tenant";
import { databaseError, toolError } from "./tool-result";
import { widget } from "./widgets";
import type { PlanId } from "./plans";

// The tools that drive the sales report Workflow.
//
// Step 13: start_sales_report returns a run id straight away, the Workflow
// does the work, get_report_status reads where the run is, and
// approve_report sends the event the last step waits for.
//
// Step 14: generate_sales_report is the same job as an MCP task (see
// src/report-tasks.ts). Clients without the Tasks extension get a plain
// result from it instead, and the two step 13 tools keep working for them.
//
// Every run has a row in sales_reports in the company's own database, so a
// run id from another company is simply not found: the tools check that row
// before they ever touch the Workflow instance.

export const STATUSES = ["queued", "running", "awaiting_confirmation", "awaiting_approval", "published", "refused", "expired", "failed", "cancelled"] as const;
export type Status = (typeof STATUSES)[number];
export const FINISHED: Status[] = ["published", "refused", "expired", "failed", "cancelled"];
export const MAX_YEARS = 5;

const RECORD_RUN = `
  INSERT INTO sales_reports (org_id, run_id, requested_by, report_year, period_start, period_end)
  SELECT $1, $2::uuid, $3, extract(year FROM $4::date)::int, $4::date, $5::date
  WHERE NOT EXISTS (SELECT 1 FROM sales_reports WHERE org_id = $1 AND run_id = $2::uuid)`;

const MARK_FAILED = `
  UPDATE sales_reports SET status = 'failed', current_step = 'failed', problem = $3, updated_at = now()
  WHERE org_id = $1 AND run_id = $2::uuid`;

const READ_RUN = `
  SELECT run_id::text AS run_id, report_year, period_start::text AS period_start, period_end::text AS period_end,
         requested_by, status, current_step, summary, problem, question, approver_id,
         to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
         to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at
  FROM sales_reports
  WHERE org_id = $1 AND ($2::uuid IS NULL OR run_id = $2::uuid)
  ORDER BY created_at DESC
  LIMIT 1`;

export const REPORT_TOOL_SQL = { RECORD_RUN, MARK_FAILED, READ_RUN };

export interface RunRow {
  run_id: string;
  report_year: number;
  period_start: string;
  period_end: string;
  requested_by: string;
  status: Status;
  current_step: string;
  summary: YearReport | null;
  problem: string | null;
  question: string | null;
  approver_id: string | null;
  created_at: string;
  updated_at: string;
}

export const ShortReport = z.object({
  from: z.string(),
  to: z.string(),
  orders: z.number(),
  revenue: z.number(),
  best_month: z.string().nullable(),
  top_products: z.array(z.object({ sku: z.string(), name: z.string(), units: z.number(), revenue: z.number() })),
  top_customers: z.array(z.object({ customer_id: z.number(), name: z.string(), orders: z.number(), revenue: z.number() })),
});

export const RunStatus = z.object({
  run_id: z.string(),
  period: z.string(),
  status: z.enum(STATUSES),
  finished: z.boolean(),
  current_step: z.string(),
  problem: z.string().nullable(),
  report: ShortReport.nullable(),
});
export type RunStatus = z.infer<typeof RunStatus>;

// What the model needs, not the run's saved state: the totals and the top
// three of each list. The full report stays in Neon.
export function shortReport(summary: YearReport): z.infer<typeof ShortReport> {
  const best = [...summary.by_month].sort((a, b) => b.revenue - a.revenue)[0];
  return {
    from: summary.from,
    to: summary.to,
    orders: summary.orders,
    revenue: summary.revenue,
    best_month: best && best.revenue > 0 ? best.month : null,
    top_products: summary.top_products.slice(0, 3),
    top_customers: summary.top_customers.slice(0, 3),
  };
}

function periodLabel(run: Pick<RunRow, "period_start" | "period_end">): string {
  const first = run.period_start.slice(0, 4);
  const last = String(Number(run.period_end.slice(0, 4)) - 1);
  return first === last ? first : `${first} to ${last}`;
}

export async function readRun(sales: ForTenant, runId: string | null): Promise<RunRow | undefined> {
  const [run] = await sales((db) => db.query<RunRow & Record<string, unknown>>(READ_RUN, [runId]));
  return run;
}

// Records the run, then creates the Workflow instance with the same id. The
// instance id IS the run id, and (step 14) the task id.
export async function startReportRun(
  sales: ForTenant,
  workflow: Workflow<ReportRunParams>,
  tenant: TenantContext,
  firstYear: number,
  lastYear: number,
  // Step 20: the plan the run started on, so a cancellation stops it.
  startedOnPlan?: PlanId,
): Promise<{ ok: true; runId: string } | { ok: false; message: string }> {
  const runId = crypto.randomUUID();
  const { from, to } = yearsPeriod(firstYear, lastYear);
  await sales((db) => db.query(RECORD_RUN, [runId, tenant.userId, from, to]), { write: true });
  try {
    await inSpan("workflow.create", { workflow: "sales-report", request_id: tenant.requestId }, () =>
      workflow.create({ id: runId, params: { envelope: tenantEnvelope(tenant), runId, from, to, ...(startedOnPlan && { startedOnPlan }) } }),
    );
  } catch (error) {
    console.error("report workflow create failed", { orgId: tenant.orgId, requestId: tenant.requestId, runId, message: (error as Error)?.message });
    await sales((db) => db.query(MARK_FAILED, [runId, "The report couldn't be started."]), { write: true }).catch(() => {});
    return { ok: false, message: "The report couldn't be started just now. Try again in a minute." };
  }
  return { ok: true, runId };
}

// The run as the tools show it: the row's status, corrected by the Workflow
// instance when it errored or was terminated before it could record why.
export async function describeRun(run: RunRow, workflow: Workflow<ReportRunParams>): Promise<RunStatus> {
  let problem = run.problem ?? (run.status === "awaiting_confirmation" ? run.question : null);
  let status = run.status;
  if (!FINISHED.includes(status)) {
    try {
      const live = await (await workflow.get(run.run_id)).status();
      if (live.status === "errored") {
        status = "failed";
        problem = `The report stopped at "${run.current_step}": ${live.error?.message ?? "unknown error"}. Start a new report to try again.`;
      } else if (live.status === "terminated") {
        status = "cancelled";
        problem = problem ?? "The report was cancelled.";
      }
    } catch {
      // The Workflow service didn't answer; the row's status still stands.
    }
  }
  return {
    run_id: run.run_id,
    period: periodLabel(run),
    status,
    finished: FINISHED.includes(status),
    current_step: run.current_step,
    problem,
    report: run.summary ? shortReport(run.summary) : null,
  };
}

export function statusText(s: RunStatus): string {
  const next =
    s.status === "awaiting_approval"
      ? " It's built, and needs an admin to approve it with approve_report before it's published."
      : s.status === "awaiting_confirmation"
        ? " It's waiting for the user to confirm the size."
        : s.status === "queued" || s.status === "running"
          ? " Check again in a few seconds."
          : "";
  return `The ${s.period} report (run ${s.run_id}) is ${s.status.replace("_", " ")}, at step "${s.current_step}".${s.problem ? ` ${s.problem}` : ""}${next}${s.report ? `\nReport: ${JSON.stringify(s.report)}` : ""}`;
}

export const GenerateInput = z
  .strictObject({
    first_year: z.number().int().min(2000).describe("The first calendar year, e.g. 2026."),
    last_year: z.number().int().min(2000).optional().describe(`The last calendar year, up to ${MAX_YEARS} years after first_year. Leave out for one year.`),
    // Step 20: a report that uses a large share of the plan asks first.
    ...approvalFields,
  })
  .refine((i) => (i.last_year ?? i.first_year) >= i.first_year, { message: "last_year can't be before first_year" })
  .refine((i) => (i.last_year ?? i.first_year) - i.first_year < MAX_YEARS, { message: `A report covers at most ${MAX_YEARS} years.` })
  .refine((i) => (i.last_year ?? i.first_year) <= new Date().getUTCFullYear(), { message: "The report can't cover a future year." });

export function registerReportTools(
  server: McpServer,
  tenant: TenantContext,
  sales: ForTenant,
  workflow: Workflow<ReportRunParams>,
  approve?: Approve,
  planOf?: () => Promise<PlanId>,
): void {
  const thisYear = new Date().getUTCFullYear();
  const reportWidget = { ui: { resourceUri: widget("task-status").uri } };

  // Step 14. A client that declared the Tasks extension never reaches this
  // handler for generate_sales_report: src/report-tasks.ts answers it with a
  // task handle first. Every other client gets this plain result.
  server.registerTool(
    "generate_sales_report",
    {
      title: "Generate a sales report",
      description: `Build the company's sales report for one or more whole calendar years (up to ${MAX_YEARS}): orders, revenue, totals by month, and the top products and customers. Runs in the background as a task when the chat supports MCP Tasks; otherwise it returns a run_id to check with get_report_status. A report longer than a year first asks the user to confirm its size. When built, an admin approves it with approve_report to publish it.`,
      inputSchema: GenerateInput,
      outputSchema: RunStatus,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      _meta: reportWidget,
    },
    async (input) => {
      let started;
      try {
        started = await startReportRun(sales, workflow, tenant, input.first_year, input.last_year ?? input.first_year, await planOf?.());
      } catch (error) {
        return databaseError(error);
      }
      if (!started.ok) return toolError(started.message);
      const run = await readRun(sales, started.runId);
      const status = await describeRun(run!, workflow);
      return {
        content: [{ type: "text" as const, text: `${statusText(status)}\nThis chat doesn't track tasks, so call get_report_status with run_id ${status.run_id} to follow it.` }],
        structuredContent: status,
      };
    },
  );

  server.registerTool(
    "start_sales_report",
    {
      title: "Build the yearly sales report",
      description:
        "Start building the company's sales report for one calendar year in the background: orders, revenue, totals by month, and the top products and customers. Returns a run_id right away; building takes a minute or so. Then call get_report_status with the run_id until it says awaiting_approval, and an admin approves it with approve_report to publish it.",
      inputSchema: z.strictObject({
        year: z.number().int().min(2000).max(thisYear).describe(`The calendar year, e.g. ${thisYear - 1}.`),
        ...approvalFields,
      }),
      outputSchema: z.object({ run_id: z.string(), year: z.number(), status: z.enum(["queued"]) }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input) => {
      let started;
      try {
        started = await startReportRun(sales, workflow, tenant, input.year, input.year, await planOf?.());
      } catch (error) {
        return databaseError(error);
      }
      if (!started.ok) return toolError(started.message);
      return {
        content: [{ type: "text" as const, text: `Started the ${input.year} sales report, run ${started.runId}. Check on it with get_report_status.` }],
        structuredContent: { run_id: started.runId, year: input.year, status: "queued" as const },
      };
    },
  );

  server.registerTool(
    "get_report_status",
    {
      title: "Check a sales report",
      description:
        "Show where one of the company's sales report runs is: its status (queued, running, awaiting_confirmation, awaiting_approval, published, refused, expired, failed or cancelled), the step it's on, any problem and what to do about it, and once built, a short summary of the report. Leave run_id out for the company's latest report.",
      inputSchema: z.strictObject({ run_id: z.string().max(36).refine((s) => z.uuid().safeParse(s).success, { message: "run_id must be a run_id this server returned." }).optional().describe("The run_id from start_sales_report or generate_sales_report. Leave out for the latest.") }),
      outputSchema: RunStatus,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: reportWidget,
    },
    async (input) => {
      let run: RunRow | undefined;
      try {
        run = await readRun(sales, input.run_id ?? null);
      } catch (error) {
        return databaseError(error);
      }
      if (!run) return toolError(input.run_id ? "This company has no report run with that run_id." : "This company has no reports yet. Use start_sales_report first.");
      const status = await describeRun(run, workflow);
      return { content: [{ type: "text" as const, text: statusText(status) }], structuredContent: status };
    },
  );

  server.registerTool(
    "approve_report",
    {
      title: "Approve a sales report",
      description:
        "Approve one of the company's sales reports so it is published. Admins only, and only while the report's status is awaiting_approval. Show the user the report summary from get_report_status first; the server then asks them to type publish, because a published report can't be withdrawn.",
      inputSchema: z.strictObject({ run_id: z.string().max(36).refine((s) => z.uuid().safeParse(s).success, { message: "run_id must be a run_id this server returned." }).describe("The run_id of the report to approve."), ...approvalFields }),
      outputSchema: z.object({ run_id: z.string(), approval_sent: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input, ctx) => {
      if (tenant.role !== "admin") return toolError("Only a company admin can approve a report. Ask an admin to approve it.");
      let run: RunRow | undefined;
      try {
        run = await readRun(sales, input.run_id);
      } catch (error) {
        return databaseError(error);
      }
      if (!run) return toolError("This company has no report run with that run_id.");
      if (run.status !== "awaiting_approval") {
        return toolError(`This report is ${run.status.replace("_", " ")}, so it can't be approved now.${run.status === "running" || run.status === "queued" ? " Wait until get_report_status shows awaiting_approval." : ""}`);
      }
      if (approve) {
        const approval = await approve(ctx, {
          tool: "approve_report",
          args: input,
          word: "publish",
          summary: `This publishes the ${periodLabel(run)} sales report to the company. A published report can't be withdrawn.`,
        });
        if (!approval.approved) return approval.result;
      }
      try {
        await inSpan("workflow.send_event", { workflow: "sales-report", event: APPROVAL_EVENT, request_id: tenant.requestId }, async () =>
          (await workflow.get(run!.run_id)).sendEvent({ type: APPROVAL_EVENT, payload: { approverId: tenant.userId } }),
        );
      } catch (error) {
        console.error("report approval send failed", { orgId: tenant.orgId, requestId: tenant.requestId, runId: run.run_id, message: (error as Error)?.message });
        return toolError("The approval couldn't be delivered just now. Try approve_report again in a minute.");
      }
      return {
        content: [{ type: "text" as const, text: `Approval sent for the ${periodLabel(run)} report. It is published within a few seconds, after a last check that you are still an admin; get_report_status shows the result.` }],
        structuredContent: { run_id: run.run_id, approval_sent: true },
      };
    },
  );
}
