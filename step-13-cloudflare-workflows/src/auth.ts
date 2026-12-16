import { env } from "cloudflare:workers";
import { type Auth, buildAuth } from "./auth-config";
import { fetchClientMetadataOnWorkers } from "./cimd-fetch";
import { provisionSharedTenant } from "./tenant-registry";

// One Better Auth instance per Worker copy, built on first use. It holds
// configuration and bindings, never request data: sessions and tokens live
// in D1, so any copy of the Worker can answer any request.
let instance: Auth | null = null;

export function getAuth(): Auth {
  if (!instance) {
    if (!env.BETTER_AUTH_SECRET) throw new Error("BETTER_AUTH_SECRET is not set (see .dev.vars.example)");
    instance = buildAuth({
      database: env.AUTH_DB,
      db: env.AUTH_DB,
      secret: env.BETTER_AUTH_SECRET,
      baseURL: env.BETTER_AUTH_URL,
      fetchClientMetadata: fetchClientMetadataOnWorkers,
      // The tenants registry lives in the shared database (migration 0007).
      provisionTenant: (orgId) => provisionSharedTenant(env.HYPERDRIVE.connectionString, orgId),
    });
  }
  return instance;
}
