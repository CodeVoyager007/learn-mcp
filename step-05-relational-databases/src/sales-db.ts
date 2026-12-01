import { neon } from "@neondatabase/serverless";
import type { TenantContext } from "./tenant";

// The only way tools reach Neon. Built once per request from the verified
// tenant, so the company is fixed before any tool runs and never comes from
// tool input.
//
// Three rules hold for every query, enforced here rather than trusted to
// each tool:
// 1. The company is always parameter $1, bound from the tenant. A query that
//    doesn't filter on `org_id = $1` is refused before it reaches Neon.
// 2. Every query runs in a READ ONLY transaction, so even a mistake in our
//    own SQL can't change data. (Step 6 adds writes and row-level security.)
// 3. Every query has a short statement timeout, so one slow question can't
//    hold the request open.
//
// The connection uses Neon's HTTP driver: one HTTPS request per transaction,
// no connection to keep open, which suits a stateless Worker. Hyperdrive
// replaces it in step 6.

// Column values as the driver returns them: strings, numbers, booleans, arrays or null.
export type Row = Record<string, unknown>;

export interface SalesDb {
  // A business query for the caller's company. `params` become $2, $3, ...
  query<T extends Row = Row>(text: string, params?: unknown[]): Promise<T[]>;
  // A query on the database catalog (table and column definitions), which
  // holds no company data. Refused if it touches a business table.
  catalog<T extends Row = Row>(text: string, params?: unknown[]): Promise<T[]>;
}

const TENANT_FILTER = /\borg_id = \$1\b/;
const STATEMENT_TIMEOUT = "SET LOCAL statement_timeout = '5s'";

export class TenantQueryError extends Error {}

export function salesDbFor(databaseUrl: string, tenant: TenantContext): SalesDb {
  const sql = neon(databaseUrl);

  async function readOnly(text: string, params: unknown[]): Promise<Row[]> {
    const [, rows] = await sql.transaction([sql.query(STATEMENT_TIMEOUT), sql.query(text, params)], { readOnly: true });
    return rows as Row[];
  }

  return {
    async query<T extends Row = Row>(text: string, params: unknown[] = []) {
      if (!TENANT_FILTER.test(text)) throw new TenantQueryError("Every sales query must filter on org_id = $1");
      return (await readOnly(text, [tenant.orgId, ...params])) as T[];
    },
    async catalog<T extends Row = Row>(text: string, params: unknown[] = []) {
      if (!/\b(information_schema|pg_catalog)\b/.test(text) || /\borg_id\b/.test(text)) {
        throw new TenantQueryError("Catalog queries may only read the database catalog");
      }
      return (await readOnly(text, params)) as T[];
    },
  };
}
