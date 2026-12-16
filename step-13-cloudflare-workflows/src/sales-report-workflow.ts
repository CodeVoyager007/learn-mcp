import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { companyDatabase, currentRole } from "./background-tenant";
import type { TenantEnvelope } from "./tenant";

// Step 13: the year-end sales report, as a Cloudflare Workflow bound to this
// same Worker.
//
// Durable execution: every step.do() result is saved. If the Worker crashes
// or a step fails and is retried, the run resumes after the last finished
// step instead of starting over. So all real work (database reads and
// writes) happens INSIDE named steps, and each step is safe to run twice.
// Code between steps may run again on replay, so it only does pure work.
//
// The run's params are the tenant envelope, the run id and the year. Each
// step reaches Neon through the tenant router for that company.

export interface ReportRunParams {
  envelope: TenantEnvelope;
  runId: string;
  year: number;
}

export interface YearReport {
  year: number;
  orders: number;
  revenue: number;
  by_month: { month: number; orders: number; revenue: number }[];
  top_products: { sku: string; name: string; units: number; revenue: number }[];
  top_customers: { customer_id: number; name: string; orders: number; revenue: number }[];
}

export interface ApprovalEvent {
  approverId: string;
}

export const APPROVAL_EVENT = "report-approved";
export const PAGE_SIZE = 500;
const MAX_PAGES = 200; // 100,000 orders: far beyond a year of Stockroom's sales
const TOP = 10;

// Totals for one page of orders. Plain objects, because a step's result is
// saved as structured data.
interface PageTotals {
  months: Record<string, { orders: number; revenue: number }>;
  products: Record<string, { name: string; units: number; revenue: number }>;
  customers: Record<string, { name: string; orders: number; revenue: number }>;
}

const SET_STEP = `
  UPDATE sales_reports SET status = $3, current_step = $4, updated_at = now()
  WHERE org_id = $1 AND run_id = $2::uuid AND status IN ('queued', 'running')`;

// One page of the year's orders (keyset on order_id), with their lines.
const ORDER_PAGE = `
  WITH page AS (
    SELECT order_id, ordered_on, customer_id FROM orders
    WHERE org_id = $1 AND ordered_on >= make_date($2::int, 1, 1) AND ordered_on < make_date($2::int + 1, 1, 1) AND order_id > $3::bigint
    ORDER BY order_id
    LIMIT $4::int)
  SELECT p.order_id, extract(month FROM p.ordered_on)::int AS month, p.customer_id, cu.name AS customer,
         pr.sku, pr.name AS product, i.quantity, (i.quantity * i.unit_price)::float8 AS revenue
  FROM page AS p
  JOIN customers AS cu ON cu.org_id = $1 AND cu.customer_id = p.customer_id
  JOIN order_items AS i ON i.org_id = $1 AND i.order_id = p.order_id
  JOIN products AS pr ON pr.org_id = $1 AND pr.product_id = i.product_id
  ORDER BY p.order_id`;

const SAVE_SUMMARY = `
  UPDATE sales_reports SET summary = $3::jsonb, status = 'awaiting_approval', current_step = 'waiting for an admin to approve', updated_at = now()
  WHERE org_id = $1 AND run_id = $2::uuid AND status IN ('queued', 'running', 'awaiting_approval')`;

const FINISH = `
  UPDATE sales_reports SET status = $3, current_step = $4, problem = $5, approver_id = $6,
         published_at = CASE WHEN $3 = 'published' THEN coalesce(published_at, now()) END, updated_at = now()
  WHERE org_id = $1 AND run_id = $2::uuid AND status NOT IN ('published', 'refused', 'expired', 'failed')`;

export const REPORT_SQL = { SET_STEP, ORDER_PAGE, SAVE_SUMMARY, FINISH };

const money = (n: number) => Math.round(n * 100) / 100;
const STEP_RETRY = { retries: { limit: 3, delay: "5 seconds", backoff: "exponential" }, timeout: "2 minutes" } as const;

export class SalesReportWorkflow extends WorkflowEntrypoint<Env, ReportRunParams> {
  override async run(event: WorkflowEvent<ReportRunParams>, step: WorkflowStep) {
    const { envelope, runId, year } = event.payload;
    try {
      await step.do("mark the run as started", STEP_RETRY, () => this.setStep(envelope, runId, "running", "reading orders"));

      // Read the year in pages, one step per page, so a failure re-reads one
      // page instead of the whole year. On replay, finished pages come back
      // from saved results without touching Neon.
      const pages: PageTotals[] = [];
      let after = 0;
      for (let page = 1; page <= MAX_PAGES; page++) {
        const result = await step.do(`read orders, page ${page}`, STEP_RETRY, () => this.readPage(envelope, runId, year, after, page));
        pages.push(result.totals);
        if (result.lastOrderId === null) break;
        after = result.lastOrderId;
      }

      const summary = await step.do("compute the totals", async () => mergeTotals(year, pages));

      // A write: the user who asked must still be a member right now.
      const saved = await step.do("save the report", STEP_RETRY, () => this.saveReport(envelope, runId, summary));
      if (!saved.ok) return { status: "refused", reason: saved.reason };

      // Paused here, using no CPU, until approve_report sends the event, or
      // for at most 7 days.
      let approval: { payload: ApprovalEvent };
      try {
        approval = await step.waitForEvent<ApprovalEvent>("wait for approval", { type: APPROVAL_EVENT, timeout: "7 days" });
      } catch {
        await step.do("mark the report as expired", STEP_RETRY, () =>
          this.finish(envelope, runId, "expired", "expired", "No admin approved the report within 7 days. Start a new report.", null),
        );
        return { status: "expired" };
      }

      return await step.do("publish the report", STEP_RETRY, () => this.publish(envelope, runId, approval.payload.approverId));
    } catch (error) {
      // A step ran out of retries. Record a plain reason for get_report_status.
      const reason = `A step failed after its retries: ${(error as Error)?.message ?? "unknown error"}. Start a new report to try again.`.slice(0, 500);
      await step.do("record the failure", STEP_RETRY, () => this.finish(envelope, runId, "failed", "failed", reason, null));
      throw error;
    }
  }

  private async setStep(envelope: TenantEnvelope, runId: string, status: string, label: string): Promise<void> {
    const sales = await companyDatabase(this.env, envelope);
    await sales((db) => db.query(SET_STEP, [runId, status, label]), { write: true });
  }

  private async readPage(envelope: TenantEnvelope, runId: string, year: number, after: number, page: number) {
    const sales = await companyDatabase(this.env, envelope);
    const rows = await sales(
      async (db) => {
        await db.query(SET_STEP, [runId, "running", `reading orders, page ${page}`]);
        return db.query<{ order_id: number; month: number; customer_id: number; customer: string; sku: string; product: string; quantity: number; revenue: number }>(
          ORDER_PAGE,
          [year, after, PAGE_SIZE],
        );
      },
      { write: true },
    );
    const totals: PageTotals = { months: {}, products: {}, customers: {} };
    const seen = new Set<number>();
    for (const r of rows) {
      const revenue = Number(r.revenue);
      const month = (totals.months[r.month] ??= { orders: 0, revenue: 0 });
      const customer = (totals.customers[r.customer_id] ??= { name: r.customer, orders: 0, revenue: 0 });
      const product = (totals.products[r.sku] ??= { name: r.product, units: 0, revenue: 0 });
      if (!seen.has(r.order_id)) {
        seen.add(r.order_id);
        month.orders += 1;
        customer.orders += 1;
      }
      month.revenue += revenue;
      customer.revenue += revenue;
      product.units += r.quantity;
      product.revenue += revenue;
    }
    const lastOrderId = seen.size < PAGE_SIZE ? null : Math.max(...seen);
    return { totals, lastOrderId };
  }

  private async saveReport(envelope: TenantEnvelope, runId: string, summary: YearReport): Promise<{ ok: true } | { ok: false; reason: string }> {
    if ((await currentRole(this.env, envelope.userId, envelope.orgId)) === null) {
      const reason = "The user who asked for this report is no longer a member of the company, so it was not saved.";
      await this.finish(envelope, runId, "refused", "refused", reason, null);
      return { ok: false, reason };
    }
    const sales = await companyDatabase(this.env, envelope);
    await sales((db) => db.query(SAVE_SUMMARY, [runId, JSON.stringify(summary)]), { write: true });
    return { ok: true };
  }

  // Right before publishing: is the approver STILL an admin, and the person
  // who asked STILL a member? Both read from D1 now. If either lost the
  // right since the approval, the run ends as refused, with the reason.
  private async publish(envelope: TenantEnvelope, runId: string, approverId: string): Promise<{ status: string; reason?: string }> {
    const approverRole = await currentRole(this.env, approverId, envelope.orgId);
    const starterRole = await currentRole(this.env, envelope.userId, envelope.orgId);
    let reason: string | null = null;
    if (approverRole !== "admin") reason = "The admin who approved it is no longer an admin of the company, so the report was not published.";
    else if (starterRole === null) reason = "The user who asked for this report is no longer a member of the company, so it was not published.";
    if (reason) {
      await this.finish(envelope, runId, "refused", "refused", reason, null);
      return { status: "refused", reason };
    }
    await this.finish(envelope, runId, "published", "published", null, approverId);
    return { status: "published" };
  }

  private async finish(envelope: TenantEnvelope, runId: string, status: string, label: string, problem: string | null, approvedBy: string | null): Promise<void> {
    const sales = await companyDatabase(this.env, envelope);
    await sales((db) => db.query(FINISH, [runId, status, label, problem, approvedBy]), { write: true });
  }
}

// Pure: adds the page totals together. Safe to run on replay.
export function mergeTotals(year: number, pages: PageTotals[]): YearReport {
  const months = new Map<number, { orders: number; revenue: number }>();
  const products = new Map<string, { name: string; units: number; revenue: number }>();
  const customers = new Map<number, { name: string; orders: number; revenue: number }>();
  for (const page of pages) {
    for (const [m, v] of Object.entries(page.months)) {
      const t = months.get(Number(m)) ?? { orders: 0, revenue: 0 };
      months.set(Number(m), { orders: t.orders + v.orders, revenue: t.revenue + v.revenue });
    }
    for (const [sku, v] of Object.entries(page.products)) {
      const t = products.get(sku) ?? { name: v.name, units: 0, revenue: 0 };
      products.set(sku, { name: v.name, units: t.units + v.units, revenue: t.revenue + v.revenue });
    }
    for (const [id, v] of Object.entries(page.customers)) {
      const t = customers.get(Number(id)) ?? { name: v.name, orders: 0, revenue: 0 };
      customers.set(Number(id), { name: v.name, orders: t.orders + v.orders, revenue: t.revenue + v.revenue });
    }
  }
  const by_month = Array.from({ length: 12 }, (_, i) => {
    const t = months.get(i + 1) ?? { orders: 0, revenue: 0 };
    return { month: i + 1, orders: t.orders, revenue: money(t.revenue) };
  });
  return {
    year,
    orders: by_month.reduce((sum, m) => sum + m.orders, 0),
    revenue: money(by_month.reduce((sum, m) => sum + m.revenue, 0)),
    by_month,
    top_products: [...products.entries()]
      .map(([sku, v]) => ({ sku, name: v.name, units: v.units, revenue: money(v.revenue) }))
      .sort((a, b) => b.revenue - a.revenue || a.sku.localeCompare(b.sku))
      .slice(0, TOP),
    top_customers: [...customers.entries()]
      .map(([customer_id, v]) => ({ customer_id, name: v.name, orders: v.orders, revenue: money(v.revenue) }))
      .sort((a, b) => b.revenue - a.revenue || a.customer_id - b.customer_id)
      .slice(0, TOP),
  };
}

