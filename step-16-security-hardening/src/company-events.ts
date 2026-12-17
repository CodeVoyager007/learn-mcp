import { DurableObject } from "cloudflare:workers";
import type { EventName, Occurrence } from "./events";
import { findMembership } from "./memberships";
import { tenantObjectName } from "./tenant";

// Step 15: one CompanyEvents Durable Object per company, named org:<orgId>
// by tenantObjectName(..., { scope: "company" }). It holds the company's
// webhook subscriptions and remembers which event went to which
// subscription, so a retried publish never sends a copy.
//
// Why per company and not per user (in UserState): every event here is a
// company event. With subscriptions spread over each user's object, the
// publisher would have to find every subscribed user for every event. One
// object per company is one place to fan out. The cost: it holds every
// member's subscriptions, so each subscription records its user, and the
// user's membership is checked again at every delivery.

export const MAX_SUBSCRIPTIONS = 50;
export const MAX_TTL_MS = 24 * 60 * 60 * 1000;
const SEND_TIMEOUT_MS = 5000;

export interface SubscriptionGrant {
  id: string;
  refreshBefore: string;
}

export type SubscribeOutcome = { ok: true; grant: SubscriptionGrant } | { ok: false; code: number; message: string; data?: Record<string, unknown> };

export interface DeliveryReport {
  sent: number;
  skipped: number;
  failed: number;
  removed: number;
}

export class CompanyEvents extends DurableObject<Env> {
  private readonly sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS subscription (
        id         TEXT PRIMARY KEY,
        user_id    TEXT NOT NULL,
        name       TEXT NOT NULL,
        url        TEXT NOT NULL,
        secret     TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        last_error TEXT,
        UNIQUE (user_id, name, url)
      );
      CREATE TABLE IF NOT EXISTS delivery (
        subscription_id TEXT NOT NULL,
        event_id        TEXT NOT NULL,
        state           TEXT NOT NULL CHECK (state IN ('sending', 'sent')),
        PRIMARY KEY (subscription_id, event_id)
      );
    `);
  }

  // Adds a webhook subscription, or renews the caller's existing one for the
  // same event and URL. The endpoint must answer a signed verification
  // challenge first, so a subscriber can't point events at someone else.
  async subscribe(input: { userId: string; name: EventName; url: string; secret: string; ttlMs: number | null }): Promise<SubscribeOutcome> {
    const existing = this.sql.exec<{ id: string }>("SELECT id FROM subscription WHERE user_id = ? AND name = ? AND url = ?", input.userId, input.name, input.url).toArray()[0];
    if (!existing) {
      const count = this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM subscription").one().n;
      if (count >= MAX_SUBSCRIPTIONS) return { ok: false, code: -32025, message: "ResourceExhausted", data: { limit: "subscriptions", max: MAX_SUBSCRIPTIONS } };
    }
    const challenge = crypto.randomUUID();
    const check = await sendSigned(input.url, input.secret, crypto.randomUUID(), JSON.stringify({ type: "verification", challenge }), null);
    if (!check.ok || !check.body.includes(challenge)) {
      return { ok: false, code: -32027, message: "CallbackEndpointError", data: { reason: check.ok ? "challenge_failed" : check.reason } };
    }
    const ttl = Math.min(input.ttlMs ?? MAX_TTL_MS, MAX_TTL_MS);
    const expires = Date.now() + ttl;
    const id = existing?.id ?? `sub_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    this.sql.exec(
      "INSERT INTO subscription (id, user_id, name, url, secret, expires_at) VALUES (?, ?, ?, ?, ?, ?) " +
        "ON CONFLICT (user_id, name, url) DO UPDATE SET secret = excluded.secret, expires_at = excluded.expires_at, last_error = NULL",
      id,
      input.userId,
      input.name,
      input.url,
      input.secret,
      expires,
    );
    return { ok: true, grant: { id, refreshBefore: new Date(expires).toISOString() } };
  }

  // Removes the caller's own subscription. Another user's can't be named.
  unsubscribe(userId: string, name: EventName, url: string): boolean {
    const row = this.sql.exec<{ id: string }>("SELECT id FROM subscription WHERE user_id = ? AND name = ? AND url = ?", userId, name, url).toArray()[0];
    if (!row) return false;
    this.ctx.storage.transactionSync(() => {
      this.sql.exec("DELETE FROM delivery WHERE subscription_id = ?", row.id);
      this.sql.exec("DELETE FROM subscription WHERE id = ?", row.id);
    });
    return true;
  }

  listFor(userId: string): { id: string; name: string; url: string; refreshBefore: string }[] {
    return this.sql
      .exec<{ id: string; name: string; url: string; expires_at: number }>("SELECT id, name, url, expires_at FROM subscription WHERE user_id = ? ORDER BY id", userId)
      .toArray()
      .map((r) => ({ id: r.id, name: r.name, url: r.url, refreshBefore: new Date(r.expires_at).toISOString() }));
  }

  // Sends each event to every live subscription for it. The orgId must be
  // this object's own company (checked against the object's name), and each
  // subscriber must still be a member right now, or the subscription ends.
  async deliver(orgId: string, events: Occurrence[]): Promise<DeliveryReport> {
    const report: DeliveryReport = { sent: 0, skipped: 0, failed: 0, removed: 0 };
    if (this.ctx.id.name !== undefined && this.ctx.id.name !== tenantObjectName({ orgId, userId: "" }, { scope: "company" })) {
      throw new Error("This object belongs to another company");
    }
    this.sql.exec("DELETE FROM subscription WHERE expires_at <= ?", Date.now());
    const subs = this.sql.exec<{ id: string; user_id: string; name: string; url: string; secret: string }>("SELECT id, user_id, name, url, secret FROM subscription").toArray();
    const stillMember = new Map<string, boolean>();
    for (const sub of subs) {
      if (!stillMember.has(sub.user_id)) stillMember.set(sub.user_id, (await findMembership(this.env.AUTH_DB, sub.user_id, orgId)) !== null);
      if (!stillMember.get(sub.user_id)) {
        this.unsubscribe(sub.user_id, sub.name as EventName, sub.url);
        report.removed++;
        continue;
      }
      for (const event of events.filter((e) => e.name === sub.name)) {
        // Claim the pair before sending, so an overlapping publish of the
        // same event skips it. A failed send releases the claim for a retry.
        const claimed = this.sql.exec("INSERT INTO delivery (subscription_id, event_id, state) VALUES (?, ?, 'sending') ON CONFLICT DO NOTHING", sub.id, event.eventId).rowsWritten;
        if (claimed === 0) {
          report.skipped++;
          continue;
        }
        const result = await sendSigned(sub.url, sub.secret, event.eventId, JSON.stringify(event), sub.id);
        if (result.ok) {
          this.sql.exec("UPDATE delivery SET state = 'sent' WHERE subscription_id = ? AND event_id = ?", sub.id, event.eventId);
          report.sent++;
        } else {
          this.sql.exec("DELETE FROM delivery WHERE subscription_id = ? AND event_id = ?", sub.id, event.eventId);
          this.sql.exec("UPDATE subscription SET last_error = ? WHERE id = ?", result.reason, sub.id);
          report.failed++;
        }
      }
    }
    return report;
  }
}

export function companyEventsFor(namespace: DurableObjectNamespace<CompanyEvents>, orgId: string): DurableObjectStub<CompanyEvents> {
  return namespace.get(namespace.idFromName(tenantObjectName({ orgId, userId: "" }, { scope: "company" })));
}

// ---- Webhooks ----

// A callback URL this server will send to: https, the default port, no
// user name or password, and a host that is a public name, not an IP in a
// private, loopback or link-local range and not a local-only name. Checked
// here in the code, not left to the platform. Redirects are never followed.
export function webhookUrlProblem(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return "the callback URL isn't a valid URL";
  }
  if (url.protocol !== "https:") return "the callback URL must use https";
  if (url.username || url.password) return "the callback URL can't carry a user name or password";
  if (url.port && url.port !== "443") return "the callback URL must use the default https port";
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (isPrivateAddress(host)) return "the callback URL can't point to a private, loopback or link-local address";
  if (host === "localhost" || /\.(localhost|local|internal|lan|home\.arpa|intranet|corp)$/.test(host) || !host.includes(".")) {
    return "the callback URL must be a public host name";
  }
  return null;
}

function isPrivateAddress(host: string): boolean {
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
  }
  if (host.includes(":")) {
    // Any IPv6 literal: loopback, unique local, link-local, mapped IPv4 and
    // the rest are refused alike. Subscribers use a host name.
    return true;
  }
  return false;
}

// "whsec_" + base64 of 24 to 64 random bytes (Standard Webhooks).
export function secretProblem(secret: string): string | null {
  if (!secret.startsWith("whsec_")) return "the secret must start with whsec_";
  try {
    const bytes = atob(secret.slice(6)).length;
    if (bytes < 24 || bytes > 64) return "the secret must hold 24 to 64 random bytes";
  } catch {
    return "the secret must be base64 after whsec_";
  }
  return null;
}

// Standard Webhooks signature: base64 HMAC-SHA256 of "id.timestamp.body".
export async function signWebhook(secret: string, id: string, timestamp: number, body: string): Promise<string> {
  const keyBytes = Uint8Array.from(atob(secret.slice(6)), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${timestamp}.${body}`));
  return `v1,${btoa(String.fromCharCode(...new Uint8Array(mac)))}`;
}

async function sendSigned(url: string, secret: string, id: string, body: string, subscriptionId: string | null): Promise<{ ok: true; body: string } | { ok: false; reason: string }> {
  const problem = webhookUrlProblem(url);
  if (problem) return { ok: false, reason: "connection_refused" };
  const sentAt = Math.floor(Date.now() / 1000); // Unix seconds, as Standard Webhooks wants
  try {
    const response = await fetch(url, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      headers: {
        "Content-Type": "application/json",
        "webhook-id": id,
        "webhook-timestamp": `${sentAt}`,
        "webhook-signature": await signWebhook(secret, id, sentAt, body),
        ...(subscriptionId && { "X-MCP-Subscription-Id": subscriptionId }),
      },
      body,
    });
    if (response.status >= 300 && response.status < 400) return { ok: false, reason: "http_4xx" };
    if (!response.ok) return { ok: false, reason: response.status >= 500 ? "http_5xx" : "http_4xx" };
    return { ok: true, body: (await response.text()).slice(0, 2000) };
  } catch (error) {
    return { ok: false, reason: (error as Error)?.name === "TimeoutError" ? "timeout" : "connection_refused" };
  }
}
