import { z } from "zod";
import type { ForTenant } from "./inventory-db";
import type { TenantContext } from "./tenant";

// Stockroom Inventory's per-company settings, in Neon (company_settings,
// under row-level security). No cache: they are read once per tool call that
// needs them, which is cheap, so a cache would be an extra with no need.
//
// - currency: how money is shown (ISO 4217).
// - low_stock_buffer: extra units added to every product's reorder point
//   before it counts as low, for a company that wants an early warning.

export const Settings = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/),
  low_stock_buffer: z.number().int().min(0).max(1000),
});
export type Settings = z.infer<typeof Settings>;

export const DEFAULT_SETTINGS: Settings = { currency: "PKR", low_stock_buffer: 0 };

const SELECT_SETTINGS = `SELECT currency, low_stock_buffer FROM company_settings WHERE org_id = $1`;

export async function readSettings(db: ForTenant): Promise<Settings> {
  const rows = await db((q) => q.query<Settings>(SELECT_SETTINGS));
  return rows[0] ? Settings.parse(rows[0]) : DEFAULT_SETTINGS;
}

export async function writeSettings(db: ForTenant, tenant: TenantContext, changes: Partial<Settings>): Promise<Settings> {
  const [row] = await db(
    (q) =>
      q.query<Settings>(
        // Fields left out keep their saved value (or the default).
        `INSERT INTO company_settings AS s (org_id, currency, low_stock_buffer, updated_by)
         VALUES ($1, COALESCE($2::text, $4::text), COALESCE($3::int, $5::int), $6)
         ON CONFLICT (org_id) DO UPDATE SET
           currency = COALESCE($2::text, s.currency),
           low_stock_buffer = COALESCE($3::int, s.low_stock_buffer),
           updated_at = now(), updated_by = $6
         WHERE s.org_id = $1
         RETURNING currency, low_stock_buffer`,
        [changes.currency ?? null, changes.low_stock_buffer ?? null, DEFAULT_SETTINGS.currency, DEFAULT_SETTINGS.low_stock_buffer, tenant.userId],
      ),
    { write: true },
  );
  return Settings.parse(row);
}
