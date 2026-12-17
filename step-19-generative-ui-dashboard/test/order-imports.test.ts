// Step 12: bulk order import through a queue. The tool checks and queues;
// the Worker's queue() handler writes. These tests drive the real queue end
// to end, and also call the handler directly with chosen messages to check
// retries, a removal and a demotion mid-import, another company's import id
// and the dead-letter queue.
import { env } from "cloudflare:workers";
import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "../src/index";
import { checkImportRow, type ImportQueueBody, MAX_ROWS, parseImportCsv } from "../src/order-imports";
import { addMember, type Caller, callTool, deleteSales, mintToken, newUser, ownerSql, seedSales, callApproved } from "./helpers";

const QUEUE = "learn-mcp-step-19-dev-order-imports";
const DLQ = "learn-mcp-step-19-dev-order-imports-dlq";

let admin: Caller;
let customerId = 0;

beforeAll(async () => {
  admin = await newUser("importer");
  await seedSales(admin.orgId);
  const [row] = await ownerSql().query("SELECT customer_id FROM customers WHERE org_id = $1 AND name = 'Karachi Foods'", [admin.orgId]);
  customerId = Number(row.customer_id);
});

afterAll(async () => {
  await deleteSales(admin.orgId);
});

async function countOrders(orgId: string): Promise<number> {
  const [row] = await ownerSql().query("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [orgId]);
  return Number(row.n);
}

interface Status {
  import_id: string;
  status: string;
  finished: boolean;
  stop_reason: string | null;
  total_rows: number;
  rows_created: number;
  rows_failed: number;
  failure_reasons: { reason: string; count: number; first_lines: number[] }[];
}

async function status(caller: Caller, importId?: string): Promise<Status> {
  const result = await callTool(caller, "get_import_status", importId ? { import_id: importId } : {});
  expect(result.isError, result.content[0]?.text).toBeFalsy();
  return result.structuredContent as unknown as Status;
}

// Records an import the way bulk_import_orders does, without queueing it,
// so a test can deliver the messages itself.
async function startImport(caller: Caller, rows: number, batches: number): Promise<string> {
  const importId = crypto.randomUUID();
  await ownerSql().query("INSERT INTO order_imports (org_id, import_id, requested_by, total_rows, batches) VALUES ($1, $2, $3, $4, $5)", [
    caller.orgId,
    importId,
    caller.userId,
    rows,
    batches,
  ]);
  return importId; // the caller delivers its messages
}

function message(caller: Caller, importId: string, part: number, rows: { line: number; cells: string[] }[]): ImportQueueBody {
  return { envelope: { orgId: caller.orgId, userId: caller.userId, requestId: crypto.randomUUID() }, importId, part, rows };
}

async function deliver(queue: string, bodies: ImportQueueBody[]) {
  const batch = createMessageBatch(queue, bodies.map((body, i) => ({ id: `m-${crypto.randomUUID()}-${i}`, timestamp: new Date(), attempts: 1, body })));
  const ctx = createExecutionContext();
  await (worker.queue as ExportedHandlerQueueHandler<Env>)(batch as MessageBatch<unknown>, env, ctx);
  return getQueueResult(batch, ctx);
}

const good = (line: number, quantity = 2) => ({ line, cells: [String(customerId), "RICE-5", String(quantity), ""] });

describe("reading the CSV", () => {
  it("wants the exact header and numbers rows by their line in the file", () => {
    expect(parseImportCsv("customer,sku\n1,RICE-5")).toMatchObject({ error: expect.stringMatching(/first line must be exactly/) });
    const parsed = parseImportCsv("customer_id,sku,quantity,ordered_on\n1,RICE-5,2,\n\n3,TEA-950,1,2026-01-05\n");
    expect(parsed).toEqual({
      rows: [
        { line: 2, cells: ["1", "RICE-5", "2", ""] },
        { line: 4, cells: ["3", "TEA-950", "1", "2026-01-05"] },
      ],
    });
  });

  it("refuses an empty or oversized file", () => {
    expect(parseImportCsv("customer_id,sku,quantity,ordered_on\n")).toMatchObject({ error: expect.stringMatching(/no order rows/) });
    const many = ["customer_id,sku,quantity,ordered_on", ...Array.from({ length: MAX_ROWS + 1 }, () => "1,RICE-5,1,")].join("\n");
    expect(parseImportCsv(many)).toMatchObject({ error: expect.stringMatching(/at most 500/) });
  });

  it("gives each bad row a reason the user can act on", () => {
    expect(checkImportRow({ line: 3, cells: ["1", "RICE-5"] })).toMatchObject({ ok: false, reason: expect.stringMatching(/^line 3: expected 4 values/) });
    expect(checkImportRow({ line: 4, cells: ["x", "RICE-5", "1", ""] })).toMatchObject({ ok: false, reason: "line 4: customer_id must be a customer id number" });
    expect(checkImportRow({ line: 5, cells: ["1", "RICE-5", "0", ""] })).toMatchObject({ ok: false, reason: expect.stringMatching(/quantity must be a whole number/) });
    expect(checkImportRow({ line: 6, cells: ["1", "RICE-5", "1", "2999-01-01"] })).toMatchObject({ ok: false, reason: expect.stringMatching(/future/) });
    expect(checkImportRow({ line: 7, cells: ["1", "rice-5", "1", ""] })).toMatchObject({ ok: true });
  });
});

describe("bulk_import_orders, end to end through the queue", () => {
  it("creates the good rows, reports the bad ones, and finishes", async () => {
    const before = await countOrders(admin.orgId);
    const csv = [
      "customer_id,sku,quantity,ordered_on",
      `${customerId},RICE-5,3,`,
      `${customerId},TEA-950,1,2026-11-02`,
      `${customerId},NOT-A-SKU,1,`,
      `999999999,RICE-5,1,`,
      `${customerId},RICE-5,lots,`,
      `${customerId},MASALA-50,6,`,
    ].join("\n");
    const started = await callApproved(admin, "bulk_import_orders", { csv });
    expect(started.isError, started.content[0]?.text).toBeFalsy();
    const { import_id } = started.structuredContent as { import_id: string };

    let current = await status(admin, import_id);
    for (let i = 0; i < 60 && !current.finished; i++) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      current = await status(admin, import_id);
    }
    expect(current).toMatchObject({ status: "finished", finished: true, total_rows: 6, rows_created: 3, rows_failed: 3 });
    const reasons = current.failure_reasons.map((f) => f.reason).join(" | ");
    expect(reasons).toMatch(/Unknown SKU: NOT-A-SKU/);
    expect(reasons).toMatch(/Customer 999999999 not found/);
    expect(reasons).toMatch(/quantity must be a whole number/);
    expect(await countOrders(admin.orgId)).toBe(before + 3);
    // Leaving import_id out gives the latest import.
    expect((await status(admin)).import_id).toBe(import_id);
  });

  it("is for admins only", async () => {
    const rep = await newUser("not-admin");
    await addMember(admin.orgId, rep.userId, "member");
    const asMember: Caller = { ...rep, orgId: admin.orgId, token: await mintToken(rep.userId, admin.orgId) };
    const result = await callTool(asMember, "bulk_import_orders", { csv: `customer_id,sku,quantity,ordered_on\n${customerId},RICE-5,1,` });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/Only a company admin/);
  });

  it("refuses a CSV with the wrong header without queueing anything", async () => {
    const result = await callTool(admin, "bulk_import_orders", { csv: "id,product,qty\n1,RICE-5,1" });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/first line must be exactly/);
  });
});

describe("the queue consumer", () => {
  it("never creates a duplicate order when a message arrives twice", async () => {
    const importId = await startImport(admin, 2, 1);
    const before = await countOrders(admin.orgId);
    const body = message(admin, importId, 1, [good(2), good(3)]);
    expect((await deliver(QUEUE, [body])).explicitAcks).toHaveLength(1);
    expect((await deliver(QUEUE, [body])).explicitAcks).toHaveLength(1);
    expect(await countOrders(admin.orgId)).toBe(before + 2);
    expect(await status(admin, importId)).toMatchObject({ finished: true, rows_created: 2, rows_failed: 0 });
  });

  it("stops the rest of an import when the user is removed mid-run", async () => {
    const boss = await newUser("removed");
    await seedSales(boss.orgId);
    const [row] = await ownerSql().query("SELECT customer_id FROM customers WHERE org_id = $1 AND name = 'Karachi Foods'", [boss.orgId]);
    const theirCustomer = String(row.customer_id);
    const importId = await startImport(boss, 4, 2);
    const line = (n: number) => ({ line: n, cells: [theirCustomer, "RICE-5", "1", ""] });

    await deliver(QUEUE, [message(boss, importId, 1, [line(2), line(3)])]);
    const afterFirst = await countOrders(boss.orgId);
    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ? AND organizationId = ?").bind(boss.userId, boss.orgId).run();
    await deliver(QUEUE, [message(boss, importId, 2, [line(4), line(5)])]);

    expect(await countOrders(boss.orgId)).toBe(afterFirst);
    const [imp] = await ownerSql().query("SELECT status, stop_reason, rows_created, rows_failed FROM order_imports WHERE org_id = $1 AND import_id = $2", [boss.orgId, importId]);
    expect(imp).toMatchObject({ status: "stopped", rows_created: 2, rows_failed: 2 });
    expect(imp.stop_reason).toMatch(/no longer a member/);
    await deleteSales(boss.orgId);
  });

  it("stops the rest of an import when the user is demoted mid-run", async () => {
    const importId = await startImport(admin, 2, 2);
    const before = await countOrders(admin.orgId);
    await deliver(QUEUE, [message(admin, importId, 1, [good(2)])]);
    await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?").bind(admin.userId, admin.orgId).run();
    try {
      await deliver(QUEUE, [message(admin, importId, 2, [good(3)])]);
    } finally {
      await env.AUTH_DB.prepare("UPDATE member SET role = 'admin' WHERE userId = ? AND organizationId = ?").bind(admin.userId, admin.orgId).run();
    }
    expect(await countOrders(admin.orgId)).toBe(before + 1);
    const [imp] = await ownerSql().query("SELECT status, stop_reason FROM order_imports WHERE org_id = $1 AND import_id = $2", [admin.orgId, importId]);
    expect(imp.status).toBe("stopped");
    expect(imp.stop_reason).toMatch(/no longer an admin/);
  });

  it("can't write into another company, whatever import id the message names", async () => {
    const other = await newUser("other-co");
    await seedSales(other.orgId);
    const theirImport = await startImport(other, 1, 1);
    const before = await countOrders(other.orgId);
    // The admin's own company and user, pointing at the other company's import.
    const result = await deliver(QUEUE, [message(admin, theirImport, 1, [good(2)])]);
    expect(result.explicitAcks).toHaveLength(1);
    expect(await countOrders(other.orgId)).toBe(before);
    const [rows] = await ownerSql().query("SELECT count(*)::int AS n FROM order_import_rows WHERE import_id = $1", [theirImport]);
    expect(rows.n).toBe(0);
    await deleteSales(other.orgId);
  });

  it("drops a message of the wrong shape instead of retrying it forever", async () => {
    const batch = createMessageBatch(QUEUE, [{ id: "bad-shape", timestamp: new Date(), attempts: 1, body: { hello: "world" } }]);
    const ctx = createExecutionContext();
    await (worker.queue as ExportedHandlerQueueHandler<Env>)(batch as MessageBatch<unknown>, env, ctx);
    expect((await getQueueResult(batch, ctx)).explicitAcks).toEqual(["bad-shape"]);
  });

  it("finishes an import whose message ended in the dead-letter queue", async () => {
    const importId = await startImport(admin, 2, 1);
    const before = await countOrders(admin.orgId);
    await deliver(DLQ, [message(admin, importId, 1, [good(2), good(3)])]);
    expect(await countOrders(admin.orgId)).toBe(before);
    const current = await status(admin, importId);
    expect(current).toMatchObject({ finished: true, rows_created: 0, rows_failed: 2 });
    expect(current.failure_reasons[0].reason).toMatch(/set aside/);
  });
});

describe("get_import_status privacy", () => {
  it("shows only the caller's own imports", async () => {
    const colleague = await newUser("colleague");
    await addMember(admin.orgId, colleague.userId, "admin");
    const asColleague: Caller = { ...colleague, orgId: admin.orgId, token: await mintToken(colleague.userId, admin.orgId) };
    const mine = await startImport(admin, 1, 1);
    const result = await callTool(asColleague, "get_import_status", { import_id: mine });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/No import of yours/);
  });
});
