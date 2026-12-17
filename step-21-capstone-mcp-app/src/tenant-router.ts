import { type ForTenant, inventoryFor } from "./inventory-db";
import type { TenantContext } from "./tenant";

// The ONE place that turns a tenant context into a database connection.
//
// Stockroom Inventory keeps every company in shared tables under forced
// row-level security, so there is one Hyperdrive config. A tenants row that
// names a dedicated database is refused rather than guessed at: no tool or
// registry row can point a company anywhere else.

export class TenantRoutingError extends Error {}

export function connectionStringFor(env: Env, tenant: TenantContext): string {
  if (tenant.tier !== "shared" || tenant.dbBinding !== null) throw new TenantRoutingError("Only the shared tier exists on this server");
  return env.HYPERDRIVE.connectionString;
}

// What every tool gets: the company's own forTenant.
export function routeTenant(env: Env, tenant: TenantContext): ForTenant {
  return inventoryFor(connectionStringFor(env, tenant), tenant);
}
