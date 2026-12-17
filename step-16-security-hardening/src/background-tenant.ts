import { findMembership } from "./memberships";
import type { ForTenant } from "./sales-db";
import type { Role, TenantContext, TenantEnvelope } from "./tenant";
import { readTenantRecord } from "./tenant-registry";
import { routeTenant, TenantRoutingError } from "./tenant-router";

// Shared by everything that runs after the request that started it: the
// import consumer (step 12) and the report Workflow (step 13).
//
// Background work gets only the tenant envelope (company, user, request).
// It never trusts a role captured when the work began: right before each
// consequential action it reads the user's CURRENT membership from D1.

// Thrown when background work can't continue and never will (the company is
// gone or has no valid database). Callers stop instead of retrying.
export class TenantGone extends Error {}

// The company's own database, routed from the tenants registry as it is now.
// The role inside is a placeholder: authority is checked with currentRole().
export async function companyDatabase(env: Env, envelope: TenantEnvelope): Promise<ForTenant> {
  const record = await readTenantRecord(env.HYPERDRIVE.connectionString, envelope.orgId);
  if (!record) throw new TenantGone("the company has no tenants row");
  const tenant: TenantContext = { ...envelope, role: "member", tier: record.tier, dbBinding: record.dbBinding };
  try {
    return routeTenant(env, tenant);
  } catch (error) {
    if (error instanceof TenantRoutingError) throw new TenantGone(error.message);
    throw error;
  }
}

// The user's role in the company right now, or null if they are no longer a
// member. Read from D1 on every call.
export async function currentRole(env: Env, userId: string, orgId: string): Promise<Role | null> {
  const membership = await findMembership(env.AUTH_DB, userId, orgId);
  if (!membership) return null;
  return membership.role.split(",").map((r) => r.trim()).includes("admin") ? "admin" : "member";
}
