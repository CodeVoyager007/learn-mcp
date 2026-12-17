// The data matrix for Stockroom Inventory: act as one company against every
// table and find nothing of another company's.
//
// This file tests the database wall on its own, as the stockroom_app
// connector, so a bug here shows up even while the tools still filter by
// company. The tool wall (every tool, guessed ids, forged tokens) is in
// tests/tenancy/cross-tenant.test.ts.
import { env } from "cloudflare:workers";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Caller, callTool, clearInventory, newUser, ownerSql, seedInventory } from "./helpers";

// Every table that holds one company's rows.
const TENANT_TABLES = [
  "public.suppliers",
  "public.products",
  "public.purchase_orders",
  "public.purchase_order_lines",
  "public.stock_movements",
  "public.company_settings",
  "public.tool_audit",
  "public.company_billing",
  "public.checkout_sessions",
  "public.stripe_events",
];
// The inventory tables both companies have rows in after the demo seed.
const SEEDED = ["public.suppliers", "public.products", "public.purchase_orders", "public.purchase_order_lines", "public.stock_movements"];

let owl: Caller;
let fox: Caller;
let foxSupplierId = 0;
let foxProductId = 0;

beforeAll(async () => {
  owl = await newUser("matrix-owl");
  fox = await newUser("matrix-fox");
  await seedInventory(owl.orgId, owl.userId);
  await seedInventory(fox.orgId, fox.userId);
  const sql = ownerSql();
  const [s] = await sql.query(
    "INSERT INTO suppliers (org_id, name, email, terms) VALUES ($1, 'Fox Hidden Wholesale', 'fox-hidden@example.com', 'fox private terms') RETURNING supplier_id",
    [fox.orgId],
  );
  foxSupplierId = Number(s.supplier_id);
  const [p] = await sql.query(
    "INSERT INTO products (org_id, sku, name, supplier_id, unit_cost, reorder_point, reorder_qty) VALUES ($1, 'FOXX-1', 'Fox Hidden Spice', $2, 999, 1, 5) RETURNING product_id",
    [fox.orgId, foxSupplierId],
  );
  foxProductId = Number(p.product_id);
});

afterAll(async () => {
  await clearInventory(owl.orgId);
  await clearInventory(fox.orgId);
});

// Runs fn on one connector connection, inside a transaction with the given
// company set (or none), and always rolls back.
async function asConnector<T>(orgId: string | null, fn: (q: (text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
  client.on("error", () => {});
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

describe("the database, as the connector role", () => {
  it.each(SEEDED)("%s shows company A only its own rows, even with no WHERE clause", async (table) => {
    const rows = await asConnector(owl.orgId, (q) => q(`SELECT DISTINCT org_id FROM ${table}`));
    expect(rows).toEqual([{ org_id: owl.orgId }]);
  });

  it.each(TENANT_TABLES)("%s holds no row of another company for company A", async (table) => {
    const [row] = await asConnector(owl.orgId, (q) => q(`SELECT count(*)::int AS n FROM ${table} WHERE org_id <> $1`, [owl.orgId]));
    expect(row.n).toBe(0);
  });

  it.each(TENANT_TABLES)("%s shows nothing when no company is set (fails closed)", async (table) => {
    const [row] = await asConnector(null, (q) => q(`SELECT count(*)::int AS n FROM ${table}`));
    expect(row.n).toBe(0);
  });

  it("refuses to insert a row for company B while company A is set (WITH CHECK)", async () => {
    await expect(
      asConnector(owl.orgId, (q) =>
        q("INSERT INTO stock_movements (org_id, product_id, change, kind, recorded_by) VALUES ($1, $2, 5, 'received', 'x')", [fox.orgId, foxProductId]),
      ),
    ).rejects.toThrow(/row-level security/);
    await expect(
      asConnector(owl.orgId, (q) => q("INSERT INTO suppliers (org_id, name) VALUES ($1, 'Planted')", [fox.orgId])),
    ).rejects.toThrow(/row-level security/);
  });

  it("can't reach company B's supplier through a foreign key while company A is set", async () => {
    await expect(
      asConnector(owl.orgId, (q) =>
        q("INSERT INTO products (org_id, sku, name, supplier_id, unit_cost, reorder_point, reorder_qty) VALUES ($1, 'STEAL-1', 'x', $2, 1, 1, 1)", [owl.orgId, foxSupplierId]),
      ),
    ).rejects.toThrow(/foreign key/);
  });

  it("lets the connector change nothing it shouldn't: no DELETE, history edits, TRUNCATE or DDL", async () => {
    for (const statement of [
      "DELETE FROM stock_movements",
      "UPDATE stock_movements SET change = 1",
      "UPDATE products SET unit_cost = 0",
      "UPDATE suppliers SET terms = 'x'",
      "UPDATE purchase_orders SET supplier_id = 1",
      "UPDATE purchase_order_lines SET quantity = 1",
      "DELETE FROM purchase_orders",
      "UPDATE tool_audit SET outcome = 'ok'",
      "UPDATE billing_plans SET monthly_units = 1",
      "TRUNCATE products",
      "CREATE TABLE leak (x int)",
      "SELECT demo.seed_company('x', 'y')",
      "SELECT demo.clear_company('x')",
    ]) {
      await expect(asConnector(owl.orgId, (q) => q(statement)), statement).rejects.toThrow(/permission denied/);
    }
  });

  it("forces row-level security on every table the connector can read", async () => {
    const rows = await ownerSql().query(
      `SELECT c.relname AS name, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r' AND has_table_privilege('stockroom_app', c.oid, 'SELECT')`,
    );
    expect(rows.length).toBeGreaterThanOrEqual(TENANT_TABLES.length + 2); // plus tenants and billing_plans
    for (const row of rows) expect(row, String(row.name)).toMatchObject({ enabled: true, forced: true });
  });

  it("gives every company table a tenant policy with both USING and WITH CHECK", async () => {
    const policies = await ownerSql().query(
      `SELECT schemaname || '.' || tablename AS name, qual, with_check FROM pg_policies
       WHERE policyname = 'tenant_isolation' AND schemaname || '.' || tablename = ANY($1::text[])`,
      [TENANT_TABLES],
    );
    expect(policies).toHaveLength(TENANT_TABLES.length);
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

  it("leaves neither role a TRUNCATE right on any company table", async () => {
    const rows = await ownerSql().query(
      `SELECT t AS name, has_table_privilege('stockroom_app', t, 'TRUNCATE') AS connector, has_table_privilege(current_user, t, 'TRUNCATE') AS owner
       FROM unnest($1::text[]) AS t`,
      [TENANT_TABLES],
    );
    for (const row of rows) expect(row, String(row.name)).toMatchObject({ connector: false, owner: false });
  });

  it("gives the connector no SECURITY DEFINER function and no view that isn't security_invoker", async () => {
    const definers = await ownerSql().query(
      `SELECT p.oid::regprocedure::text AS fn FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname IN ('public', 'demo') AND p.prosecdef AND has_function_privilege('stockroom_app', p.oid, 'EXECUTE')`,
    );
    expect(definers).toEqual([]);
    const views = await ownerSql().query(
      `SELECT n.nspname || '.' || c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relkind IN ('v', 'm') AND n.nspname IN ('public', 'demo')
         AND has_table_privilege('stockroom_app', c.oid, 'SELECT')
         AND NOT (c.relkind = 'v' AND coalesce(c.reloptions::text[] @> ARRAY['security_invoker=true'], false))`,
    );
    expect(views).toEqual([]);
  });
});

describe("not found reads the same for another company's ids", () => {
  it("answers a SKU of company B like a SKU nobody has", async () => {
    const theirs = await callTool(owl, "get_product_history", { sku: "FOXX-1" });
    const nobodys = await callTool(owl, "get_product_history", { sku: "ZZZZ-9" });
    expect(theirs.isError).toBe(true);
    expect(theirs.content[0].text.replace("FOXX-1", "S")).toBe(nobodys.content[0].text.replace("ZZZZ-9", "S"));
  });

  it("won't put company B's product on a purchase-order draft, and says so like any unknown SKU", async () => {
    const theirs = await callTool(owl, "add_to_po_draft", { items: [{ sku: "FOXX-1", quantity: 1 }] });
    const nobodys = await callTool(owl, "add_to_po_draft", { items: [{ sku: "ZZZZ-9", quantity: 1 }] });
    expect(theirs.isError).toBe(true);
    expect(theirs.content[0].text.replace("FOXX-1", "S")).toBe(nobodys.content[0].text.replace("ZZZZ-9", "S"));
  });

  it("won't add a product with company B's supplier name, and writes nothing", async () => {
    const result = await callTool(owl, "add_product", { sku: "OWL-NEW", name: "x", supplier: "Fox Hidden Wholesale", unit_cost: 1, reorder_point: 1, reorder_qty: 1 });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).not.toContain("fox-hidden@example.com");
    const [{ n }] = await ownerSql().query("SELECT count(*)::int AS n FROM products WHERE sku = 'OWL-NEW'");
    expect(n).toBe(0);
  });
});
