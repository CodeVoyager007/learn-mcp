// Step 7, prompt 3: one tenant context per request, the fail-closed tenants
// registry, strict tool inputs and the tenant-scoped name helpers.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { resolveTenant, type TenantContext, tenantEnvelope, tenantKey, tenantObjectName } from "../src/tenant";
import { addMember, callTool, listTools, mcpFetch, mintToken, newUser, ownerSql } from "./helpers";

const ctx: TenantContext = {
  orgId: "org-a",
  userId: "user-1",
  role: "staff",
  tier: "shared",
  dbBinding: null,
  requestId: "req-1",
};

describe("tenant-scoped names", () => {
  it("starts every KV key with the company", () => {
    expect(tenantKey(ctx, "settings")).toBe("org:org-a:settings");
    expect(tenantKey(ctx, "cache", "orders")).toBe("org:org-a:cache:orders");
  });

  it("refuses a key part that could pose as another key's space", () => {
    expect(() => tenantKey(ctx, "x:org:org-b")).toThrow();
    expect(() => tenantKey(ctx, "")).toThrow();
    expect(() => tenantKey(ctx)).toThrow();
  });

  it("names Durable Objects per user in a company, or per company", () => {
    expect(tenantObjectName(ctx)).toBe("org:org-a:user:user-1");
    expect(tenantObjectName(ctx, { scope: "company" })).toBe("org:org-a");
  });

  it("builds the envelope only from the resolved context", () => {
    expect(tenantEnvelope(ctx)).toEqual({ orgId: "org-a", userId: "user-1", requestId: "req-1" });
  });
});

describe("resolving the tenant", () => {
  it("resolves company, user, role and tier from the token and the databases", async () => {
    const alice = await newUser("ctx-alice");
    const tenant = await resolveTenant(env.AUTH_DB, { sub: alice.userId, org_id: alice.orgId }, async () => ({
      tier: "shared",
      dbBinding: null,
    }));
    expect(tenant).toMatchObject({ userId: alice.userId, orgId: alice.orgId, role: "manager", tier: "shared", dbBinding: null });
    expect(tenant.requestId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("gives a new company a shared tenants row at sign-up", async () => {
    const user = await newUser("ctx-new");
    const rows = await ownerSql().query("SELECT tier, db_binding FROM tenants WHERE org_id = $1", [user.orgId]);
    expect(rows).toEqual([{ tier: "shared", db_binding: null }]);
  });

  it("refuses a company with no tenants row (fail closed, never defaults to shared)", async () => {
    const user = await newUser("ctx-unprovisioned");
    await ownerSql().query("DELETE FROM tenants WHERE org_id = $1", [user.orgId]);
    const res = await mcpFetch(user.token, "tools/list", {});
    expect(res.status).toBe(403);
    expect(await res.text()).toMatch(/not set up/);
  });

  it("lets the connector create only a shared row, only for the company set", async () => {
    // As the Worker's role: an enterprise row, or a row for another company,
    // is refused by the insert policy.
    const { Client } = await import("pg");
    const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
    client.on("error", () => {});
    await client.connect();
    try {
      for (const [org, tier, binding] of [
        ["org-self", "enterprise", "HYPERDRIVE_EVIL"],
        ["org-other", "shared", null],
      ] as const) {
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id', 'org-self', true)");
        await expect(client.query("INSERT INTO tenants (org_id, tier, db_binding) VALUES ($1, $2, $3)", [org, tier, binding])).rejects.toThrow(
          /row-level security|check constraint/,
        );
        await client.query("ROLLBACK");
      }
      // And it has no UPDATE, so it can't move its own company to another tier.
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', 'org-self', true)");
      await expect(client.query("UPDATE tenants SET tier = 'enterprise' WHERE org_id = 'org-self'")).rejects.toThrow(/permission denied/);
      await client.query("ROLLBACK");
    } finally {
      await client.end();
    }
  });
});

describe("no tool takes a company or user from its input", () => {
  it("refuses an extra org_id or user_id argument on every tool, instead of ignoring it", async () => {
    const alice = await newUser("ctx-strict");
    const bob = await newUser("ctx-strict-other");
    const valid: Record<string, Record<string, unknown>> = {
      answer_business_question: { question: "top_customers" },
      compare_designs: { comparison: "customer_cities" },
      get_sales_summary: { group_by: "month" },
      create_order: { customer_id: 1, items: [{ sku: "RICE-5", quantity: 1 }] },
    };
    for (const tool of await listTools(alice)) {
      for (const extra of [{ org_id: bob.orgId }, { user_id: bob.userId }]) {
        const result = await callTool(alice, tool.name, { ...(valid[tool.name] ?? {}), ...extra });
        expect(result.isError, `${tool.name} accepted ${Object.keys(extra)[0]}`).toBe(true);
      }
      expect(tool.inputSchema.additionalProperties, tool.name).toBe(false);
    }
  }, 180_000);

  it("applies a demotion and a removal on the very next call with the same token", async () => {
    const owner = await newUser("ctx-owner");
    const staff = await newUser("ctx-staff");
    await addMember(owner.orgId, staff.userId, "admin");
    const token = await mintToken(staff.userId, owner.orgId);
    const asStaff = { ...staff, orgId: owner.orgId, token };
    expect((await callTool(asStaff, "list_company_members", {})).isError).toBeFalsy();

    await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?").bind(staff.userId, owner.orgId).run();
    const demoted = await callTool(asStaff, "list_company_members", {});
    expect(demoted.isError).toBe(true);
    expect(demoted.content[0].text).toMatch(/403/);

    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ? AND organizationId = ?").bind(staff.userId, owner.orgId).run();
    expect((await mcpFetch(token, "tools/list", {})).status).toBe(403);
  });
});
