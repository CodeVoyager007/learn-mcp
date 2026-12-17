import { Client } from "pg";
import type { TenantRecord, Tier } from "./tenant";

// The tenants registry (migration 0007) in the SHARED database, reached as
// the stockroom_app connector, under row-level security. Each call sets the
// company for one transaction, so the connector can only see, or create,
// its own company's row.
//
// Step 20: billing lives in the shared database too, so the same helper
// serves src/billing-store.ts (exported as inSharedCompany).

export interface SharedQuery {
  query<R extends Record<string, unknown> = Record<string, unknown>>(text: string, params?: unknown[]): Promise<R[]>;
}

export async function inSharedCompany<T>(connectionString: string, orgId: string, write: boolean, fn: (db: SharedQuery) => Promise<T>): Promise<T> {
  return inCompany(connectionString, orgId, write, (client) =>
    fn({ query: async (text, params = []) => (await client.query(text, params)).rows as never }),
  );
}

// Step 20: the Stripe webhook's one narrow lookup. It runs with NO company
// set, read only, and with app.billing_lookup set to the session or
// subscription id from a signed Stripe event. The webhook_lookup policy
// (migration 0018) then shows that one checkout_sessions row and no other.
// Returns only the company id.
export async function lookupBillingCompany(connectionString: string, stripeId: string): Promise<string | null> {
  if (!/^(cs_(test|live)|sub)_[A-Za-z0-9]+$/.test(stripeId)) return null;
  const client = new Client({ connectionString });
  client.on("error", () => {});
  await client.connect();
  try {
    await client.query("BEGIN READ ONLY");
    await client.query("SET LOCAL statement_timeout = '5s'");
    await client.query("SELECT set_config('app.billing_lookup', $1, true)", [stripeId]);
    const { rows } = await client.query<{ org_id: string }>(
      "SELECT org_id FROM checkout_sessions WHERE session_id = $1 OR stripe_subscription_id = $1 LIMIT 2",
      [stripeId],
    );
    await client.query("COMMIT");
    return rows.length === 1 ? rows[0].org_id : null;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await client.end().catch(() => {});
  }
}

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
