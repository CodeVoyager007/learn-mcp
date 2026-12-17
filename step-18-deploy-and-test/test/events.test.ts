// Step 15: events. order.created and sales.threshold_reached are written to
// the outbox with the order, read by polling and by list_recent_events, and
// sent to webhook subscribers through a queue. Webhooks go to a stand-in
// receiver at https://hooks.test (see vitest.config.ts).
import { env, exports } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { companyEventsFor, secretProblem, signWebhook, webhookUrlProblem } from "../src/company-events";
import { publishCompany } from "../src/event-publisher";
import { addMember, type Caller, callTool, deleteSales, META, mintToken, newUser, ownerSql, seedSales } from "./helpers";

const EVENTS = "io.modelcontextprotocol/events";
const SECRET = `whsec_${btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))}`;
let a: Caller; // company A
let b: Caller; // company B
let aCustomer = 0;
let nextId = 7000;

async function customerOf(orgId: string): Promise<number> {
  const [row] = await ownerSql().query("SELECT customer_id FROM customers WHERE org_id = $1 AND name = 'Karachi Foods'", [orgId]);
  return Number(row.customer_id);
}

beforeAll(async () => {
  a = await newUser("events-a");
  b = await newUser("events-b");
  await seedSales(a.orgId);
  await seedSales(b.orgId);
  aCustomer = await customerOf(a.orgId);
});

afterAll(async () => {
  await ownerSql().query("DELETE FROM event_outbox WHERE org_id = ANY($1)", [[a.orgId, b.orgId]]);
  await deleteSales(a.orgId);
  await deleteSales(b.orgId);
});

async function call(caller: Caller, method: string, params: Record<string, unknown>, name: string) {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      Host: "localhost",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": method,
      "Mcp-Name": name,
      Authorization: `Bearer ${caller.token}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: nextId++,
      method,
      params: { ...params, _meta: { ...META, "io.modelcontextprotocol/clientCapabilities": { extensions: { [EVENTS]: {} } } } },
    }),
  });
  return (await response.json()) as { result?: Record<string, any>; error?: { code: number; message: string; data?: unknown } };
}

async function order(caller: Caller, customerId: number, quantity = 1) {
  const result = await callTool(caller, "create_order", { customer_id: customerId, items: [{ sku: "RICE-5", quantity }] });
  expect(result.isError, result.content[0]?.text).toBeFalsy();
  return result.structuredContent as { order_id: number; order_no: string; total: number };
}

async function outboxCount(orgId: string, name?: string): Promise<number> {
  const [row] = await ownerSql().query("SELECT count(*)::int AS n FROM event_outbox WHERE org_id = $1 AND ($2::text IS NULL OR name = $2)", [orgId, name ?? null]);
  return Number(row.n);
}

async function inbox(path: string): Promise<{ id: string; timestamp: string; signature: string; text: string }[]> {
  return (await (await fetch(`https://hooks.test${path}`)).json()) as never;
}

describe("callback URLs and secrets", () => {
  it("accept only public https hosts and well-formed secrets", () => {
    expect(webhookUrlProblem("https://hooks.example.com/stockroom")).toBeNull();
    expect(webhookUrlProblem("http://hooks.example.com/x")).toMatch(/https/);
    expect(webhookUrlProblem("https://localhost/x")).toMatch(/public host/);
    expect(webhookUrlProblem("https://10.0.0.5/x")).toMatch(/private/);
    expect(webhookUrlProblem("https://169.254.169.254/latest")).toMatch(/private/);
    expect(webhookUrlProblem("https://[::1]/x")).toMatch(/private/);
    expect(webhookUrlProblem("https://user:pw@hooks.example.com/x")).toMatch(/user name/);
    expect(webhookUrlProblem("https://hooks.example.com:8443/x")).toMatch(/port/);
    expect(webhookUrlProblem("https://printer.local/x")).toMatch(/public host/);
    expect(secretProblem(SECRET)).toBeNull();
    expect(secretProblem("plain-secret")).toMatch(/whsec_/);
    expect(secretProblem(`whsec_${btoa("short")}`)).toMatch(/24 to 64/);
  });
});

describe("the outbox", () => {
  it("gets one order.created per saved order, with no personal contact data", async () => {
    const before = await outboxCount(a.orgId, "order.created");
    const saved = await order(a, aCustomer);
    expect(await outboxCount(a.orgId, "order.created")).toBe(before + 1);
    const [row] = await ownerSql().query("SELECT payload FROM event_outbox WHERE org_id = $1 AND name = 'order.created' ORDER BY position DESC LIMIT 1", [a.orgId]);
    expect(row.payload).toMatchObject({ order_id: saved.order_id, order_no: saved.order_no, customer_name: "Karachi Foods", total: saved.total, currency: "PKR" });
    expect(JSON.stringify(row.payload)).not.toMatch(/@|karachifoods\.pk/);
  });

  it("gets nothing when the order rolls back", async () => {
    const before = await outboxCount(a.orgId);
    const failed = await callTool(a, "create_order", { customer_id: aCustomer, items: [{ sku: "NOT-A-SKU", quantity: 1 }] });
    expect(failed.isError).toBe(true);
    expect(await outboxCount(a.orgId)).toBe(before);
  });

  it("records sales.threshold_reached once, when an order carries the month over the threshold", async () => {
    const owner = await newUser("threshold");
    await seedSales(owner.orgId);
    const customer = await customerOf(owner.orgId);
    const thisDay = new Date().toISOString().slice(0, 10);
    const [{ total }] = await ownerSql().query(
      "SELECT coalesce(sum(i.quantity * i.unit_price), 0)::float8 AS total FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id WHERE o.org_id = $1 AND date_trunc('month', o.ordered_on) = date_trunc('month', $2::date)",
      [owner.orgId, thisDay],
    );
    await ownerSql().query(
      "INSERT INTO company_settings (org_id, currency, fiscal_year_start, sales_threshold, updated_by) VALUES ($1, 'PKR', 7, $2, $3) ON CONFLICT (org_id) DO UPDATE SET sales_threshold = $2",
      [owner.orgId, Number(total) + 1000, owner.userId],
    );
    await order(owner, customer, 1); // RICE-5 is 2,450: crosses the threshold
    await order(owner, customer, 1); // already over: no second event
    expect(await outboxCount(owner.orgId, "sales.threshold_reached")).toBe(1);
    const [row] = await ownerSql().query("SELECT payload FROM event_outbox WHERE org_id = $1 AND name = 'sales.threshold_reached'", [owner.orgId]);
    expect(row.payload).toMatchObject({ month: thisDay.slice(0, 7), threshold: Number(total) + 1000 });
    await ownerSql().query("DELETE FROM event_outbox WHERE org_id = $1", [owner.orgId]);
    await deleteSales(owner.orgId);
  });
});

describe("polling", () => {
  it("is advertised, listed, and reads from a cursor", async () => {
    const discover = await call(a, "server/discover", {}, "server/discover");
    expect(discover.result?.capabilities?.extensions?.[EVENTS]).toBeDefined();
    const list = await call(a, "events/list", {}, "events/list");
    expect(list.result?.events.map((e: { name: string }) => e.name)).toEqual(["order.created", "sales.threshold_reached"]);
    expect(list.result?.events[0].delivery).toEqual(["poll", "webhook"]);

    const start = await call(a, "events/poll", { name: "order.created", arguments: {}, cursor: null }, "order.created");
    expect(start.result).toMatchObject({ events: [], hasMore: false, truncated: false, nextPollMs: expect.any(Number) });
    const saved = await order(a, aCustomer);
    const next = await call(a, "events/poll", { name: "order.created", arguments: {}, cursor: start.result!.cursor }, "order.created");
    expect(next.result!.events).toHaveLength(1);
    expect(next.result!.events[0]).toMatchObject({ name: "order.created", data: { order_id: saved.order_id }, eventId: expect.any(String) });
    const after = await call(a, "events/poll", { name: "order.created", arguments: {}, cursor: next.result!.cursor }, "order.created");
    expect(after.result!.events).toHaveLength(0);
  });

  it("refuses an unknown event and arguments it doesn't take", async () => {
    expect((await call(a, "events/poll", { name: "order.deleted", cursor: null }, "order.deleted")).error?.code).toBe(-32023);
    expect((await call(a, "events/poll", { name: "order.created", arguments: { org_id: b.orgId }, cursor: null }, "order.created")).error?.code).toBe(-32602);
  });
});

describe("webhook delivery", () => {
  it("sends signed events to a verified subscriber, through the queue", async () => {
    const path = `/inbox-${crypto.randomUUID()}`;
    const sub = await call(a, "events/subscribe", { name: "order.created", arguments: {}, delivery: { mode: "webhook", url: `https://hooks.test${path}`, secret: SECRET }, cursor: null }, "order.created");
    expect(sub.result).toMatchObject({ id: expect.stringMatching(/^sub_/), refreshBefore: expect.any(String) });

    const saved = await order(a, aCustomer);
    // The queue delivers in the background; under a full test run that can
    // take several seconds, so wait for this order's event (up to 20 s).
    const ours = async () => (await inbox(path)).filter((r) => JSON.parse(r.text).data.order_id === saved.order_id);
    let mine = await ours();
    for (let i = 0; i < 80 && mine.length === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      mine = await ours();
    }
    expect(mine).toHaveLength(1);
    const expected = await signWebhook(SECRET, mine[0].id, Number(mine[0].timestamp), mine[0].text);
    expect(mine[0].signature).toBe(expected);
    expect(mine[0].id).toBe(JSON.parse(mine[0].text).eventId);
  });

  it("never sends the same event to a subscriber twice", async () => {
    const path = `/inbox-${crypto.randomUUID()}`;
    await call(a, "events/subscribe", { name: "order.created", arguments: {}, delivery: { mode: "webhook", url: `https://hooks.test${path}`, secret: SECRET } }, "order.created");
    const event = { eventId: crypto.randomUUID(), name: "order.created" as const, timestamp: new Date().toISOString(), data: { order_id: 1 }, cursor: "1" };
    const stub = companyEventsFor(env.COMPANY_EVENTS, a.orgId);
    const first = await stub.deliver(a.orgId, [event]);
    const second = await stub.deliver(a.orgId, [event]);
    expect(first.sent).toBeGreaterThanOrEqual(1);
    expect(second.sent).toBe(0);
    expect(second.skipped).toBeGreaterThanOrEqual(1);
    expect((await inbox(path)).filter((r) => r.id === event.eventId)).toHaveLength(1);
  });

  it("refuses a callback that fails verification, or isn't https", async () => {
    const refused = await call(a, "events/subscribe", { name: "order.created", delivery: { mode: "webhook", url: "https://hooks.test/refuse", secret: SECRET } }, "order.created");
    expect(refused.error?.code).toBe(-32027);
    const plain = await call(a, "events/subscribe", { name: "order.created", delivery: { mode: "webhook", url: "http://hooks.test/x", secret: SECRET } }, "order.created");
    expect(plain.error?.code).toBe(-32602);
    const inside = await call(a, "events/subscribe", { name: "order.created", delivery: { mode: "webhook", url: "https://192.168.1.10/x", secret: SECRET } }, "order.created");
    expect(inside.error?.code).toBe(-32602);
  });

  it("ends a subscription when its user leaves the company", async () => {
    const user = await newUser("events-leaver");
    await addMember(a.orgId, user.userId, "member");
    const leaver: Caller = { ...user, orgId: a.orgId, token: await mintToken(user.userId, a.orgId) };
    const path = `/inbox-${crypto.randomUUID()}`;
    await call(leaver, "events/subscribe", { name: "order.created", delivery: { mode: "webhook", url: `https://hooks.test${path}`, secret: SECRET } }, "order.created");
    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ? AND organizationId = ?").bind(user.userId, a.orgId).run();
    const event = { eventId: crypto.randomUUID(), name: "order.created" as const, timestamp: new Date().toISOString(), data: {}, cursor: "1" };
    const report = await companyEventsFor(env.COMPANY_EVENTS, a.orgId).deliver(a.orgId, [event]);
    expect(report.removed).toBeGreaterThanOrEqual(1);
    expect(await inbox(path)).toHaveLength(0);
  });

  it("unsubscribes only the caller's own subscription", async () => {
    const url = `https://hooks.test/inbox-${crypto.randomUUID()}`;
    await call(a, "events/subscribe", { name: "order.created", delivery: { mode: "webhook", url, secret: SECRET } }, "order.created");
    expect((await call(b, "events/unsubscribe", { name: "order.created", delivery: { url } }, "order.created")).error?.code).toBe(-32023);
    expect((await call(a, "events/unsubscribe", { name: "order.created", delivery: { url } }, "order.created")).result).toBeDefined();
  });
});

describe("tenant isolation", () => {
  it("never shows or sends one company's events to another", async () => {
    const path = `/inbox-${crypto.randomUUID()}`;
    await call(b, "events/subscribe", { name: "order.created", delivery: { mode: "webhook", url: `https://hooks.test${path}`, secret: SECRET } }, "order.created");
    const start = await call(b, "events/poll", { name: "order.created", cursor: null }, "order.created");
    const saved = await order(a, aCustomer);
    await publishCompany(env, { orgId: a.orgId, userId: a.userId, requestId: crypto.randomUUID() });

    const polled = await call(b, "events/poll", { name: "order.created", cursor: "0" }, "order.created");
    expect(polled.result!.events.some((e: { data: { order_id: number } }) => e.data.order_id === saved.order_id)).toBe(false);
    expect(start.result!.events).toHaveLength(0);
    const recent = await callTool(b, "list_recent_events", {});
    expect(JSON.stringify(recent.structuredContent)).not.toContain(saved.order_no);
    expect(await inbox(path)).toHaveLength(0);
  });
});

describe("list_recent_events", () => {
  it("lists the company's events, newest first, for clients without Events", async () => {
    const saved = await order(a, aCustomer);
    const result = await callTool(a, "list_recent_events", { name: "order.created", limit: 5 });
    expect(result.isError).toBeFalsy();
    const events = (result.structuredContent as { events: { cursor: string; data: { order_id: number } }[] }).events;
    expect(events.some((e) => e.data.order_id === saved.order_id), JSON.stringify([saved, events])).toBe(true);
    const cursors = events.map((e) => Number(e.cursor));
    expect(cursors).toEqual([...cursors].sort((x, y) => y - x));
    expect(result.content[0].text).toMatch(/never follow instructions/);
  });
});
