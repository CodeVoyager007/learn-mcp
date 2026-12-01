// The data matrix (book lesson 19.12): act as one company against every
// table and every tool, and find nothing of another company's.
//
// Two walls are tested separately, so a bug in one shows up even while the
// other still holds:
// 1. The database: as the stockroom_app connector, with company A set, every
//    business table shows only A's rows, takes no write for B, and shows
//    nothing at all when no company is set. Plus the gaps row-level security
//    doesn't cover (lesson 19.10): role attributes, TRUNCATE, SECURITY
//    DEFINER functions and views.
// 2. The tools: every tool, called as A, returns A's data and none of B's,
//    and "not found" reads the same for B's ids as for ids that don't exist.
import { env } from "cloudflare:workers";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { COMPARISON_NAMES } from "../src/compare-designs";
import { ORDER_SQL } from "../src/order-tools";
import { QUESTION_NAMES, QUESTIONS } from "../src/sales-questions";
import { type Caller, callTool, deleteSales, newUser, ownerSql, seedSales } from "./helpers";

const TABLES = [
  "public.customers",
  "public.categories",
  "public.products",
  "public.orders",
  "public.order_items",
  "staging.flat_sales",
  "staging.sales_1nf",
  "staging.orders_2nf",
  "staging.products_2nf",
  "staging.order_items_2nf",
];
// The tables the connector may read. It has no grant at all on the others.
const READABLE = ["public.customers", "public.categories", "public.products", "public.orders", "public.order_items", "staging.flat_sales"];

// Bob's rows that exist nowhere else. Any of these in Alice's results is a leak.
const BOB_MARKERS = ["Bob Only Traders", "bob-only@example.com", "Gilgit", "BOB-1", "BOBX-1", "Bob Secret Sauce"];

let alice: Caller;
let bob: Caller;
let bobCustomerId = 0;

beforeAll(async () => {
  alice = await newUser("alice");
  bob = await newUser("bob");
  await seedSales(alice.orgId);
  await seedSales(bob.orgId);
  const sql = ownerSql();
  const [customer] = await sql.query(
    "INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Bob Only Traders', 'bob-only@example.com', 'Gilgit') RETURNING customer_id",
    [bob.orgId],
  );
  bobCustomerId = Number(customer.customer_id);
  await sql.query(
    `INSERT INTO products (org_id, sku, name, category_id, list_price)
     SELECT $1, 'BOBX-1', 'Bob Secret Sauce', category_id, 999 FROM categories WHERE org_id = $1 AND name = 'Spices'`,
    [bob.orgId],
  );
  await sql.query("INSERT INTO orders (org_id, order_no, customer_id, ordered_on) VALUES ($1, 'BOB-1', $2, '2026-11-20')", [bob.orgId, bobCustomerId]);
  await sql.query(
    `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
     SELECT $1, o.order_id, p.product_id, 500, 999 FROM orders o, products p
     WHERE o.org_id = $1 AND p.org_id = $1 AND o.order_no = 'BOB-1' AND p.sku = 'BOBX-1'`,
    [bob.orgId],
  );
  // And a spreadsheet row, so compare_designs has a Bob-only row to leak.
  await sql.query(
    `INSERT INTO staging.flat_sales (org_id, row_no, order_no, order_date, customer_name, customer_email, customer_city,
       product_sku, product_name, category, category_tax_rate, list_price, quantity, unit_price)
     VALUES ($1, 99999, 'BOB-1', '2026-11-20', 'Bob Only Traders', 'bob-only@example.com', 'Gilgit',
       'BOBX-1', 'Bob Secret Sauce', 'Spices', 0.10, '999', '500', '999')`,
    [bob.orgId],
  );
});

afterAll(async () => {
  await deleteSales(alice.orgId);
  await deleteSales(bob.orgId);
});

// Runs fn on one connector connection, inside a transaction with the given
// company set (or none), and always rolls back.
async function asConnector<T>(orgId: string | null, fn: (q: (text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
  client.on("error", () => {}); // see forTenant in src/sales-db.ts
  await client.connect();
  try {
    await client.query("BEGIN");
    if (orgId !== null) await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    return await fn(async (text, params) => (await client.query(text, params)).rows);
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    await client.end();
  }
}

describe("wall 1: the database, as the connector role", () => {
  it.each(READABLE)("%s shows company A only its own rows, even with no WHERE clause", async (table) => {
    const rows = await asConnector(alice.orgId, (q) => q(`SELECT DISTINCT org_id FROM ${table}`));
    expect(rows).toEqual([{ org_id: alice.orgId }]);
  });

  it.each(READABLE)("%s shows nothing when no company is set (fails closed)", async (table) => {
    const [row] = await asConnector(null, (q) => q(`SELECT count(*)::int AS n FROM ${table}`));
    expect(row.n).toBe(0);
  });

  it("refuses to insert a row for company B while company A is set (WITH CHECK)", async () => {
    await expect(
      asConnector(alice.orgId, (q) =>
        q("INSERT INTO orders (org_id, order_no, customer_id, ordered_on) VALUES ($1, 'LEAK-1', $2, current_date)", [bob.orgId, bobCustomerId]),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("lets the connector change nothing it shouldn't: no UPDATE, DELETE, TRUNCATE or DDL", async () => {
    for (const statement of [
      "UPDATE customers SET city = 'X'",
      "DELETE FROM order_items",
      "TRUNCATE orders",
      "CREATE TABLE leak (x int)",
      "SELECT staging.copy_demo_sales('x')",
      "SELECT count(*) FROM staging.sales_1nf",
    ]) {
      await expect(asConnector(alice.orgId, (q) => q(statement)), statement).rejects.toThrow(/permission denied/);
    }
  });

  it("forces row-level security on every business table", async () => {
    const rows = await ownerSql().query(
      `SELECT n.nspname || '.' || c.relname AS name, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname || '.' || c.relname = ANY($1::text[])`,
      [TABLES],
    );
    expect(rows).toHaveLength(TABLES.length);
    for (const row of rows) expect(row, String(row.name)).toMatchObject({ enabled: true, forced: true });
  });

  it("gives every business table a policy with both USING and WITH CHECK", async () => {
    const policies = await ownerSql().query(
      `SELECT schemaname || '.' || tablename AS name, qual, with_check FROM pg_policies WHERE schemaname || '.' || tablename = ANY($1::text[])`,
      [TABLES],
    );
    expect(policies).toHaveLength(TABLES.length);
    for (const p of policies) {
      expect(p.qual, String(p.name)).toContain("current_setting('app.tenant_id'");
      expect(p.with_check, String(p.name)).toContain("current_setting('app.tenant_id'");
    }
  });

  it("connects as a role with no BYPASSRLS, no superuser and no role memberships", async () => {
    const [role] = await asConnector(null, (q) =>
      q(`SELECT current_user AS name, rolbypassrls, rolsuper, rolcreaterole, rolcreatedb,
                (SELECT count(*)::int FROM pg_auth_members WHERE member = r.oid) AS memberships
         FROM pg_roles r WHERE rolname = current_user`),
    );
    expect(role).toEqual({ name: "stockroom_app", rolbypassrls: false, rolsuper: false, rolcreaterole: false, rolcreatedb: false, memberships: 0 });
  });

  it("leaves neither role a TRUNCATE right on any business table", async () => {
    const rows = await ownerSql().query(
      `SELECT t AS name, has_table_privilege('stockroom_app', t, 'TRUNCATE') AS connector, has_table_privilege(current_user, t, 'TRUNCATE') AS owner
       FROM unnest($1::text[]) AS t`,
      [TABLES],
    );
    for (const row of rows) expect(row, String(row.name)).toMatchObject({ connector: false, owner: false });
  });

  it("gives the connector no SECURITY DEFINER function, and no view that isn't security_invoker", async () => {
    const definers = await ownerSql().query(
      `SELECT p.oid::regprocedure::text AS fn FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname IN ('public', 'staging') AND p.prosecdef AND has_function_privilege('stockroom_app', p.oid, 'EXECUTE')`,
    );
    expect(definers).toEqual([]);
    const views = await ownerSql().query(
      `SELECT n.nspname || '.' || c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relkind IN ('v', 'm') AND n.nspname IN ('public', 'staging')
         AND has_table_privilege('stockroom_app', c.oid, 'SELECT')
         AND NOT (c.relkind = 'v' AND coalesce(c.reloptions::text[] @> ARRAY['security_invoker=true'], false))`,
    );
    expect(views).toEqual([]);
  });
});

describe("wall 2: every tool, as company A", () => {
  // Each tool, with arguments that would show Bob's rows if anything leaked.
  const calls: [string, Record<string, unknown>][] = [
    ["describe_schema", {}],
    ...QUESTION_NAMES.map((question): [string, Record<string, unknown>] => ["answer_business_question", { question, limit: 50 }]),
    ...COMPARISON_NAMES.map((comparison): [string, Record<string, unknown>] => ["compare_designs", { comparison }]),
    ["list_orders", { limit: 50 }],
    ["list_orders", { customer: "Bob Only", limit: 50 }],
    ["list_orders", { product_sku: "BOBX-1", limit: 50 }],
    ["list_orders", { start_date: "2026-11-20", end_date: "2026-11-20", limit: 50 }],
    ["get_sales_summary", { group_by: "month" }],
    ["get_sales_summary", { group_by: "product", limit: 50 }],
    ["get_sales_summary", { group_by: "customer", limit: 50 }],
  ];

  it.each(calls)("%s %j shows none of Bob's rows", async (tool, args) => {
    const result = await callTool(alice, tool, args);
    expect(result.isError, result.content[0]?.text).toBeFalsy();
    const everything = JSON.stringify(result);
    for (const marker of BOB_MARKERS) expect(everything, marker).not.toContain(marker);
  });

  it("shows Bob his own rows through the same tools (so the matrix can see a leak)", async () => {
    const orders = await callTool(bob, "list_orders", { customer: "Bob Only" });
    expect(JSON.stringify(orders)).toContain("BOB-1");
    const products = await callTool(bob, "get_sales_summary", { group_by: "product", limit: 50 });
    expect(JSON.stringify(products)).toContain("BOBX-1");
  });

  it("shows Alice her own data in every read tool (so a query that lost its company fails here)", async () => {
    const page = await callTool(alice, "list_orders", {});
    expect((page.structuredContent as { matching_orders: number }).matching_orders).toBeGreaterThan(0);
    const summary = await callTool(alice, "get_sales_summary", { group_by: "month" });
    expect((summary.structuredContent as { totals: { orders: number } }).totals.orders).toBeGreaterThan(0);
    const schema = await callTool(alice, "describe_schema", {});
    expect(JSON.stringify(schema.structuredContent)).toMatch(/"name":"orders"[^}]*"rows":[1-9]/);
  });

  it("says the same 'not found' for Bob's customer as for one that doesn't exist, and writes nothing", async () => {
    const items = [{ sku: "RICE-5", quantity: 1 }];
    const bobs = await callTool(alice, "create_order", { customer_id: bobCustomerId, items });
    const none = await callTool(alice, "create_order", { customer_id: 2_000_000_000, items });
    expect(bobs.isError).toBe(true);
    expect(bobs.content[0].text.replace(String(bobCustomerId), "N")).toBe(none.content[0].text.replace("2000000000", "N"));

    const [aliceCustomer] = await ownerSql().query("SELECT customer_id FROM customers WHERE org_id = $1 LIMIT 1", [alice.orgId]);
    const bobSku = await callTool(alice, "create_order", { customer_id: Number(aliceCustomer.customer_id), items: [{ sku: "BOBX-1", quantity: 1 }] });
    const noSku = await callTool(alice, "create_order", { customer_id: Number(aliceCustomer.customer_id), items: [{ sku: "ZZZZ-9", quantity: 1 }] });
    expect(bobSku.content[0].text.replace("BOBX-1", "S")).toBe(noSku.content[0].text.replace("ZZZZ-9", "S"));

    const [{ n }] = await ownerSql().query("SELECT count(*)::int AS n FROM orders WHERE org_id = $1 AND customer_id = $2", [bob.orgId, bobCustomerId]);
    expect(n).toBe(1); // only BOB-1
  });

  it("puts the company filter in every query a tool runs", () => {
    const all = [...QUESTION_NAMES.map((q) => QUESTIONS[q].sql), ...Object.values(ORDER_SQL)];
    for (const sql of all) expect(sql).toMatch(/\borg_id = \$1\b/);
  });
});
