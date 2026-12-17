import { applyStripeEvent, type StripeEvent } from "./billing-store";
import { verifyStripeSignature } from "./stripe";
import { lookupBillingCompany } from "./tenant-registry";

// Step 20: POST /stripe/webhook, where Stripe tells the server that a
// Checkout payment succeeded or a subscription changed or ended.
//
// 1. The signature is checked against STRIPE_WEBHOOK_SECRET over the raw
//    body, before the body is even parsed. No valid signature, no change.
// 2. Live-mode events are refused: this step runs in Stripe test mode only.
// 3. The company comes from our own record of the Checkout session (or the
//    subscription that session created), through the one narrow lookup in
//    tenant-registry.ts. Metadata, client_reference_id and anything else in
//    the event that names a company are ignored.
// 4. applyStripeEvent then works inside that company only: each event id
//    once, and never an event older than the last change applied.
//
// Stripe retries any answer that isn't 2xx, so only a failure we expect to
// clear (the database didn't answer) gets a 500. An event for a session we
// never created gets 200 "unknown", because retrying can't fix it.

const HANDLED = new Set(["checkout.session.completed", "customer.subscription.updated", "customer.subscription.deleted"]);
const MAX_BODY_BYTES = 256 * 1024;

export async function handleStripeWebhook(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) return Response.json({ error: "too large" }, { status: 413 });
  const verified = await verifyStripeSignature(raw, request.headers.get("Stripe-Signature"), env.STRIPE_WEBHOOK_SECRET);
  if (!verified.ok) {
    console.error("stripe webhook refused", { reason: verified.reason });
    return Response.json({ error: `Signature check failed: ${verified.reason}.` }, { status: 400 });
  }
  let event: StripeEvent;
  try {
    event = JSON.parse(raw) as StripeEvent;
  } catch {
    return Response.json({ error: "The body isn't JSON." }, { status: 400 });
  }
  if (typeof event.id !== "string" || !/^evt_[A-Za-z0-9]+$/.test(event.id) || typeof event.type !== "string" || !Number.isInteger(event.created) || typeof event.data?.object !== "object") {
    return Response.json({ error: "Not a Stripe event." }, { status: 400 });
  }
  if (event.livemode === true) return Response.json({ error: "This server takes Stripe test-mode events only." }, { status: 400 });
  if (!HANDLED.has(event.type)) return Response.json({ received: true, outcome: "not_handled" });

  const stripeId = event.data.object.id;
  const log = { event: event.id, type: event.type };
  try {
    const orgId = typeof stripeId === "string" ? await lookupBillingCompany(env.HYPERDRIVE.connectionString, stripeId) : null;
    if (!orgId) {
      console.log("stripe event for no known company", log);
      return Response.json({ received: true, outcome: "unknown" });
    }
    const outcome = await applyStripeEvent(env.HYPERDRIVE.connectionString, orgId, event, { pro: env.STRIPE_PRICE_PRO, team: env.STRIPE_PRICE_TEAM });
    console.log("stripe event handled", { ...log, org_id: orgId, outcome });
    return Response.json({ received: true, outcome });
  } catch (error) {
    console.error("stripe event failed", { ...log, code: (error as { code?: string })?.code });
    return Response.json({ error: "Try again later." }, { status: 500 });
  }
}
