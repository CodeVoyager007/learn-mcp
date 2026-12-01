import { type ForTenant, salesFor } from "./sales-db";
import type { TenantContext } from "./tenant";

// The ONE place that turns a tenant context into a database connection.
//
// - Shared tier: the shared Hyperdrive config. Row-level security on
//   app.tenant_id keeps each company to its own rows.
// - Enterprise tier: the company's own Hyperdrive binding, named in its
//   tenants row, pointing at its own Neon database. That database has the
//   same migrations, the same stockroom_app role and the same forced RLS,
//   so the company still has both walls inside its own database.
//
// Tools get back the same forTenant function either way and never learn
// which tier they are on. Hyperdrive caching is off for every config.

export class TenantRoutingError extends Error {}

interface HyperdriveLike {
  connectionString: string;
}

function isHyperdrive(value: unknown): value is HyperdriveLike {
  return typeof value === "object" && value !== null && typeof (value as HyperdriveLike).connectionString === "string";
}

export function connectionStringFor(env: Env, tenant: TenantContext): string {
  if (tenant.tier === "shared") {
    if (tenant.dbBinding !== null) throw new TenantRoutingError("A shared-tier company can't name a database");
    return env.HYPERDRIVE.connectionString;
  }
  const name = tenant.dbBinding;
  // Only HYPERDRIVE_<NAME> bindings, and never the shared one: a registry
  // row can't route an enterprise company back into the shared tables, or
  // to a binding that isn't a database at all (a KV namespace, a secret).
  if (!name || !/^HYPERDRIVE_[A-Z0-9_]+$/.test(name)) throw new TenantRoutingError("Enterprise company has no valid database binding");
  const binding = (env as unknown as Record<string, unknown>)[name];
  if (!isHyperdrive(binding)) throw new TenantRoutingError(`No Hyperdrive binding named ${name} on this Worker`);
  return binding.connectionString;
}

// What every tool and resource gets: the company's own forTenant.
export function routeTenant(env: Env, tenant: TenantContext): ForTenant {
  return salesFor(connectionStringFor(env, tenant), tenant);
}
