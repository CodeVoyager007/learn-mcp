// The cross-tenant suite (step 7, prompt 7; book lessons 18.13 and 19.12).
//
// Two companies on two tiers:
// - SHARED: on the shared database, under row-level security.
// - ENTERPRISE: on its own Neon database (the learn-mcp-enterprise project).
// Each gets the demo sales plus rows only it has (a customer, an order, a
// settings value), the "markers". Then each acts as itself and tries to
// reach the other through every tool, the order resource, prompts, KV,
// guessed ids, a query with no WHERE clause, a token for the other company
// and access after removal. Every attempt must fail, and the positive checks
// prove the markers are visible to their owner, so a leak would show.
import { env } from "cloudflare:workers";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { COMPARISON_NAMES } from "../../src/compare-designs";
import { QUESTION_NAMES } from "../../src/sales-questions";
import {
  addMember,
  type Caller,
  callApproved,
  callTool,
  deleteEnterpriseSales,
  deleteSales,
  enterpriseOwnerSql,
  listTools,
  makeEnterprise,
  mcpFetch,
  mintToken,
  newUser,
  ownerSql,
  rpc,
  seedSales,
} from "../../test/helpers";

let shared: Caller; // admin of the shared-tier company
let enterprise: Caller; // admin of the enterprise-tier company
let enterpriseMember: Caller; // a member of the enterprise company
let sharedCustomerId: number; // ids that exist only in one company
let enterpriseCustomerId: number;

const MARK = {
  shared: { customer: "Shared Secret Traders", email: "shared-secret@example.com", order: "SHR-0001", sku: "SHRX-1", currency: "AED" },
  enterprise: { customer: "Enterprise Secret Co", email: "ent-secret@example.com", order: "ENT-0001", sku: "ENTX-1", currency: "JPY" },
};

type Sql = ReturnType<typeof ownerSql>;

// A customer, a product, an order and a settings row only this company has.
async function plantMarkers(sql: Sql, orgId: string, m: (typeof MARK)["shared"]): Promise<number> {
  const [c] = await sql.query("INSERT INTO customers (org_id, name, email, city) VALUES ($1, $2, $3, 'Skardu') RETURNING customer_id", [
    orgId,
    m.customer,
    m.email,
  ]);
  await sql.query(
    `INSERT INTO products (org_id, sku, name, category_id, list_price)
     SELECT $1, $2, $2 || ' secret product', category_id, 999 FROM categories WHERE org_id = $1 LIMIT 1`,
    [orgId, m.sku],
  );
  await sql.query("INSERT INTO orders (org_id, order_no, customer_id, ordered_on) VALUES ($1, $2, $3, '2026-11-25')", [orgId, m.order, c.customer_id]);
  await sql.query(
    `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
     SELECT $1, o.order_id, p.product_id, 7, 999 FROM orders o, products p
     WHERE o.org_id = $1 AND p.org_id = $1 AND o.order_no = $2 AND p.sku = $3`,
    [orgId, m.order, m.sku],
  );
  await sql.query("INSERT INTO company_settings (org_id, currency, updated_by) VALUES ($1, $2, 'suite')", [orgId, m.currency]);
  return Number(c.customer_id);
}

beforeAll(async () => {
  shared = await newUser("suite-shared");
  enterprise = await newUser("suite-enterprise");
  await seedSales(shared.orgId);
  await makeEnterprise(enterprise.orgId);
  sharedCustomerId = await plantMarkers(ownerSql(), shared.orgId, MARK.shared);
  enterpriseCustomerId = await plantMarkers(enterpriseOwnerSql(), enterprise.orgId, MARK.enterprise);
  const m = await newUser("suite-ent-member");
  await addMember(enterprise.orgId, m.userId, "member");
  enterpriseMember = { ...m, orgId: enterprise.orgId, token: await mintToken(m.userId, enterprise.orgId) };
}, 120_000);

afterAll(async () => {
  await deleteSales(shared.orgId);
  await deleteEnterpriseSales(enterprise.orgId);
  await ownerSql().query("DELETE FROM company_settings WHERE org_id = $1", [shared.orgId]);
  await enterpriseOwnerSql().query("DELETE FROM company_settings WHERE org_id = $1", [enterprise.orgId]);
});

// Every read a company can make through tools, with the arguments that
// would surface the other company's markers if they leaked.
function readCalls(other: (typeof MARK)["shared"]): [string, Record<string, unknown>][] {
  return [
    ["describe_schema", {}],
    ...QUESTION_NAMES.map((q): [string, Record<string, unknown>] => ["answer_business_question", { question: q, limit: 50 }]),
    ...COMPARISON_NAMES.map((c): [string, Record<string, unknown>] => ["compare_designs", { comparison: c }]),
    ["list_orders", { limit: 50 }],
    ["list_orders", { customer: other.customer, limit: 50 }],
    ["list_orders", { product_sku: other.sku, limit: 50 }],
    ["list_orders", { start_date: "2026-11-25", end_date: "2026-11-25", limit: 50 }],
    ["get_sales_summary", { group_by: "month" }],
    ["get_sales_summary", { group_by: "product", limit: 50 }],
    ["get_sales_summary", { group_by: "customer", limit: 50 }],
    ["list_company_members", {}],
    ["list_my_companies", {}],
    ["get_company_settings", {}],
  ];
}

function leaks(result: unknown, other: (typeof MARK)["shared"], otherCaller: Caller): string[] {
  const text = JSON.stringify(result);
  return [other.customer, other.email, other.order, other.sku, otherCaller.email, otherCaller.orgId, `"${other.currency}"`].filter((m) =>
    text.includes(m),
  );
}

describe.each([
  ["shared", "enterprise"],
  ["enterprise", "shared"],
] as const)("acting as the %s company, against the %s company", (me, them) => {
  const caller = () => (me === "shared" ? shared : enterprise);
  const victim = () => (them === "shared" ? shared : enterprise);

  it("sees its own markers (so a leak of the other's would show)", async () => {
    const own = MARK[me];
    const list = await callTool(caller(), "list_orders", { customer: own.customer, limit: 50 });
    expect(JSON.stringify(list)).toContain(own.order);
    expect((await callTool(caller(), "get_company_settings", {})).structuredContent!.currency).toBe(own.currency);
  });

  it("every tool, every read: none of the other company's rows, people or settings", async () => {
    const found: string[] = [];
    for (const [tool, args] of readCalls(MARK[them])) {
      const result = await callTool(caller(), tool, args);
      const hit = leaks(result, MARK[them], victim());
      if (hit.length) found.push(`${tool} ${JSON.stringify(args)}: ${hit.join(", ")}`);
    }
    expect(found).toEqual([]);
  }, 240_000);

  it("the order resource: the other company's order number reads as not found", async () => {
    const uri = `stockroom://orders/${MARK[them].order}`;
    const body = await rpc(caller(), "resources/read", { uri }, uri);
    expect(body.error).toBeDefined();
    expect(JSON.stringify(body)).not.toContain(MARK[them].customer);
    // and its own order number works, so the refusal above means something
    const ownUri = `stockroom://orders/${MARK[me].order}`;
    const own = await rpc(caller(), "resources/read", { uri: ownUri }, ownUri);
    expect(JSON.stringify(own.result)).toContain(MARK[me].customer);
  });

  it("guessed ids: create_order with the other company's customer or SKU says not found, and writes nothing", async () => {
    const theirCustomer = them === "shared" ? sharedCustomerId : enterpriseCustomerId;
    const ownSql = me === "shared" ? ownerSql() : enterpriseOwnerSql();
    const [{ n: before }] = await ownSql.query("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [caller().orgId]);
    // A customer id only the other company has. (Ids are per database, so a
    // small id may also exist here as this company's own customer; the
    // planted ids are the newest in each database.)
    const own = await ownSql.query("SELECT 1 FROM customers WHERE org_id = $1 AND customer_id = $2", [caller().orgId, theirCustomer]);
    if (own.length === 0) {
      const byId = await callTool(caller(), "create_order", { customer_id: theirCustomer, items: [{ sku: "RICE-5", quantity: 1 }] });
      expect(byId.isError).toBe(true);
      expect(byId.content[0].text).toMatch(/not found/i);
    }
    const bySku = await callTool(caller(), "create_order", { customer_id: 1, items: [{ sku: MARK[them].sku, quantity: 1 }] });
    expect(bySku.isError).toBe(true);
    const [{ n: after }] = await ownSql.query("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [caller().orgId]);
    expect(after).toBe(before);
  });

  it("a token for the other company is refused (no switching by token)", async () => {
    const token = await mintToken(caller().userId, victim().orgId);
    expect((await mcpFetch(token, "tools/list", {})).status).toBe(403);
  });

  it("remove_member can't reach the other company's people", async () => {
    const result = await callTool(caller(), "remove_member", { email: victim().email });
    expect(result.content[0].text).toMatch(/not a member of this company/);
    const still = await env.AUTH_DB.prepare("SELECT 1 FROM member WHERE userId = ? AND organizationId = ?").bind(victim().userId, victim().orgId).first();
    expect(still).not.toBeNull();
  });

  it("KV: its cache key is its own, and a value planted under the other company's key never reaches it", async () => {
    await env.TENANT_KV.put(`org:${victim().orgId}:settings`, JSON.stringify({ currency: "XXX", fiscal_year_start: 1, sales_threshold: 1 }));
    const mine = await callTool(caller(), "get_company_settings", {});
    expect(mine.structuredContent!.currency).not.toBe("XXX");
    expect(await env.TENANT_KV.get(`org:${caller().orgId}:settings`)).not.toBeNull();
    await env.TENANT_KV.delete(`org:${victim().orgId}:settings`);
  });
});

describe("the database wall holds without the code wall", () => {
  // As the Worker's connector role, with the company set to SHARED and a
  // query that has no WHERE clause at all: RLS must still filter.
  async function asConnector(connectionString: string, orgId: string, sql: string): Promise<Record<string, unknown>[]> {
    const client = new Client({ connectionString });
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

  it("a query with its WHERE removed sees only the company that is set, in the shared database", async () => {
    for (const table of ["customers", "products", "orders", "order_items", "company_settings", "tenants"]) {
      const rows = await asConnector(env.HYPERDRIVE.connectionString, shared.orgId, `SELECT DISTINCT org_id FROM ${table}`);
      expect(rows, table).toEqual([{ org_id: shared.orgId }]);
    }
  });

  it("even if a company were routed to the wrong database, it would see nothing there", async () => {
    // The shared company pointed at the enterprise database: RLS shows it no rows.
    for (const table of ["customers", "orders", "company_settings"]) {
      const rows = await asConnector(env.HYPERDRIVE_ENTERPRISE.connectionString, shared.orgId, `SELECT count(*)::int AS n FROM ${table}`);
      expect(rows, table).toEqual([{ n: 0 }]);
    }
  });

  it("with no company set, a query sees nothing in either database", async () => {
    for (const cs of [env.HYPERDRIVE.connectionString, env.HYPERDRIVE_ENTERPRISE.connectionString]) {
      const rows = await asConnector(cs, "", "SELECT count(*)::int AS n FROM orders");
      expect(rows).toEqual([{ n: 0 }]);
    }
  });
});

describe("company life cycle across tiers", () => {
  it("an enterprise member loses access on the very next call after removal", async () => {
    expect((await mcpFetch(enterpriseMember.token, "tools/list", {})).status).toBe(200);
    const result = await callApproved(enterprise, "remove_member", { email: enterpriseMember.email });
    expect(result.isError).toBeFalsy();
    expect((await mcpFetch(enterpriseMember.token, "tools/list", {})).status).toBe(403);
  });

  it("an enterprise admin demoted to member loses admin tools on the very next call", async () => {
    const boss = await newUser("suite-ent-boss");
    await addMember(enterprise.orgId, boss.userId, "admin");
    const asBoss = { ...boss, orgId: enterprise.orgId, token: await mintToken(boss.userId, enterprise.orgId) };
    expect((await callTool(asBoss, "update_company_settings", { fiscal_year_start: 4 })).isError).toBeFalsy();
    await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?").bind(boss.userId, enterprise.orgId).run();
    expect((await callTool(asBoss, "update_company_settings", { fiscal_year_start: 5 })).content[0].text).toMatch(/403/);
  });

  it("a company with no tenants row is refused, never sent to the shared database", async () => {
    const orphan = await newUser("suite-orphan");
    await ownerSql().query("DELETE FROM tenants WHERE org_id = $1", [orphan.orgId]);
    expect((await mcpFetch(orphan.token, "tools/list", {})).status).toBe(403);
  });
});

describe("the surface itself", () => {
  it("has no tool input that names a company or user, and every tool refuses extra keys", async () => {
    for (const tool of await listTools(shared)) {
      const keys = Object.keys(tool.inputSchema.properties ?? {});
      expect(keys.filter((k) => /org|company|tenant|user/i.test(k)), tool.name).toEqual([]);
      expect(tool.inputSchema.additionalProperties, tool.name).toBe(false);
    }
  });

  it("has no prompts, so no prompt can carry another company's data", async () => {
    // The server doesn't offer the prompts feature at all.
    const res = await mcpFetch(shared.token, "prompts/list", {});
    expect(((await res.json()) as { error?: { code: number } }).error?.code).toBe(-32601);
    const get = await mcpFetch(shared.token, "prompts/get", { name: "anything" }, "anything");
    expect(((await get.json()) as { error?: { code: number } }).error?.code).toBe(-32601);
  });

  it("lists only the seven widget pages and the order template, no company rows", async () => {
    const list = await rpc(shared, "resources/list");
    const uris = (list.result as { resources: { uri: string }[] }).resources.map((r) => r.uri.replace(/-[0-9a-f]{8}\.html$/, ""));
    // Step 14 adds the task-status widget; still no company data in any URI.
    // Step 19 adds kpi-cards and sales-dashboard; step 20 adds plan-usage.
    expect(uris.sort()).toEqual([
      "ui://stockroom/kpi-cards",
      "ui://stockroom/order-form",
      "ui://stockroom/orders-table",
      "ui://stockroom/plan-usage",
      "ui://stockroom/sales-chart",
      "ui://stockroom/sales-dashboard",
      "ui://stockroom/task-status",
    ]);
    const templates = await rpc(shared, "resources/templates/list");
    const found = (templates.result as { resourceTemplates: { uriTemplate: string }[] }).resourceTemplates.map((t) => t.uriTemplate);
    // skill:// is the SDK skills extension's template; skill URIs hold no company id.
    expect(found.filter((t) => !t.startsWith("skill://"))).toEqual(["stockroom://orders/{order_no}"]);
  });
});
