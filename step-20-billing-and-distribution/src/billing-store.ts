import { type BillingStatus, type PlanId, planRank } from "./plans";
import { inSharedCompany, type SharedQuery } from "./tenant-registry";

// Step 20: the company's plan, in the SHARED database (migration 0018),
// always read and written inside one company (app.tenant_id), as the
// stockroom_app connector, so row-level security keeps each company to its
// own rows. Every statement still names org_id = $1.

export interface CompanyPlan {
  plan_id: PlanId;
  title: string;
  plan_rank: number;
  monthly_units: number;
  price_usd_cents: number;
  status: BillingStatus;
  current_period_end: string | null;
}

const CURRENT_PLAN = `
  SELECT p.plan_id, p.title, p.plan_rank, p.monthly_units, p.price_usd_cents,
         coalesce(b.status, 'active') AS status,
         to_char(b.current_period_end AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS current_period_end
  FROM (SELECT $1::text AS org_id) AS c
  LEFT JOIN company_billing b ON b.org_id = c.org_id
  JOIN billing_plans p ON p.plan_id = coalesce(b.plan_id, 'free')
  WHERE c.org_id = $1`;

const CUSTOMER_OF = `SELECT stripe_customer_id FROM company_billing WHERE org_id = $1`;

const RECORD_SESSION = `
  INSERT INTO checkout_sessions (session_id, org_id, plan_id, started_by)
  SELECT $2, c.org_id, $3, $4 FROM (SELECT $1::text AS org_id) AS c WHERE c.org_id = $1`;

export async function currentPlan(shared: string, orgId: string): Promise<CompanyPlan> {
  return inSharedCompany(shared, orgId, false, async (db) => {
    const [row] = await db.query<CompanyPlan & Record<string, unknown>>(CURRENT_PLAN, [orgId]);
    if (!row) throw new Error("billing_plans has no free plan");
    return row;
  });
}

export async function stripeCustomerOf(shared: string, orgId: string): Promise<string | null> {
  return inSharedCompany(shared, orgId, false, async (db) => {
    const [row] = await db.query<{ stripe_customer_id: string | null }>(CUSTOMER_OF, [orgId]);
    return row?.stripe_customer_id ?? null;
  });
}

// Recorded right after Stripe creates the session, against the company of
// the signed-in caller. This record is the only way the webhook can tie the
// payment to a company.
export async function recordCheckoutSession(shared: string, orgId: string, sessionId: string, plan: PlanId, userId: string): Promise<void> {
  await inSharedCompany(shared, orgId, true, (db) => db.query(RECORD_SESSION, [orgId, sessionId, plan, userId]));
}

// ---------- Stripe events ----------

export interface StripeEvent {
  id: string;
  type: string;
  created: number;
  livemode?: boolean;
  data: { object: Record<string, unknown> };
}

export type EventOutcome = "applied" | "duplicate" | "older_than_applied" | "ignored";

// The parts of a subscription the server uses, mapped to a plan by its price.
export interface PriceMap {
  pro: string;
  team: string;
}

const CLAIM_EVENT = `
  INSERT INTO stripe_events (event_id, org_id, event_type, event_created, outcome)
  SELECT $2, c.org_id, $3, $4, 'ignored' FROM (SELECT $1::text AS org_id) AS c WHERE c.org_id = $1
  ON CONFLICT (event_id) DO NOTHING
  RETURNING event_id`;

const SET_EVENT_OUTCOME = `UPDATE stripe_events SET outcome = $3 WHERE org_id = $1 AND event_id = $2`;

const ENSURE_BILLING_ROW = `
  INSERT INTO company_billing (org_id) SELECT c.org_id FROM (SELECT $1::text AS org_id) AS c WHERE c.org_id = $1
  ON CONFLICT (org_id) DO NOTHING`;

// FOR UPDATE: two events for one company are applied one after the other.
const LOCK_BILLING = `SELECT applied_event_created, stripe_subscription_id FROM company_billing WHERE org_id = $1 FOR UPDATE`;

const SESSION_PLAN = `SELECT plan_id FROM checkout_sessions WHERE org_id = $1 AND session_id = $2`;

const COMPLETE_SESSION = `
  UPDATE checkout_sessions SET completed_at = coalesce(completed_at, now()), stripe_subscription_id = $3
  WHERE org_id = $1 AND session_id = $2`;

const APPLY = `
  UPDATE company_billing SET
    plan_id = $2, status = $3,
    stripe_customer_id = coalesce($4, stripe_customer_id),
    stripe_subscription_id = coalesce($5, stripe_subscription_id),
    current_period_end = coalesce(to_timestamp($6::bigint), current_period_end),
    applied_event_created = $7, plan_changes = plan_changes + 1, updated_at = now()
  WHERE org_id = $1`;

interface Change {
  plan: PlanId;
  status: BillingStatus;
  customer: string | null;
  subscription: string | null;
  periodEnd: number | null;
  session?: string;
}

const str = (v: unknown, pattern: RegExp): string | null => (typeof v === "string" && pattern.test(v) ? v : null);

function subscriptionStatus(raw: unknown): BillingStatus {
  if (raw === "active" || raw === "trialing") return "active";
  if (raw === "canceled" || raw === "incomplete_expired") return "canceled";
  return "past_due";
}

function periodEndOf(sub: Record<string, unknown>): number | null {
  if (typeof sub.current_period_end === "number") return sub.current_period_end;
  const items = (sub.items as { data?: Array<{ current_period_end?: unknown }> } | undefined)?.data ?? [];
  const ends = items.map((i) => i.current_period_end).filter((n): n is number => typeof n === "number");
  return ends.length > 0 ? Math.max(...ends) : null;
}

function planFromPrices(sub: Record<string, unknown>, prices: PriceMap): PlanId | null {
  const items = (sub.items as { data?: Array<{ price?: { id?: unknown } }> } | undefined)?.data ?? [];
  const ids = items.map((i) => i.price?.id);
  if (ids.includes(prices.team)) return "team";
  if (ids.includes(prices.pro)) return "pro";
  return null;
}

async function changeFor(db: SharedQuery, orgId: string, event: StripeEvent, prices: PriceMap, knownSubscription: string | null): Promise<Change | null> {
  const object = event.data.object;
  if (event.type === "checkout.session.completed") {
    const session = str(object.id, /^cs_(test|live)_[A-Za-z0-9]+$/);
    if (!session || object.mode !== "subscription" || object.status !== "complete") return null;
    if (object.payment_status !== "paid" && object.payment_status !== "no_payment_required") return null;
    // The plan comes from OUR record of the session, never from the event.
    const [row] = await db.query<{ plan_id: PlanId }>(SESSION_PLAN, [orgId, session]);
    if (!row) return null;
    return { plan: row.plan_id, status: "active", customer: str(object.customer, /^cus_[A-Za-z0-9]+$/), subscription: str(object.subscription, /^sub_[A-Za-z0-9]+$/), periodEnd: null, session };
  }
  if (event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted") {
    const subscription = str(object.id, /^sub_[A-Za-z0-9]+$/);
    // Only the subscription this company's checkout created.
    if (!subscription || (knownSubscription !== null && subscription !== knownSubscription)) return null;
    const status = event.type === "customer.subscription.deleted" ? "canceled" : subscriptionStatus(object.status);
    if (status === "canceled") return { plan: "free", status, customer: null, subscription, periodEnd: periodEndOf(object) };
    const plan = planFromPrices(object, prices);
    if (!plan) return null;
    return { plan, status, customer: str(object.customer, /^cus_[A-Za-z0-9]+$/), subscription, periodEnd: periodEndOf(object) };
  }
  return null;
}

// Applies one verified Stripe event to the company the webhook found from
// our own records. One transaction: claim the event id (a repeat finds it
// and stops), lock the company's billing row, skip anything older than the
// last change applied, then change the plan.
export async function applyStripeEvent(shared: string, orgId: string, event: StripeEvent, prices: PriceMap): Promise<EventOutcome> {
  return inSharedCompany(shared, orgId, true, async (db) => {
    const claimed = await db.query(CLAIM_EVENT, [orgId, event.id, event.type.slice(0, 100), event.created]);
    if (claimed.length === 0) return "duplicate";
    await db.query(ENSURE_BILLING_ROW, [orgId]);
    const [billing] = await db.query<{ applied_event_created: number; stripe_subscription_id: string | null }>(LOCK_BILLING, [orgId]);
    const change = await changeFor(db, orgId, event, prices, billing.stripe_subscription_id);
    if (!change) return "ignored";
    if (event.created < Number(billing.applied_event_created)) {
      await db.query(SET_EVENT_OUTCOME, [orgId, event.id, "older_than_applied"]);
      return "older_than_applied";
    }
    if (change.session) await db.query(COMPLETE_SESSION, [orgId, change.session, change.subscription]);
    await db.query(APPLY, [orgId, change.plan, change.status, change.customer, change.subscription, change.periodEnd, event.created]);
    await db.query(SET_EVENT_OUTCOME, [orgId, event.id, "applied"]);
    return "applied";
  });
}

// Background work (an import, a report) remembers the plan it started on.
// At each run-time check it goes on only if the company still has that plan
// or a bigger one, and the plan isn't cancelled.
export async function planStillCovers(shared: string, orgId: string, startedOn: PlanId | undefined): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (startedOn === undefined || startedOn === "free") return { ok: true };
  const plan = await currentPlan(shared, orgId);
  if (plan.plan_rank >= planRank(startedOn) && plan.status !== "canceled") return { ok: true };
  return { ok: false, reason: `the company's ${startedOn} plan ended (it is now on ${plan.title}${plan.status === "canceled" ? ", cancelled" : ""}) before this work ran` };
}
