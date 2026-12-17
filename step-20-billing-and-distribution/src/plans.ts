// Step 20: what each call costs, and the plans' public facts.
//
// The plans themselves live in Neon (billing_plans, migration 0018), and the
// server reads a company's plan from there on every tool call. PLAN_CATALOG
// is the same three rows for the public plans page, which needs no
// database; a test checks that the two agree.
//
// Why these numbers (book lesson 17.9, value on the server, limits that
// cover costs): one unit is one tool call, about one Worker request, one
// Durable Object call and one short Neon transaction. A yearly report reads
// every order of the year in pages and keeps a Workflow alive, so it costs
// 50 units a year covered. An import writes one order per row, so it costs
// one unit per 10 rows. Free covers a trial (300 units); Pro's 5,000 and
// Team's 25,000 keep the Cloudflare and Neon bill for a busy company well
// under the price. See NOTES.md, "Plan design".

export type PlanId = "free" | "pro" | "team";
export type BillingStatus = "active" | "past_due" | "canceled";

export interface PlanFacts {
  plan_id: PlanId;
  title: string;
  plan_rank: number;
  monthly_units: number;
  price_usd_cents: number;
  summary: string;
}

export const PLAN_CATALOG: readonly PlanFacts[] = [
  { plan_id: "free", title: "Free", plan_rank: 0, monthly_units: 300, price_usd_cents: 0, summary: "For trying Stockroom: 300 units a month." },
  { plan_id: "pro", title: "Pro", plan_rank: 1, monthly_units: 5000, price_usd_cents: 1900, summary: "For one busy shop: 5,000 units a month." },
  { plan_id: "team", title: "Team", plan_rank: 2, monthly_units: 25000, price_usd_cents: 7900, summary: "For a sales team: 25,000 units a month." },
];

export const PAID_PLANS = ["pro", "team"] as const;
export type PaidPlan = (typeof PAID_PLANS)[number];

// Tools that never count and are never refused for usage: a company at its
// limit can always see its plan and upgrade.
export const UNMETERED_TOOLS = new Set(["get_my_plan", "upgrade_plan"]);

export const REPORT_UNITS_PER_YEAR = 50;
export const IMPORT_ROWS_PER_UNIT = 10;

// An action that would use at least this share of the monthly units asks
// the user to confirm first (form-mode elicitation, or the two-call
// fallback), stating how much it uses.
export const CONFIRM_SHARE = 0.1;

// Units a call uses, from its validated arguments.
export function unitsFor(tool: string, args: Record<string, unknown>): number {
  if (tool === "generate_sales_report") {
    const first = Number(args.first_year);
    const last = Number(args.last_year ?? args.first_year);
    if (Number.isInteger(first) && Number.isInteger(last) && last >= first) return REPORT_UNITS_PER_YEAR * (last - first + 1);
    return REPORT_UNITS_PER_YEAR;
  }
  if (tool === "start_sales_report") return REPORT_UNITS_PER_YEAR;
  if (tool === "bulk_import_orders") {
    const rows = typeof args.csv === "string" ? args.csv.split(/\r?\n/).filter((l) => l.trim() !== "").length - 1 : 0;
    return Math.max(1, Math.ceil(Math.max(0, rows) / IMPORT_ROWS_PER_UNIT));
  }
  return 1;
}

// Tools whose cost can be large enough to confirm. They carry the approval
// fields (confirmation_token, confirm_text) for clients without forms.
export const COST_CONFIRMED_TOOLS = new Set(["generate_sales_report", "start_sales_report"]);

export function needsCostConfirmation(units: number, monthlyUnits: number): boolean {
  return units >= Math.ceil(monthlyUnits * CONFIRM_SHARE);
}

// The calendar month usage is counted in, in UTC, and when it resets.
export function usagePeriod(at: Date = new Date()): { period: string; resetsAt: string } {
  const y = at.getUTCFullYear();
  const m = at.getUTCMonth();
  return { period: `${y}-${String(m + 1).padStart(2, "0")}`, resetsAt: new Date(Date.UTC(y, m + 1, 1)).toISOString() };
}

export function dollars(cents: number): string {
  return cents === 0 ? "free" : `$${(cents / 100).toFixed(2)} a month`;
}

export function planRank(plan: string): number {
  return PLAN_CATALOG.find((p) => p.plan_id === plan)?.plan_rank ?? 0;
}
