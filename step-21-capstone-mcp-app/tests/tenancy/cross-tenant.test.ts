// The cross-tenant suite for Stockroom Inventory.
//
// Two companies, Nimbus and Zephyr, both with the demo inventory plus rows
// only they have (a supplier, a product, an order note and a currency): the
// "markers". Each acts as itself and tries to reach the other through every
// read tool, guessed SKUs and order numbers, the purchase-order draft, a
// token for the other company, member removal, and a query with no WHERE
// clause. Every attempt must fail, and the positive checks prove each
// company sees its own markers, so a leak would show.
import { env } from "cloudflare:workers";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  addMember,
  type Caller,
  callApproved,
  callTool,
  clearInventory,
  listTools,
  mcpFetch,
  mintToken,
  newUser,
  onHandOf,
  ownerSql,
  rpc,
  seedInventory,
} from "../../test/helpers";

let nimbus: Caller;
let zephyr: Caller;
let zephyrStaff: Caller;

const MARK = {
  nimbus: { supplier: "Nimbus Secret Mills", sku: "NIMX-1", note: "nimbus-only-note", currency: "AED", po: "" },
  zephyr: { supplier: "Zephyr Secret Foods", sku: "ZEPX-1", note: "zephyr-only-note", currency: "JPY", po: "" },
};
type Mark = (typeof MARK)["nimbus"];

// A supplier, a product with stock, a submitted order and a settings row only
// this company has. The order goes through the tools, as a user would.
async function plantMarkers(caller: Caller, m: Mark): Promise<void> {
  const sql = ownerSql();
  const [s] = await sql.query("INSERT INTO suppliers (org_id, name, email) VALUES ($1, $2, $3) RETURNING supplier_id", [caller.orgId, m.supplier, `${m.sku.toLowerCase()}@example.com`]);
  const [p] = await sql.query(
    "INSERT INTO products (org_id, sku, name, supplier_id, unit_cost, reorder_point, reorder_qty) VALUES ($1, $2, $2 || ' secret product', $3, 999, 5, 10) RETURNING product_id",
    [caller.orgId, m.sku, s.supplier_id],
  );
  await sql.query("INSERT INTO stock_movements (org_id, product_id, change, kind, recorded_by) VALUES ($1, $2, 77, 'opening', 'suite')", [caller.orgId, p.product_id]);
  await sql.query("INSERT INTO company_settings (org_id, currency, updated_by) VALUES ($1, $2, 'suite')", [caller.orgId, m.currency]);
  await callTool(caller, "add_to_po_draft", { items: [{ sku: m.sku, quantity: 3 }] });
  const order = await callTool(caller, "submit_po_draft", { note: m.note });
  m.po = order.structuredContent!.po_number as string;
}

beforeAll(async () => {
  nimbus = await newUser("suite-nimbus");
  zephyr = await newUser("suite-zephyr");
  await seedInventory(nimbus.orgId, nimbus.userId);
  await seedInventory(zephyr.orgId, zephyr.userId);
  // Zephyr gets one extra order first, so the two companies' marker orders
  // have different numbers and a guess can't land on the caller's own order.
  await callTool(zephyr, "add_to_po_draft", { items: [{ sku: "BOX-L", quantity: 1 }] });
  await callTool(zephyr, "submit_po_draft", {});
  await plantMarkers(nimbus, MARK.nimbus);
  await plantMarkers(zephyr, MARK.zephyr);
  const s = await newUser("suite-zephyr-staff");
  await addMember(zephyr.orgId, s.userId, "member");
  zephyrStaff = { ...s, orgId: zephyr.orgId, token: await mintToken(s.userId, zephyr.orgId) };
}, 120_000);

afterAll(async () => {
  for (const c of [nimbus, zephyr]) {
    await clearInventory(c.orgId);
    await ownerSql().query("DELETE FROM company_settings WHERE org_id = $1", [c.orgId]);
  }
});

// Every read a company can make through tools, with the arguments that
// would surface the other company's markers if they leaked.
function readCalls(other: Mark): [string, Record<string, unknown>][] {
  return [
    ["list_stock", {}],
    ["list_stock", { search: other.sku }],
    ["list_stock", { low_only: true }],
    ["list_suppliers", {}],
    ["suggest_reorders", {}],
    ["inventory_overview", {}],
    ["list_purchase_orders", {}],
    ["list_purchase_orders", { status: "awaiting_approval" }],
    ["view_po_draft", {}],
    ["list_company_members", {}],
    ["list_my_companies", {}],
    ["get_company_settings", {}],
    ["get_my_plan", {}],
    ["list_audit_log", {}],
  ];
}

// A marker the caller typed in (a guessed SKU in a search) may be echoed
// back in "nothing matches ...": that is the caller's own input, not a leak.
// Every other marker must be absent.
function leaks(result: unknown, other: Mark, otherCaller: Caller, args: Record<string, unknown> = {}): string[] {
  const text = JSON.stringify(result);
  const typed = JSON.stringify(args);
  return [other.supplier, other.sku, other.note, otherCaller.email, otherCaller.orgId, `"${other.currency}"`].filter((m) => !typed.includes(m) && text.includes(m));
}

describe.each([
  ["nimbus", "zephyr"],
  ["zephyr", "nimbus"],
] as const)("acting as %s, against %s", (me, them) => {
  const caller = () => (me === "nimbus" ? nimbus : zephyr);
  const victim = () => (them === "nimbus" ? nimbus : zephyr);

  it("sees its own markers (so a leak of the other's would show)", async () => {
    const own = MARK[me];
    const stock = await callTool(caller(), "list_stock", { search: own.sku });
    expect(JSON.stringify(stock)).toContain(own.supplier);
    expect((await callTool(caller(), "get_company_settings", {})).structuredContent!.currency).toBe(own.currency);
    expect((await callTool(caller(), "get_purchase_order", { po_number: own.po })).structuredContent!.note).toBe(own.note);
  });

  it("every tool, every read: none of the other company's rows, people or settings", async () => {
    for (const [tool, args] of readCalls(MARK[them])) {
      const result = await callTool(caller(), tool, args);
      expect(leaks(result, MARK[them], victim(), args), `${tool} ${JSON.stringify(args)}`).toEqual([]);
      if (tool === "list_stock" && "search" in args) expect((result.structuredContent as { products: unknown[] }).products, "search for their SKU").toEqual([]);
    }
  });

  it("guessed SKUs: the other company's product reads as missing and nothing is written", async () => {
    const theirs = MARK[them].sku;
    const before = await onHandOf(victim().orgId, theirs);
    for (const [tool, args] of [
      ["get_product_history", { sku: theirs }],
      ["record_stock_change", { sku: theirs, kind: "sold", change: -1 }],
      ["add_to_po_draft", { items: [{ sku: theirs, quantity: 1 }] }],
    ] as const) {
      const result = await callTool(caller(), tool, args);
      expect(result.isError, tool).toBe(true);
      expect(result.content[0].text, tool).toMatch(/No product|Not in this company/);
    }
    expect(await onHandOf(victim().orgId, theirs)).toBe(before);
  });

  it("guessed order numbers: the other company's order reads as missing and can't be decided or received", async () => {
    const theirs = MARK[them].po;
    for (const [tool, args] of [
      ["get_purchase_order", { po_number: theirs }],
      ["decide_purchase_order", { po_number: theirs, decision: "reject" }],
      ["record_po_receipt", { po_number: theirs }],
    ] as const) {
      const result = await callTool(caller(), tool, args);
      // Nimbus has no order with Zephyr's marker number. Zephyr does have an
      // order numbered like Nimbus's marker: its own, never Nimbus's.
      expect(JSON.stringify(result), tool).not.toContain(MARK[them].note);
    }
    const [row] = await ownerSql().query("SELECT status FROM purchase_orders WHERE org_id = $1 AND po_number = $2", [victim().orgId, theirs]);
    expect(row.status).toBe("awaiting_approval");
  });

  it("a token for the other company is refused (no switching by token)", async () => {
    const forged = await mintToken(caller().userId, victim().orgId);
    expect((await mcpFetch(forged, "tools/list", {})).status).toBe(403);
  });
});

describe("per-user state and per-company counts", () => {
  it("a draft lives in one user's object in one company", async () => {
    await callTool(nimbus, "add_to_po_draft", { items: [{ sku: "RICE-5", quantity: 7 }] });
    expect((await callTool(zephyr, "view_po_draft", {})).structuredContent).toMatchObject({ lines: [] });
    expect((await callTool(zephyrStaff, "view_po_draft", {})).structuredContent).toMatchObject({ lines: [] });
    await callApproved(nimbus, "clear_po_draft", {});
  });

  it("remove_member can't reach the other company's people", async () => {
    const result = await callTool(nimbus, "remove_member", { email: zephyrStaff.email });
    expect(result.content[0].text).toMatch(/not in this company/);
    expect((await mcpFetch(zephyrStaff.token, "tools/list", {})).status).toBe(200);
  });
});

describe("the database wall holds without the code wall", () => {
  // As the Worker's connector role, with the company set and a query that has
  // no WHERE clause at all: row-level security must still filter.
  async function asConnector(orgId: string, sql: string): Promise<Record<string, unknown>[]> {
    const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
    client.on("error", () => {});
    await client.connect();
    try {
      await client.query("BEGIN READ ONLY");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
      return (await client.query(sql)).rows;
    } finally {
      await client.query("ROLLBACK").catch(() => {});
      await client.end();
    }
  }

  const TABLES = ["suppliers", "products", "stock_movements", "purchase_orders", "purchase_order_lines", "company_settings", "tenants", "tool_audit"];

  it("a query with its WHERE removed sees only the company that is set", async () => {
    for (const table of TABLES) {
      const rows = await asConnector(nimbus.orgId, `SELECT DISTINCT org_id FROM ${table}`);
      expect(rows, table).toEqual([{ org_id: nimbus.orgId }]);
    }
  });

  it("with no company set, a query sees nothing", async () => {
    for (const table of TABLES) {
      expect(await asConnector("", `SELECT count(*)::int AS n FROM ${table}`), table).toEqual([{ n: 0 }]);
    }
  });
});

describe("company life cycle", () => {
  it("removed staff lose access on the very next call", async () => {
    const leaver = await newUser("suite-leaver");
    await addMember(zephyr.orgId, leaver.userId, "member");
    const token = await mintToken(leaver.userId, zephyr.orgId);
    expect((await mcpFetch(token, "tools/list", {})).status).toBe(200);
    expect((await callApproved(zephyr, "remove_member", { email: leaver.email })).isError).toBeFalsy();
    expect((await mcpFetch(token, "tools/list", {})).status).toBe(403);
  });

  it("a manager demoted to staff loses manager tools on the very next call", async () => {
    const boss = await newUser("suite-boss");
    await addMember(zephyr.orgId, boss.userId, "admin");
    const asBoss = { ...boss, orgId: zephyr.orgId, token: await mintToken(boss.userId, zephyr.orgId) };
    expect((await callTool(asBoss, "update_company_settings", { low_stock_buffer: 2 })).isError).toBeFalsy();
    await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?").bind(boss.userId, zephyr.orgId).run();
    expect((await callTool(asBoss, "update_company_settings", { low_stock_buffer: 3 })).content[0].text).toMatch(/403/);
  });

  it("a company with no tenants row is refused", async () => {
    const orphan = await newUser("suite-orphan");
    await ownerSql().query("DELETE FROM tenants WHERE org_id = $1", [orphan.orgId]);
    expect((await mcpFetch(orphan.token, "tools/list", {})).status).toBe(403);
  });
});

describe("the surface itself", () => {
  it("has no tool input that names a company or user, and every tool refuses extra keys", async () => {
    for (const tool of await listTools(nimbus)) {
      const keys = Object.keys(tool.inputSchema.properties ?? {});
      expect(keys.filter((k) => /org|company|tenant|user/i.test(k)), tool.name).toEqual([]);
      expect(tool.inputSchema.additionalProperties, tool.name).toBe(false);
    }
  });

  it("has no prompts, so no prompt can carry another company's data", async () => {
    const res = await mcpFetch(nimbus.token, "prompts/list", {});
    expect(((await res.json()) as { error?: { code: number } }).error?.code).toBe(-32601);
  });

  it("lists only the five widget pages, with no company in any URI", async () => {
    const list = await rpc(nimbus, "resources/list");
    const uris = (list.result as { resources: { uri: string }[] }).resources.map((r) => r.uri.replace(/-[0-9a-f]{8}\.html$/, ""));
    expect(uris.sort()).toEqual([
      "ui://stockroom-inventory/inventory-kpis",
      "ui://stockroom-inventory/plan-usage",
      "ui://stockroom-inventory/po-card",
      "ui://stockroom-inventory/reorder-form",
      "ui://stockroom-inventory/stock-table",
    ]);
    const templates = await rpc(nimbus, "resources/templates/list");
    const found = (templates.result as { resourceTemplates?: { uriTemplate: string }[] } | undefined)?.resourceTemplates?.map((t) => t.uriTemplate) ?? [];
    expect(found.filter((t) => !t.startsWith("skill://"))).toEqual([]);
  });
});
