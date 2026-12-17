// Step 20: the two things the server does with Stripe, over Stripe's REST
// API (no SDK, so the Worker stays small):
//
// 1. createCheckoutSession: a Checkout page for one plan, for one company,
//    created on the server for a signed-in owner or admin. Payment details
//    are typed on Stripe's page, never in the chat or a widget.
// 2. verifyStripeSignature: checks the Stripe-Signature header of a webhook
//    against the endpoint's signing secret, with a five-minute tolerance.
//
// Test mode only: a live secret key is refused before any call is made.

export const SIGNATURE_TOLERANCE_SECONDS = 300;

export class StripeConfigError extends Error {}

export function assertTestKey(key: string | undefined): string {
  if (!key || !/^(sk|rk)_test_[A-Za-z0-9]+$/.test(key)) {
    throw new StripeConfigError("Stripe isn't set up in test mode on this server (STRIPE_SECRET_KEY must be an sk_test_ or rk_test_ key).");
  }
  return key;
}

export interface CheckoutRequest {
  priceId: string;
  orgId: string;
  plan: string;
  customerId: string | null;
  successUrl: string;
  cancelUrl: string;
}

export interface CheckoutSession {
  id: string;
  url: string;
}

export async function createCheckoutSession(secretKey: string | undefined, request: CheckoutRequest): Promise<CheckoutSession> {
  const key = assertTestKey(secretKey);
  if (!/^price_[A-Za-z0-9]+$/.test(request.priceId)) throw new StripeConfigError(`No Stripe price is set for the ${request.plan} plan on this server.`);
  const form = new URLSearchParams({
    mode: "subscription",
    "line_items[0][price]": request.priceId,
    "line_items[0][quantity]": "1",
    success_url: request.successUrl,
    cancel_url: request.cancelUrl,
    // For people reading the Stripe dashboard. The webhook never trusts
    // these: it finds the company from the session id we store.
    client_reference_id: request.orgId,
    "metadata[plan]": request.plan,
  });
  if (request.customerId) form.set("customer", request.customerId);
  const response = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/x-www-form-urlencoded",
      "Idempotency-Key": crypto.randomUUID(),
    },
    body: form,
  });
  const body = (await response.json().catch(() => ({}))) as { id?: string; url?: string; error?: { message?: string } };
  if (!response.ok || typeof body.id !== "string" || typeof body.url !== "string") {
    // Stripe's message can name the price or the key's mode; it holds no card data.
    throw new Error(`Stripe refused the Checkout session (${response.status}): ${body.error?.message ?? "no message"}`);
  }
  if (!/^cs_test_[A-Za-z0-9]+$/.test(body.id) || !body.url.startsWith("https://checkout.stripe.com/")) {
    throw new Error("Stripe returned a Checkout session that isn't a test-mode session.");
  }
  return { id: body.id, url: body.url };
}

// Stripe signs `${timestamp}.${raw body}` with HMAC-SHA256 and the
// endpoint's signing secret, and sends `t=<timestamp>,v1=<hex>[,v1=...]`.
export async function verifyStripeSignature(
  rawBody: string,
  header: string | null,
  secret: string | undefined,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!secret) return { ok: false, reason: "no webhook signing secret is set" };
  if (!header) return { ok: false, reason: "no Stripe-Signature header" };
  let timestamp: number | null = null;
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const [k, v] = part.split("=", 2).map((s) => s?.trim());
    if (k === "t" && /^\d{1,12}$/.test(v ?? "")) timestamp = Number(v);
    else if (k === "v1" && /^[0-9a-f]{64}$/.test(v ?? "")) signatures.push(v!);
  }
  if (timestamp === null || signatures.length === 0) return { ok: false, reason: "the signature header is malformed" };
  if (Math.abs(nowSeconds - timestamp) > SIGNATURE_TOLERANCE_SECONDS) return { ok: false, reason: "the signature is too old" };
  const expected = await hmacHex(secret, `${timestamp}.${rawBody}`);
  if (!signatures.some((s) => sameHex(s, expected))) return { ok: false, reason: "the signature doesn't match" };
  return { ok: true };
}

export async function signStripePayload(secret: string, rawBody: string, timestamp: number): Promise<string> {
  return `t=${timestamp},v1=${await hmacHex(secret, `${timestamp}.${rawBody}`)}`;
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message)));
  return Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("");
}

// Compares every character, so the time taken doesn't reveal where two
// signatures first differ.
function sameHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
