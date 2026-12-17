import { Client, types } from "pg";
import type { TenantContext } from "./tenant";
import { inSpan } from "./observability";

// The only way tools reach Neon: forTenant(tenant, fn).
//
// It connects through Hyperdrive as the stockroom_app connector role (no
// BYPASSRLS, no schema rights), opens ONE transaction, sets the company for
// that transaction only, runs the tool's queries and commits. So:
//
// 1. Row-level security (migration 0006) filters every query to the company
//    in the verified token. The company is a bound parameter of
//    set_config(..., true): local to this transaction, so a pooled
//    connection reused by the next request starts with no company and sees
//    nothing (book lesson 19.9).
// 2. Our own check stays as a second wall: a business query that doesn't
//    filter on `org_id = $1` is refused before it reaches Neon, and $1 is
//    always the tenant's company, never tool input.
// 3. Reads run READ ONLY; tools that change data ask for a read-write
//    transaction. Every statement has a short timeout.
//
// A new Client per call is the Hyperdrive pattern: Hyperdrive keeps the real
// connections to Neon warm, so connecting is cheap, and nothing is held in
// the Worker between requests.

// Postgres `date` stays a YYYY-MM-DD string. The default turns it into a JS
// Date at local midnight, which shifts the day in JSON.
types.setTypeParser(1082, (value: string) => value);
// bigint ids (int8) as numbers: our ids are far below 2^53.
types.setTypeParser(20, (value: string) => Number(value));

// Column values as the driver returns them.
export type Row = Record<string, unknown>;

export interface TenantDb {
  // A business query for the caller's company. `params` become $2, $3, ...
  query<T extends Row = Row>(text: string, params?: unknown[]): Promise<T[]>;
  // A query on the database catalog (table and column definitions), which
  // holds no company data. Refused if it touches a business table.
  catalog<T extends Row = Row>(text: string, params?: unknown[]): Promise<T[]>;
  // Waits for, then holds until commit, a lock on the caller's company, so
  // two writes for the same company that must not interleave take turns.
  // Other companies never wait on it.
  lockCompany(): Promise<void>;
}

export type ForTenant = <T>(fn: (db: TenantDb) => Promise<T>, options?: { write?: boolean }) => Promise<T>;

const TENANT_FILTER = /\borg_id = \$1\b/;

export class TenantQueryError extends Error {}

export async function forTenant<T>(
  connectionString: string,
  tenant: TenantContext,
  fn: (db: TenantDb) => Promise<T>,
  options: { write?: boolean } = {},
): Promise<T> {
  // Step 17: one trace span per transaction, named by tier and mode.
  return inSpan("db.transaction", { tier: tenant.tier, write: options.write === true, request_id: tenant.requestId }, () =>
    runTransaction(connectionString, tenant, fn, options),
  );
}

async function runTransaction<T>(connectionString: string, tenant: TenantContext, fn: (db: TenantDb) => Promise<T>, options: { write?: boolean }): Promise<T> {
  const client = await openTransaction(connectionString, tenant, options.write === true);
  try {
    const db: TenantDb = {
      async query<R extends Row = Row>(text: string, params: unknown[] = []) {
        if (!TENANT_FILTER.test(text)) throw new TenantQueryError("Every tenant query must filter on org_id = $1");
        return (await client.query(text, [tenant.orgId, ...params])).rows as R[];
      },
      async catalog<R extends Row = Row>(text: string, params: unknown[] = []) {
        if (!/\b(information_schema|pg_catalog)\b/.test(text) || /\borg_id\b/.test(text)) {
          throw new TenantQueryError("Catalog queries may only read the database catalog");
        }
        return (await client.query(text, params)).rows as R[];
      },
      async lockCompany() {
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [tenant.orgId]);
      },
    };
    const result = await fn(db);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    // Step 7: every log line carries the company and the request, so one
    // company's incident can be traced without reading another's. Never
    // the query's parameters, rows or the connection string.
    const e = error as { code?: string };
    console.error("tenant transaction failed", { orgId: tenant.orgId, tier: tenant.tier, requestId: tenant.requestId, code: e?.code });
    throw error;
  } finally {
    await client.end().catch(() => {});
  }
}

// Connects, begins the transaction and sets the company. A connection that
// drops before the tool's own queries start is retried: nothing has run yet,
// so trying again is safe even for a write. (Rare behind Hyperdrive; more
// common in local dev, where each call opens its own TLS connection to Neon.)
async function openTransaction(connectionString: string, tenant: TenantContext, write: boolean): Promise<Client> {
  for (let attempt = 1; ; attempt++) {
    const client = new Client({ connectionString });
    // A failed query rejects its own promise, which the caller handles. The
    // socket can also report an error after it has closed (seen with the TLS
    // socket in local dev); with no listener that would crash the request.
    client.on("error", () => {});
    try {
      await client.connect();
      await client.query(write ? "BEGIN READ WRITE" : "BEGIN READ ONLY");
      await client.query("SET LOCAL statement_timeout = '5s'");
      // The one place the company is set: from the verified token, as a
      // parameter, for this transaction only.
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenant.orgId]);
      return client;
    } catch (error) {
      await client.end().catch(() => {});
      if (attempt >= 3) throw error;
    }
  }
}

// Binds forTenant to one request's tenant, for the tool registrations.
export function inventoryFor(connectionString: string, tenant: TenantContext): ForTenant {
  return (fn, options) => forTenant(connectionString, tenant, fn, options);
}
