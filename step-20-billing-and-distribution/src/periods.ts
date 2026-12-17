// Step 19: turns the way people name a period ("last quarter", "this year")
// into exact dates, plus the period before it to compare with. Calendar
// months, quarters and years; dates are YYYY-MM-DD, both ends included.

export const PERIOD_NAMES = ["this_month", "last_month", "this_quarter", "last_quarter", "this_year", "last_year", "last_30_days", "custom"] as const;
export type PeriodName = (typeof PERIOD_NAMES)[number];

export interface Period {
  name: PeriodName;
  label: string;
  start: string;
  end: string;
}

export interface ResolvedPeriod {
  current: Period;
  previous: Period;
}

const day = (d: Date) => d.toISOString().slice(0, 10);
const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d));
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function monthPeriod(name: PeriodName, y: number, m: number): Period {
  const start = utc(y, m, 1);
  return { name, label: `${MONTHS[start.getUTCMonth()]} ${start.getUTCFullYear()}`, start: day(start), end: day(utc(y, m + 1, 0)) };
}

function quarterPeriod(name: PeriodName, y: number, q: number): Period {
  const start = utc(y, q * 3, 1);
  const quarter = Math.floor(start.getUTCMonth() / 3) + 1;
  return { name, label: `Q${quarter} ${start.getUTCFullYear()}`, start: day(start), end: day(utc(start.getUTCFullYear(), start.getUTCMonth() + 3, 0)) };
}

function yearPeriod(name: PeriodName, y: number): Period {
  return { name, label: String(y), start: `${y}-01-01`, end: `${y}-12-31` };
}

function daysBack(name: PeriodName, end: Date, days: number, label: string): Period {
  return { name, label, start: day(new Date(end.getTime() - (days - 1) * 86_400_000)), end: day(end) };
}

// `today` is a YYYY-MM-DD date (the caller's "now", so tests can fix it).
export function resolvePeriod(name: PeriodName, today: string, custom?: { start_date: string; end_date: string }): ResolvedPeriod {
  const now = new Date(`${today}T00:00:00Z`);
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const q = Math.floor(m / 3);
  switch (name) {
    case "this_month":
      return { current: monthPeriod(name, y, m), previous: monthPeriod(name, y, m - 1) };
    case "last_month":
      return { current: monthPeriod(name, y, m - 1), previous: monthPeriod(name, y, m - 2) };
    case "this_quarter":
      return { current: quarterPeriod(name, y, q), previous: quarterPeriod(name, y, q - 1) };
    case "last_quarter":
      return { current: quarterPeriod(name, y, q - 1), previous: quarterPeriod(name, y, q - 2) };
    case "this_year":
      return { current: yearPeriod(name, y), previous: yearPeriod(name, y - 1) };
    case "last_year":
      return { current: yearPeriod(name, y - 1), previous: yearPeriod(name, y - 2) };
    case "last_30_days": {
      const current = daysBack(name, now, 30, "Last 30 days");
      const before = new Date(now.getTime() - 30 * 86_400_000);
      return { current, previous: daysBack(name, before, 30, "The 30 days before") };
    }
    case "custom": {
      if (!custom) throw new RangeError("A custom period needs start_date and end_date");
      const start = new Date(`${custom.start_date}T00:00:00Z`);
      const end = new Date(`${custom.end_date}T00:00:00Z`);
      const days = Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1;
      const current: Period = { name, label: `${custom.start_date} to ${custom.end_date}`, start: custom.start_date, end: custom.end_date };
      const prevEnd = new Date(start.getTime() - 86_400_000);
      return { current, previous: daysBack(name, prevEnd, days, `The ${days} days before`) };
    }
  }
}

// Percentage change from `before` to `now`, rounded to one decimal; null
// when there is nothing to compare with.
export function percentChange(now: number, before: number): number | null {
  if (before === 0) return null;
  return Math.round(((now - before) / before) * 1000) / 10;
}
