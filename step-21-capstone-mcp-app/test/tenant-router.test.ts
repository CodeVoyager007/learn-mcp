// The tenant router: Stockroom Inventory has one tier (shared tables under
// forced row-level security), and a registry row that names anything else
// is refused with a clear 503 instead of being guessed at.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { connectionStringFor, TenantRoutingError } from "../src/tenant-router";
import type { TenantContext } from "../src/tenant";
import { mcpFetch, newUser, ownerSql } from "./helpers";

const base: TenantContext = { orgId: "o", userId: "u", role: "staff", tier: "shared", dbBinding: null, requestId: "r" };

describe("the router", () => {
  it("sends every company to the one Hyperdrive config", () => {
    expect(connectionStringFor(env, base)).toBe(env.HYPERDRIVE.connectionString);
  });

  it("refuses a context that names a database", () => {
    for (const dbBinding of ["HYPERDRIVE", "HYPERDRIVE_ENTERPRISE", "AUTH_DB"]) {
      expect(() => connectionStringFor(env, { ...base, dbBinding }), dbBinding).toThrow(TenantRoutingError);
    }
  });

  it("can't be pointed elsewhere from the registry: the table allows only the shared tier", async () => {
    const user = await newUser("router-tier");
    await expect(ownerSql().query("UPDATE tenants SET tier = 'enterprise' WHERE org_id = $1", [user.orgId])).rejects.toThrow(/check constraint/);
    await expect(ownerSql().query("UPDATE tenants SET db_binding = 'HYPERDRIVE_X' WHERE org_id = $1", [user.orgId])).rejects.toThrow(/check constraint/);
    expect((await mcpFetch(user.token, "tools/list", {})).status).toBe(200);
  });
});
