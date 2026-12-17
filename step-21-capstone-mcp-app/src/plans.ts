// What each call costs, and the plans' public facts (self-serve billing,
// an extra; NOTES.md explains the prices).
//
// The plans themselves live in Neon (billing_plans, migration 0003), and the
// server reads a company's plan from there on every tool call. PLAN_CATALOG
// is the same three rows for the public plans page, which needs no
// database; a test checks that the two agree.
//
// One unit is one tool call: about one Worker request, one Durable Object
// call and one short Neon transaction. Stockroom Inventory has no heavy
// jobs, so every call costs the same.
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
  { plan_id: "team", title: "Team", plan_rank: 2, monthly_units: 25000, price_usd_cents: 7900, summary: "For a stockroom team: 25,000 units a month." },
];

export const PAID_PLANS = ["pro", "team"] as const;
export type PaidPlan = (typeof PAID_PLANS)[number];

// Tools that never count and are never refused for usage: a company at its
// limit can always see its plan and upgrade.
export const UNMETERED_TOOLS = new Set(["get_my_plan", "upgrade_plan"]);

// Units a call uses. Every Stockroom Inventory tool costs one unit.
export function unitsFor(_tool: string, _args: Record<string, unknown>): number {
  return 1;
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

