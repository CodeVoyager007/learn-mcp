// Step 20: billing. The six attacks the step asks to prove impossible, plus
// the webhook's signature checks, the upgrade flow (URL-mode elicitation and
// the plain-link fallback), cost confirmation, limit messages and tenant
// isolation. Stripe's API is the stand-in in vitest.config.ts; webhooks are
// signed here with the test signing secret, exactly as Stripe signs them.
import { env, exports } from "cloudflare:workers";
import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../src/index";
import { planStillCovers } from "../src/billing-store";
import { companyUsageFor } from "../src/company-usage";
import type { ImportQueueBody } from "../src/order-imports";
import { PLAN_CATALOG, usagePeriod } from "../src/plans";
import { assertTestKey, signStripePayload, verifyStripeSignature } from "../src/stripe";
import { addMember, type Caller, callTool, META, mintToken, newUser, ownerSql, seedSales, setPlan } from "./helpers";

const SIGNING_SECRET = "whsec_test_only_signing_secret";
const IMPORT_QUEUE = "learn-mcp-step-20-dev-order-imports";
const rand = () => crypto.randomUUID().replace(/-/g, "").slice(0, 20);
const now = () => Math.floor(Date.now() / 1000);

// ---------- helpers ----------

let nextId = 20_000;
async function send(caller: Caller, name: string, args: Record<string, unknown>, options: { caps?: Record<string, unknown>; retry?: Record<string, unknown> } = {}) {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      Host: "localhost",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": "tools/call",
      "Mcp-Name": name,
      Authorization: `Bearer ${caller.token}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: nextId++,
      method: "tools/call",
      params: { name, arguments: args, ...options.retry, _meta: { ...META, "io.modelcontextprotocol/clientCapabilities": options.caps ?? {} } },
    }),
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (await response.json()) as any;
}

async function postEvent(event: Record<string, unknown>, options: { secret?: string; timestamp?: number; header?: string | null } = {}) {
  const raw = JSON.stringify(event);
  const header = options.header !== undefined ? options.header : await signStripePayload(options.secret ?? SIGNING_SECRET, raw, options.timestamp ?? now());
  const response = await exports.default.fetch("http://localhost/stripe/webhook", {
    method: "POST",
    headers: { Host: "localhost", "Content-Type": "application/json", ...(header !== null && { "Stripe-Signature": header }) },
    body: raw,
  });
  return { status: response.status, body: (await response.json()) as { outcome?: string; error?: string } };
}

// upgrade_plan from a client without URL elicitation: the session id is in the link.
async function checkout(admin: Caller, plan: "pro" | "team" = "pro"): Promise<string> {
  const result = await callTool(admin, "upgrade_plan", { plan });
  expect(result.isError, result.content[0].text).toBeFalsy();
  const id = /checkout\.stripe\.com\/c\/pay\/(cs_test_[A-Za-z0-9]+)/.exec(result.content[0].text)?.[1];
  expect(id).toBeDefined();
  return id!;
}

function completed(sessionId: string, options: { created?: number; nameCompany?: string; subscription?: string } = {}) {
  return {
    id: `evt_${rand()}`,
    object: "event",
    type: "checkout.session.completed",
    created: options.created ?? now(),
    livemode: false,
    data: {
      object: {
        id: sessionId,
        object: "checkout.session",
        mode: "subscription",
        status: "complete",
        payment_status: "paid",
        customer: `cus_${rand()}`,
        subscription: options.subscription ?? `sub_${rand()}`,
        // An attacker's hope: that the server trusts these. It doesn't.
        client_reference_id: options.nameCompany ?? null,
        metadata: options.nameCompany ? { org_id: options.nameCompany, plan: "team" } : {},
      },
    },
  };
}

function subscriptionEvent(type: "customer.subscription.updated" | "customer.subscription.deleted", subscription: string, created: number, price = "price_testpro", status = "active") {
  return {
    id: `evt_${rand()}`,
    object: "event",
    type,
    created,
    livemode: false,
    data: { object: { id: subscription, object: "subscription", status: type.endsWith("deleted") ? "canceled" : status, items: { data: [{ price: { id: price }, current_period_end: created + 30 * 86400 }] } } },
  };
}

async function billingRow(orgId: string) {
  const [row] = await ownerSql().query("SELECT plan_id, status, plan_changes, stripe_subscription_id FROM company_billing WHERE org_id = $1", [orgId]);
  return row as { plan_id: string; status: string; plan_changes: number; stripe_subscription_id: string | null } | undefined;
}

const usage = (orgId: string) => companyUsageFor(env.COMPANY_USAGE, orgId);

// ---------- plans ----------

describe("plans", () => {
  it("keeps the three plans in Neon, the same as the public plans page", async () => {
    const rows = await ownerSql().query("SELECT plan_id, title, plan_rank, monthly_units, price_usd_cents, summary FROM billing_plans ORDER BY plan_rank");
    expect(rows).toEqual(PLAN_CATALOG.map((p) => ({ ...p })));
  });

  it("forces row-level security on every billing table", async () => {
    const rows = await ownerSql().query(
      `SELECT c.relname AS name, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced FROM pg_class c
       WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1::text[])`,
      [["billing_plans", "company_billing", "checkout_sessions", "stripe_events"]],
    );
    expect(rows).toHaveLength(4);
    for (const row of rows) expect(row, String(row.name)).toMatchObject({ enabled: true, forced: true });
  });

  it("refuses a live Stripe key before any call", () => {
    expect(() => assertTestKey("sk_live_abc123")).toThrow(/test mode/);
    expect(() => assertTestKey(undefined)).toThrow(/test mode/);
    expect(assertTestKey("rk_test_abc123")).toBe("rk_test_abc123");
  });

  it("serves a public plans page with no checkout on it", async () => {
    const page = await exports.default.fetch("http://localhost/billing", { headers: { Host: "localhost" } });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("Pro");
    expect(html).toContain("5,000 units a month");
    expect(html).not.toMatch(/<form|checkout\.stripe\.com|card number/i);
  });
});

// ---------- the webhook's own checks ----------

describe("Stripe webhook signature", () => {
  it("checks the signature over the raw body, with a five-minute window", async () => {
    const body = '{"id":"evt_1"}';
    const t = now();
    const header = await signStripePayload(SIGNING_SECRET, body, t);
    expect(await verifyStripeSignature(body, header, SIGNING_SECRET, t)).toEqual({ ok: true });
    expect(await verifyStripeSignature(`${body} `, header, SIGNING_SECRET, t)).toMatchObject({ ok: false });
    expect(await verifyStripeSignature(body, header, SIGNING_SECRET, t + 301)).toMatchObject({ ok: false, reason: expect.stringMatching(/too old/) });
  });

  it("refuses unsigned, wrongly signed, stale and live-mode events, and changes nothing", async () => {
    const admin = await newUser("sig-admin");
    const session = await checkout(admin);
    expect((await postEvent(completed(session), { header: null })).status).toBe(400);
    expect((await postEvent(completed(session), { secret: "whsec_someone_else" })).status).toBe(400);
    expect((await postEvent(completed(session), { timestamp: now() - 600 })).status).toBe(400);
    expect((await postEvent({ ...completed(session), livemode: true })).status).toBe(400);
    expect(await billingRow(admin.orgId)).toBeUndefined();
  });

  it("acknowledges an event for a session it never created, and changes nothing", async () => {
    const reply = await postEvent(completed(`cs_test_${rand()}`));
    expect(reply).toEqual({ status: 200, body: { received: true, outcome: "unknown" } });
  });
});

// ---------- the six attacks ----------

describe("billing can't be tricked", () => {
  it("refuses an upgrade by a member who isn't an owner or admin, and creates no checkout", async () => {
    const admin = await newUser("up-admin");
    const member = await newUser("up-member");
    await addMember(admin.orgId, member.userId, "member");
    const asMember = { ...member, orgId: admin.orgId, token: await mintToken(member.userId, admin.orgId) };
    const refused = await callTool(asMember, "upgrade_plan", { plan: "team" });
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toMatch(/Forbidden \(403\): only a company owner or admin/);
    expect(await ownerSql().query("SELECT 1 FROM checkout_sessions WHERE org_id = $1", [admin.orgId])).toHaveLength(0);
  });

  it("changes only the company the session was recorded for, whatever the metadata says", async () => {
    const a = await newUser("company-a");
    const b = await newUser("company-b");
    const session = await checkout(a, "pro");
    const reply = await postEvent(completed(session, { nameCompany: b.orgId }));
    expect(reply.body.outcome).toBe("applied");
    expect(await billingRow(a.orgId)).toMatchObject({ plan_id: "pro", status: "active" });
    expect(await billingRow(b.orgId)).toBeUndefined();
    // The plan is the one recorded with the session (pro), not the metadata's "team".
    expect((await callTool(b, "get_my_plan", {})).structuredContent).toMatchObject({ plan_id: "free" });
  });

  it("applies the same event once, even when it arrives twice at the same moment", async () => {
    const admin = await newUser("dupe-admin");
    const event = completed(await checkout(admin));
    const replies = await Promise.all([postEvent(event), postEvent(event)]);
    expect(replies.map((r) => r.body.outcome).sort()).toEqual(["applied", "duplicate"]);
    expect((await postEvent(event)).body.outcome).toBe("duplicate");
    expect(await billingRow(admin.orgId)).toMatchObject({ plan_id: "pro", plan_changes: 1 });
  });

  it("doesn't let an older event undo a newer one", async () => {
    const admin = await newUser("order-admin");
    const subscription = `sub_${rand()}`;
    const t = now();
    await postEvent(completed(await checkout(admin), { created: t - 300, subscription }));
    expect((await postEvent(subscriptionEvent("customer.subscription.deleted", subscription, t - 100))).body.outcome).toBe("applied");
    // Stripe can deliver out of order: an "active" update from before the cancellation.
    expect((await postEvent(subscriptionEvent("customer.subscription.updated", subscription, t - 200))).body.outcome).toBe("older_than_applied");
    expect(await billingRow(admin.orgId)).toMatchObject({ plan_id: "free", status: "canceled", plan_changes: 2 });
  });

  it("counts twenty simultaneous calls one at a time, so none goes past the limit", async () => {
    const admin = await newUser("burst-admin");
    const { period } = usagePeriod();
    await usage(admin.orgId).consume(period, 295, 300);
    const results = await Promise.all(Array.from({ length: 20 }, () => callTool(admin, "list_my_companies", {})));
    const refused = results.filter((r) => r.isError && /Monthly limit reached/.test(r.content[0].text));
    expect(results.length - refused.length).toBe(5);
    expect(refused).toHaveLength(15);
    expect((await usage(admin.orgId).view(period)).used).toBe(300);
  });

  it("stops a queued import at its run-time check after the subscription is cancelled", async () => {
    const admin = await newUser("cancel-admin");
    await seedSales(admin.orgId);
    const subscription = `sub_${rand()}`;
    await postEvent(completed(await checkout(admin), { created: now() - 60, subscription }));
    const [{ customer_id: customerId }] = await ownerSql().query("SELECT customer_id FROM customers WHERE org_id = $1 AND name = 'Karachi Foods'", [admin.orgId]);
    const importId = crypto.randomUUID();
    await ownerSql().query("INSERT INTO order_imports (org_id, import_id, requested_by, total_rows, batches) VALUES ($1, $2, $3, 2, 1)", [admin.orgId, importId, admin.userId]);
    const ordersBefore = Number((await ownerSql().query("SELECT count(*) AS n FROM orders WHERE org_id = $1", [admin.orgId]))[0].n);

    // The import was queued on Pro; then the subscription ends before it runs.
    await postEvent(subscriptionEvent("customer.subscription.deleted", subscription, now()));
    const body: ImportQueueBody = {
      envelope: { orgId: admin.orgId, userId: admin.userId, requestId: crypto.randomUUID() },
      importId,
      part: 1,
      rows: [
        { line: 2, cells: [String(customerId), "RICE-5", "2", ""] },
        { line: 3, cells: [String(customerId), "RICE-5", "1", ""] },
      ],
      startedOnPlan: "pro",
    };
    const batch = createMessageBatch(IMPORT_QUEUE, [{ id: `m-${rand()}`, timestamp: new Date(), attempts: 1, body }]);
    const ctx = createExecutionContext();
    await (worker.queue as ExportedHandlerQueueHandler<Env>)(batch as MessageBatch<unknown>, env, ctx);
    await getQueueResult(batch, ctx);

    const [imp] = await ownerSql().query("SELECT status, stop_reason, rows_created, rows_failed FROM order_imports WHERE org_id = $1 AND import_id = $2", [admin.orgId, importId]);
    expect(imp).toMatchObject({ status: "stopped", rows_created: 0, rows_failed: 2 });
    expect(imp.stop_reason).toMatch(/pro plan ended/);
    expect(Number((await ownerSql().query("SELECT count(*) AS n FROM orders WHERE org_id = $1", [admin.orgId]))[0].n)).toBe(ordersBefore);
  });

  it("lets queued report work go on only while the plan it started on still covers it", async () => {
    const admin = await newUser("report-plan");
    await setPlan(admin.orgId, "team");
    expect(await planStillCovers(env.HYPERDRIVE.connectionString, admin.orgId, "pro")).toEqual({ ok: true });
    await setPlan(admin.orgId, "free", "canceled");
    expect(await planStillCovers(env.HYPERDRIVE.connectionString, admin.orgId, "pro")).toMatchObject({ ok: false, reason: expect.stringMatching(/pro plan ended/) });
    // Work started on Free has no paid plan to lose.
    expect(await planStillCovers(env.HYPERDRIVE.connectionString, admin.orgId, "free")).toEqual({ ok: true });
  });
});

// ---------- the upgrade flow ----------

describe("upgrade_plan", () => {
  it("opens Stripe Checkout with a URL-mode elicitation, and the plan changes only when the webhook arrives", async () => {
    const admin = await newUser("url-admin");
    const caps = { elicitation: { form: {}, url: {} } };
    const first = await send(admin, "upgrade_plan", { plan: "team" }, { caps });
    const request = first.result?.inputRequests?.checkout;
    expect(first.result?.resultType).toBe("input_required");
    expect(request?.method).toBe("elicitation/create");
    expect(request?.params).toMatchObject({ mode: "url", url: expect.stringMatching(/^https:\/\/checkout\.stripe\.com\/c\/pay\/cs_test_/) });
    expect(request.params.requestedSchema).toBeUndefined();
    const sessionId = /cs_test_[A-Za-z0-9]+/.exec(request.params.url)![0];

    // The server asked Stripe, in test mode, for the team price, for this company.
    const sent = (await (await fetch("https://stripe.test/requests")).json()) as Array<{ authorization: string; form: Record<string, string> }>;
    const mine = sent.find((r) => r.form.client_reference_id === admin.orgId)!;
    expect(mine).toMatchObject({ authorization: "Bearer sk_test_standin", form: { mode: "subscription", "line_items[0][price]": "price_testteam" } });

    const retry = { inputResponses: { checkout: { action: "accept" } }, requestState: first.result.requestState };
    const before = await send(admin, "upgrade_plan", { plan: "team" }, { caps, retry });
    expect(before.result.content[0].text).toMatch(/^Not changed yet/);
    await postEvent(completed(sessionId));
    const after = await send(admin, "upgrade_plan", { plan: "team" }, { caps, retry });
    expect(after.result.content[0].text).toMatch(/^Done: this company is on the Team plan/);
  });

  it("gives a plain checkout link to a client without URL elicitation, and refuses a forged state", async () => {
    const admin = await newUser("link-admin");
    const result = await callTool(admin, "upgrade_plan", { plan: "pro" });
    expect(result.content[0].text).toMatch(/Checkout link .*: https:\/\/checkout\.stripe\.com\/c\/pay\/cs_test_/);
    const forged = await send(admin, "upgrade_plan", { plan: "pro" }, { retry: { inputResponses: { checkout: { action: "accept" } }, requestState: "v1.forged.state" } });
    expect(forged.result.isError).toBe(true);
    expect(forged.result.content[0].text).toMatch(/isn't valid/);
  });
});

// ---------- usage, limits and confirmation ----------

describe("usage and limits", () => {
  it("refuses a call over the limit with a clear message and an upgrade link, while get_my_plan still works", async () => {
    const admin = await newUser("limit-admin");
    const { period } = usagePeriod();
    await usage(admin.orgId).consume(period, 300, 300);
    const refused = await callTool(admin, "list_my_companies", {});
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toMatch(/Monthly limit reached: this company has used 300 of its 300 units/);
    expect(refused.content[0].text).toContain("http://localhost/billing");
    expect(refused.content[0].text).toMatch(/Nothing was done/);
    const plan = await callTool(admin, "get_my_plan", {});
    expect(plan.isError).toBeFalsy();
    expect(plan.structuredContent).toMatchObject({ plan_id: "free", used: 300, limit: 300, remaining: 0, upgrade_url: "http://localhost/billing" });
    const [audit] = await ownerSql().query("SELECT outcome FROM tool_audit WHERE org_id = $1 AND tool = 'list_my_companies' ORDER BY called_at DESC LIMIT 1", [admin.orgId]);
    expect(audit.outcome).toBe("over_limit");
  });

  it("counts each company on its own: one company's usage never counts against another's", async () => {
    const busy = await newUser("busy-co");
    const quiet = await newUser("quiet-co");
    for (let i = 0; i < 3; i++) await callTool(busy, "list_my_companies", {});
    expect((await callTool(busy, "get_my_plan", {})).structuredContent).toMatchObject({ used: 3 });
    expect((await callTool(quiet, "get_my_plan", {})).structuredContent).toMatchObject({ used: 0 });
  });

  it("asks before a report that uses a large share of the plan, stating the share, and charges only once it runs", async () => {
    const admin = await newUser("cost-admin");
    const year = new Date().getUTCFullYear() - 1;
    const asked = await send(admin, "generate_sales_report", { first_year: year }, { caps: { elicitation: { form: {} } } });
    expect(asked.result.resultType).toBe("input_required");
    expect(asked.result.inputRequests.confirm.params.message).toMatch(/uses 50 of your Free plan's 300 monthly units \(17%\)/);
    expect((await usage(admin.orgId).view(usagePeriod().period)).used).toBe(0);
    // A client without forms gets the same question with a token.
    const fallback = await callTool(admin, "start_sales_report", { year });
    expect(fallback.content[0].text).toMatch(/confirmation_token: /);
    expect((await usage(admin.orgId).view(usagePeriod().period)).used).toBe(0);
  });

  it("gives the units back when a call stops to ask the user", async () => {
    const admin = await newUser("refund-admin");
    await seedSales(admin.orgId);
    const asked = await callTool(admin, "bulk_import_orders", { csv: "customer_id,sku,quantity,ordered_on\n1,RICE-5,2,\n" });
    expect(asked.content[0].text).toMatch(/confirmation_token/);
    expect((await usage(admin.orgId).view(usagePeriod().period)).used).toBe(0);
  });
});
