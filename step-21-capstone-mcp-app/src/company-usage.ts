import { DurableObject } from "cloudflare:workers";
import { tenantObjectName } from "./tenant";

// Step 20: CompanyUsage, one Durable Object per company, named org:<orgId>.
//
// It counts the units the company used this calendar month (UTC). Every
// request for one name reaches the same object, and the object handles one
// call at a time; `consume` reads and writes with no `await` in between, so
// twenty simultaneous tool calls are counted one after another and can't
// pass the limit together. One company's usage never touches another's,
// because each company has its own object.
//
// The limit is passed in by the caller from the company's plan, read from
// Neon on that same call, so a plan change applies to the next call.

export type UsageVerdict =
  | { allowed: true; used: number; limit: number; remaining: number; period: string }
  | { allowed: false; used: number; limit: number; remaining: number; period: string };

export interface UsageView {
  period: string;
  used: number;
}

export class CompanyUsage extends DurableObject<Env> {
  private readonly sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS usage (
        period TEXT PRIMARY KEY,
        used   INTEGER NOT NULL CHECK (used >= 0)
      );
    `);
  }

  // Adds `units` to this month's count if that stays within `limit`;
  // otherwise records nothing and refuses.
  consume(period: string, units: number, limit: number): UsageVerdict {
    if (!/^\d{4}-\d{2}$/.test(period) || !Number.isInteger(units) || units < 1 || !Number.isInteger(limit) || limit < 1) {
      throw new Error("bad usage request");
    }
    const used = this.usedIn(period);
    if (used + units > limit) return { allowed: false, used, limit, remaining: Math.max(0, limit - used), period };
    this.sql.exec("INSERT INTO usage (period, used) VALUES (?, ?) ON CONFLICT (period) DO UPDATE SET used = used + excluded.used", period, units);
    // Months older than the last two are never read again.
    this.sql.exec("DELETE FROM usage WHERE period < ?", previousPeriod(period));
    return { allowed: true, used: used + units, limit, remaining: limit - used - units, period };
  }

  // Gives units back after a call that did nothing: it stopped to ask the
  // user (input_required) or returned an error. Never below zero.
  refund(period: string, units: number): UsageView {
    if (!/^\d{4}-\d{2}$/.test(period) || !Number.isInteger(units) || units < 1) throw new Error("bad refund request");
    this.sql.exec("UPDATE usage SET used = max(0, used - ?) WHERE period = ?", units, period);
    return this.view(period);
  }

  view(period: string): UsageView {
    return { period, used: this.usedIn(period) };
  }

  private usedIn(period: string): number {
    return this.sql.exec<{ used: number }>("SELECT used FROM usage WHERE period = ?", period).toArray()[0]?.used ?? 0;
  }
}

function previousPeriod(period: string): string {
  const [y, m] = period.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

// The company's object, named from the verified company id only.
export function companyUsageFor(namespace: DurableObjectNamespace<CompanyUsage>, orgId: string): DurableObjectStub<CompanyUsage> {
  return namespace.get(namespace.idFromName(tenantObjectName({ orgId, userId: "" }, { scope: "company" })));
}
