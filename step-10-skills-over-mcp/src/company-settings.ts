import { z } from "zod";
import type { ForTenant } from "./sales-db";
import { type TenantContext, tenantKey } from "./tenant";

// Per-company settings: Neon (company_settings, under RLS, in the company's
// own tenant database) is the source of truth; Workers KV is a cache under
// org:<orgId>:settings.
//
// KV is eventually consistent: a delete is seen at once where it was made,
// but other locations can keep serving the old value for up to about 60
// seconds. That is fine for display settings. Nothing that guards access or
// money may ever be read from this cache.

export const Settings = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/),
  fiscal_year_start: z.number().int().min(1).max(12),
  sales_threshold: z.number().min(0),
});
export type Settings = z.infer<typeof Settings>;

// What a company gets before an admin has saved anything.
export const DEFAULT_SETTINGS: Settings = { currency: "PKR", fiscal_year_start: 7, sales_threshold: 100_000 };

// Long enough to save most reads, short enough that a missed delete heals.
const CACHE_TTL_SECONDS = 300;

export function settingsKey(tenant: TenantContext): string {
  return tenantKey(tenant, "settings");
}

const SELECT_SETTINGS = `
  SELECT currency, fiscal_year_start::int AS fiscal_year_start, sales_threshold::float8 AS sales_threshold
  FROM company_settings WHERE org_id = $1`;

export async function readSettings(kv: KVNamespace, tenant: TenantContext, sales: ForTenant): Promise<{ settings: Settings; source: "cache" | "database" }> {
  const key = settingsKey(tenant);
  const cached = Settings.safeParse(await kv.get(key, "json"));
  if (cached.success) return { settings: cached.data, source: "cache" };

  const rows = await sales((db) => db.query<Settings>(SELECT_SETTINGS));
  const settings = rows[0] ? Settings.parse(rows[0]) : DEFAULT_SETTINGS;
  await kv.put(key, JSON.stringify(settings), { expirationTtl: CACHE_TTL_SECONDS });
  return { settings, source: "database" };
}

export async function writeSettings(kv: KVNamespace, tenant: TenantContext, sales: ForTenant, changes: Partial<Settings>): Promise<Settings> {
  const row = await sales(
    async (db) =>
      (
        await db.query<Settings>(
          // Fields left out keep their saved value (or the default).
          `INSERT INTO company_settings AS s (org_id, currency, fiscal_year_start, sales_threshold, updated_by)
           VALUES ($1, COALESCE($2::text, $5::text), COALESCE($3::smallint, $6::smallint), COALESCE($4::numeric, $7::numeric), $8)
           ON CONFLICT (org_id) DO UPDATE SET
             currency = COALESCE($2::text, s.currency),
             fiscal_year_start = COALESCE($3::smallint, s.fiscal_year_start),
             sales_threshold = COALESCE($4::numeric, s.sales_threshold),
             updated_at = now(),
             updated_by = $8
           WHERE s.org_id = $1
           RETURNING currency, fiscal_year_start::int AS fiscal_year_start, sales_threshold::float8 AS sales_threshold`,
          [
            changes.currency ?? null,
            changes.fiscal_year_start ?? null,
            changes.sales_threshold ?? null,
            DEFAULT_SETTINGS.currency,
            DEFAULT_SETTINGS.fiscal_year_start,
            DEFAULT_SETTINGS.sales_threshold,
            tenant.userId,
          ],
        )
      )[0],
    { write: true },
  );
  // Clear the cache after the database commit, so the next read here
  // reloads from Neon. Other locations catch up within about a minute.
  await kv.delete(settingsKey(tenant));
  return Settings.parse(row);
}
