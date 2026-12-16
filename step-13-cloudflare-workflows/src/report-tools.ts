import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ForTenant } from "./sales-db";
import { APPROVAL_EVENT, type ReportRunParams, type YearReport } from "./sales-report-workflow";
import { type TenantContext, tenantEnvelope } from "./tenant";
import { databaseError, toolError } from "./tool-result";

// Step 13: the tools that drive the generate_sales_report Workflow.
//
// start_sales_report returns a run id straight away; the Workflow does the
// minutes of work. get_report_status reads where the run is. approve_report
// sends the event the Workflow's last step waits for. Every run has a row in
// sales_reports in the company's own database, so a run id from another
// company is simply not found: the tools check that row before they ever
// touch the Workflow instance.

const STATUSES = ["queued", "running", "awaiting_approval", "published", "refused", "expired", "failed"] as const;
type Status = (typeof STATUSES)[number];

const RECORD_RUN = `
  INSERT INTO sales_reports (org_id, run_id, requested_by, report_year)
  SELECT $1, $2::uuid, $3, $4
  WHERE NOT EXISTS (SELECT 1 FROM sales_reports WHERE org_id = $1 AND run_id = $2::uuid)`;

const MARK_FAILED = `
  UPDATE sales_reports SET status = 'failed', current_step = 'failed', problem = $3, updated_at = now()
  WHERE org_id = $1 AND run_id = $2::uuid`;

const READ_RUN = `
  SELECT run_id::text AS run_id, report_year, requested_by, status, current_step, summary, problem, approver_id,
         created_at::text AS created_at, published_at::text AS published_at
  FROM sales_reports
  WHERE org_id = $1 AND ($2::uuid IS NULL OR run_id = $2::uuid)
  ORDER BY created_at DESC
  LIMIT 1`;

export const REPORT_TOOL_SQL = { RECORD_RUN, MARK_FAILED, READ_RUN };

interface RunRow {
  run_id: string;
  report_year: number;
  requested_by: string;
  status: Status;
  current_step: string;
  summary: YearReport | null;
  problem: string | null;
  approver_id: string | null;
}

const FINISHED: Status[] = ["published", "refused", "expired", "failed"];

// What the model needs, not the run's saved state: the totals and the top
// three of each list. The full report stays in Neon.
function shortReport(summary: YearReport) {
  const best = [...summary.by_month].sort((a, b) => b.revenue - a.revenue)[0];
  return {
    year: summary.year,
    orders: summary.orders,
    revenue: summary.revenue,
    best_month: best && best.revenue > 0 ? best.month : null,
    top_products: summary.top_products.slice(0, 3),
    top_customers: summary.top_customers.slice(0, 3),
  };
}

export function registerReportTools(server: McpServer, tenant: TenantContext, sales: ForTenant, workflow: Workflow<ReportRunParams>): void {
  const thisYear = new Date().getUTCFullYear();

  server.registerTool(
    "start_sales_report",
    {
      title: "Build the yearly sales report",
      description:
        "Start building the company's sales report for one calendar year in the background: orders, revenue, totals by month, and the top products and customers. Returns a run_id right away; building takes a minute or so. Then call get_report_status with the run_id until it says awaiting_approval, and an admin approves it with approve_report to publish it.",
      inputSchema: z.strictObject({
        year: z.number().int().min(2000).max(thisYear).describe(`The calendar year, e.g. ${thisYear - 1}.`),
      }),
      outputSchema: z.object({ run_id: z.string(), year: z.number(), status: z.enum(["queued"]) }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input) => {
      const runId = crypto.randomUUID();
      try {
        await sales((db) => db.query(RECORD_RUN, [runId, tenant.userId, input.year]), { write: true });
      } catch (error) {
        return databaseError(error);
      }
      try {
        await workflow.create({ id: runId, params: { envelope: tenantEnvelope(tenant), runId, year: input.year } });
      } catch (error) {
        console.error("report workflow create failed", { orgId: tenant.orgId, requestId: tenant.requestId, runId, message: (error as Error)?.message });
        await sales((db) => db.query(MARK_FAILED, [runId, "The report couldn't be started."]), { write: true }).catch(() => {});
        return toolError("The report couldn't be started just now. Try start_sales_report again in a minute.");
      }
      return {
        content: [{ type: "text" as const, text: `Started the ${input.year} sales report, run ${runId}. Check on it with get_report_status.` }],
        structuredContent: { run_id: runId, year: input.year, status: "queued" as const },
      };
    },
  );

  server.registerTool(
    "get_report_status",
    {
      title: "Check a sales report",
      description:
        "Show where one of the company's sales report runs is: its status (queued, running, awaiting_approval, published, refused, expired or failed), the step it's on, any problem and what to do about it, and once built, a short summary of the report. Leave run_id out for the company's latest report.",
      inputSchema: z.strictObject({ run_id: z.string().refine((s) => z.uuid().safeParse(s).success, { message: "run_id must be a run_id this server returned." }).optional().describe("The run_id from start_sales_report. Leave out for the latest.") }),
      outputSchema: z.object({
        run_id: z.string(),
        year: z.number(),
        status: z.enum(STATUSES),
        finished: z.boolean(),
        current_step: z.string(),
        problem: z.string().nullable(),
        report: z
          .object({
            year: z.number(),
            orders: z.number(),
            revenue: z.number(),
            best_month: z.number().nullable(),
            top_products: z.array(z.object({ sku: z.string(), name: z.string(), units: z.number(), revenue: z.number() })),
            top_customers: z.array(z.object({ customer_id: z.number(), name: z.string(), orders: z.number(), revenue: z.number() })),
          })
          .nullable(),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input) => {
      let run: RunRow | undefined;
      try {
        [run] = await sales((db) => db.query<RunRow & Record<string, unknown>>(READ_RUN, [input.run_id ?? null]));
      } catch (error) {
        return databaseError(error);
      }
      if (!run) return toolError(input.run_id ? "This company has no report run with that run_id." : "This company has no reports yet. Use start_sales_report first.");

      let problem = run.problem;
      let status = run.status;
      // The row is the company's, so now it's safe to ask the Workflow. A run
      // that errored before it could record why still gets a reason.
      if (!FINISHED.includes(status)) {
        try {
          const live = await (await workflow.get(run.run_id)).status();
          if (live.status === "errored" || live.status === "terminated") {
            status = "failed";
            problem = `The report stopped at "${run.current_step}": ${live.error?.message ?? "unknown error"}. Start a new report to try again.`;
          }
        } catch {
          // The Workflow service didn't answer; the row's status still stands.
        }
      }
      const result = {
        run_id: run.run_id,
        year: run.report_year,
        status,
        finished: FINISHED.includes(status),
        current_step: run.current_step,
        problem,
        report: run.summary ? shortReport(run.summary) : null,
      };
      const next =
        status === "awaiting_approval"
          ? " It needs an admin to approve it with approve_report."
          : status === "queued" || status === "running"
            ? " Check again in a few seconds."
            : "";
      const text = `The ${run.report_year} report (run ${run.run_id}) is ${status.replace("_", " ")}, at step "${run.current_step}".${problem ? ` ${problem}` : ""}${next}${result.report ? `\nReport: ${JSON.stringify(result.report)}` : ""}`;
      return { content: [{ type: "text" as const, text }], structuredContent: result };
    },
  );

  server.registerTool(
    "approve_report",
    {
      title: "Approve a sales report",
      description:
        "Approve one of the company's sales reports so it is published. Admins only, and only while the report's status is awaiting_approval. Show the user the report summary from get_report_status and confirm before calling.",
      inputSchema: z.strictObject({ run_id: z.string().refine((s) => z.uuid().safeParse(s).success, { message: "run_id must be a run_id this server returned." }).describe("The run_id of the report to approve.") }),
      outputSchema: z.object({ run_id: z.string(), approval_sent: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input) => {
      if (tenant.role !== "admin") return toolError("Only a company admin can approve a report. Ask an admin to approve it.");
      let run: RunRow | undefined;
      try {
        [run] = await sales((db) => db.query<RunRow & Record<string, unknown>>(READ_RUN, [input.run_id]));
      } catch (error) {
        return databaseError(error);
      }
      if (!run) return toolError("This company has no report run with that run_id.");
      if (run.status !== "awaiting_approval") {
        return toolError(`This report is ${run.status.replace("_", " ")}, so it can't be approved now.${run.status === "running" || run.status === "queued" ? " Wait until get_report_status shows awaiting_approval." : ""}`);
      }
      try {
        await (await workflow.get(run.run_id)).sendEvent({ type: APPROVAL_EVENT, payload: { approverId: tenant.userId } });
      } catch (error) {
        console.error("report approval send failed", { orgId: tenant.orgId, requestId: tenant.requestId, runId: run.run_id, message: (error as Error)?.message });
        return toolError("The approval couldn't be delivered just now. Try approve_report again in a minute.");
      }
      return {
        content: [{ type: "text" as const, text: `Approval sent for the ${run.report_year} report. It is published within a few seconds, after a last check that you are still an admin; get_report_status shows the result.` }],
        structuredContent: { run_id: run.run_id, approval_sent: true },
      };
    },
  );
}
