import { Client } from "pg";
import type { TenantRecord, Tier } from "./tenant";

// The tenants registry (migration 0007) in the SHARED database, reached as
// the stockroom_app connector, under row-level security. Each call sets the
// company for one transaction, so the connector can only see, or create,
// its own company's row.

async function inCompany<T>(connectionString: string, orgId: string, write: boolean, fn: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString });
  // See sales-db.ts: a late socket error must not crash the request.
  client.on("error", () => {});
  await client.connect();
  try {
    await client.query(write ? "BEGIN READ WRITE" : "BEGIN READ ONLY");
    await client.query("SET LOCAL statement_timeout = '5s'");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await client.end().catch(() => {});
  }
}

export async function readTenantRecord(sharedConnectionString: string, orgId: string): Promise<TenantRecord | null> {
  return inCompany(sharedConnectionString, orgId, false, async (client) => {
    const { rows } = await client.query<{ tier: Tier; db_binding: string | null }>(
      "SELECT tier, db_binding FROM tenants WHERE org_id = $1",
      [orgId],
    );
    return rows.length === 0 ? null : { tier: rows[0].tier, dbBinding: rows[0].db_binding };
  });
}

// Puts a brand-new company on the shared tier. The insert policy allows
// nothing else, and ON CONFLICT leaves an existing row (even an enterprise
// one) exactly as it was.
export async function provisionSharedTenant(sharedConnectionString: string, orgId: string): Promise<void> {
  await inCompany(sharedConnectionString, orgId, true, async (client) => {
    await client.query("INSERT INTO tenants (org_id, tier) VALUES ($1, 'shared') ON CONFLICT (org_id) DO NOTHING", [orgId]);
  });
}
