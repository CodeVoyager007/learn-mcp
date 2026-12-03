// Step 7, prompt 4: the tenant router. A shared company and an enterprise
// company use the same tools; their data lives in different databases.
import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connectionStringFor, TenantRoutingError } from "../src/tenant-router";
import type { TenantContext } from "../src/tenant";
import { type Caller, callTool, deleteEnterpriseSales, deleteSales, enterpriseOwnerSql, makeEnterprise, mcpFetch, newUser, ownerSql, seedSales } from "./helpers";

let shared: Caller;
let enterprise: Caller;

beforeAll(async () => {
  shared = await newUser("router-shared");
  enterprise = await newUser("router-enterprise");
  await seedSales(shared.orgId);
  await makeEnterprise(enterprise.orgId);
  // A marker only the enterprise company has, in its own database.
  await enterpriseOwnerSql().query(
    "INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Enterprise Only Retail', 'ent-only@example.com', 'Quetta')",
    [enterprise.orgId],
  );
});

afterAll(async () => {
  await deleteSales(shared.orgId);
  await deleteEnterpriseSales(enterprise.orgId);
});

const base: TenantContext = { orgId: "o", userId: "u", role: "member", tier: "shared", dbBinding: null, requestId: "r" };

describe("the router picks the database", () => {
  it("sends a shared company to the shared Hyperdrive config", () => {
    expect(connectionStringFor(env, base)).toBe(env.HYPERDRIVE.connectionString);
  });

  it("sends an enterprise company to its own Hyperdrive config", () => {
    const cs = connectionStringFor(env, { ...base, tier: "enterprise", dbBinding: "HYPERDRIVE_ENTERPRISE" });
    expect(cs).toBe(env.HYPERDRIVE_ENTERPRISE.connectionString);
    expect(cs).not.toBe(env.HYPERDRIVE.connectionString);
  });

  it("refuses a binding that is missing, is the shared one, or isn't a database", () => {
    for (const dbBinding of [null, "HYPERDRIVE", "HYPERDRIVE_NOPE", "TENANT_KV", "AUTH_DB", "BETTER_AUTH_SECRET"]) {
      expect(() => connectionStringFor(env, { ...base, tier: "enterprise", dbBinding }), String(dbBinding)).toThrow(TenantRoutingError);
    }
    expect(() => connectionStringFor(env, { ...base, dbBinding: "HYPERDRIVE_ENTERPRISE" })).toThrow(TenantRoutingError);
  });

  it("gives a clear 503, not a tool failure, when an enterprise binding is missing", async () => {
    const lost = await newUser("router-lost");
    // The registry's CHECK only allows HYPERDRIVE_<NAME>; this one passes it
    // but no such binding exists on the Worker.
    await ownerSql().query("UPDATE tenants SET tier = 'enterprise', db_binding = 'HYPERDRIVE_GONE' WHERE org_id = $1", [lost.orgId]);
    const res = await mcpFetch(lost.token, "tools/list", {});
    expect(res.status).toBe(503);
  });
});

describe("the same tools, two tiers", () => {
  async function customers(caller: Caller): Promise<string[]> {
    const result = await callTool(caller, "answer_business_question", { question: "top_customers", limit: 50 });
    expect(result.isError).toBeFalsy();
    return (result.structuredContent!.rows as { customer: string }[]).map((r) => r.customer);
  }

  it("shows each company its own data from its own database", async () => {
    expect(await customers(enterprise)).toContain("Karachi Foods");
    expect(await customers(shared)).toContain("Karachi Foods");
    const list = await callTool(enterprise, "list_orders", { limit: 1 });
    expect(list.structuredContent!.matching_orders).toBe(195);
  });

  it("keeps the enterprise company's rows out of the shared database entirely", async () => {
    const [{ n }] = await ownerSql().query("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [enterprise.orgId]);
    expect(n).toBe(0);
    const [{ m }] = await enterpriseOwnerSql().query("SELECT count(*)::int AS m FROM orders WHERE org_id = $1", [shared.orgId]);
    expect(m).toBe(0);
  });

  it("writes an enterprise order into the enterprise database", async () => {
    const [{ customer_id }] = await enterpriseOwnerSql().query("SELECT customer_id FROM customers WHERE org_id = $1 AND email = 'ent-only@example.com'", [
      enterprise.orgId,
    ]);
    const created = await callTool(enterprise, "create_order", { customer_id: Number(customer_id), items: [{ sku: "RICE-5", quantity: 2 }] });
    expect(created.isError, created.content[0].text).toBeFalsy();
    const orderNo = created.structuredContent!.order_no as string;
    expect(await enterpriseOwnerSql().query("SELECT 1 FROM orders WHERE org_id = $1 AND order_no = $2", [enterprise.orgId, orderNo])).toHaveLength(1);
    expect(await ownerSql().query("SELECT 1 FROM orders WHERE org_id = $1", [enterprise.orgId])).toHaveLength(0);
  });

  it("never shows the enterprise marker to the shared company", async () => {
    expect(await customers(shared)).not.toContain("Enterprise Only Retail");
  });

  it("keeps forced RLS and a connector without BYPASSRLS in the dedicated database too", async () => {
    const sql = enterpriseOwnerSql();
    const [role] = await sql.query(
      `SELECT rolbypassrls, rolsuper, (SELECT count(*)::int FROM pg_auth_members WHERE member = r.oid) AS memberships
       FROM pg_roles r WHERE rolname = 'stockroom_app'`,
    );
    expect(role).toEqual({ rolbypassrls: false, rolsuper: false, memberships: 0 });
    const tables = await sql.query(
      `SELECT c.relname AS name, c.relforcerowsecurity AS forced FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname IN ('customers','categories','products','orders','order_items','tenants')`,
    );
    expect(tables).toHaveLength(6);
    for (const t of tables) expect(t.forced, String(t.name)).toBe(true);
  });

  it("runs the same migrations in both databases", async () => {
    const names = async (sql: ReturnType<typeof ownerSql>) =>
      (await sql.query("SELECT name FROM schema_migrations ORDER BY name")).map((r) => r.name);
    expect(await names(enterpriseOwnerSql())).toEqual(await names(ownerSql()));
  });
});
