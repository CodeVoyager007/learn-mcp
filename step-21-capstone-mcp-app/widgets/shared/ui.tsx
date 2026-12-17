// The widget library. Every Stockroom Inventory widget is built from these
// parts, so they look alike and take the same kinds of props:
//
//   <Panel title>          the frame and heading
//   <Status />             loading and error states, with the server's words
//   <KpiRow items>         headline numbers, each with an optional change
//   <BarList rows>         a horizontal bar chart (label, value)
//   <DataTable columns rows> a table with right-aligned number columns
//   money(currency)        a formatter for amounts in the company's currency
//
// Text from the data (product, supplier and note text) is only ever rendered as
// React text, which escapes it. Nothing here sets HTML from data.
import type { ReactNode } from "react";

export function money(currency = "PKR"): (amount: number) => string {
  let format: Intl.NumberFormat;
  try {
    format = new Intl.NumberFormat("en", { style: "currency", currency, maximumFractionDigits: 0 });
  } catch {
    format = new Intl.NumberFormat("en", { maximumFractionDigits: 0 });
  }
  return (amount) => format.format(amount);
}

export function Panel({ title, subtitle, children }: { title?: string; subtitle?: string; children: ReactNode }) {
  return (
    <section className="panel">
      {title && <h3 className="panel-title">{title}</h3>}
      {subtitle && <p className="muted panel-subtitle">{subtitle}</p>}
      {children}
    </section>
  );
}

export function Status({ loading, error }: { loading?: string; error?: string }) {
  if (error) return <p className="panel error" role="alert">{error}</p>;
  return <p className="panel muted">{loading ?? "Loading…"}</p>;
}

export type Kpi = { label: string; value: string; changePct?: number | null };

function Change({ pct }: { pct: number | null | undefined }) {
  if (pct === undefined) return null;
  if (pct === null) return <span className="change muted">no earlier figure</span>;
  const tone = pct > 0 ? "up" : pct < 0 ? "down" : "flat";
  const arrow = pct > 0 ? "▲" : pct < 0 ? "▼" : "▶";
  return <span className={`change ${tone}`}>{arrow} {Math.abs(pct)}%</span>;
}

export function KpiRow({ items }: { items: Kpi[] }) {
  return (
    <div className="tiles" style={{ gridTemplateColumns: `repeat(${Math.min(items.length, 4)}, minmax(0, 1fr))` }}>
      {items.map((kpi) => (
        <div className="tile" key={kpi.label}>
          <span className="muted">{kpi.label}</span>
          <strong>{kpi.value}</strong>
          <Change pct={kpi.changePct} />
        </div>
      ))}
    </div>
  );
}

export function BarList({ rows, format, empty }: { rows: { label: string; value: number }[]; format: (n: number) => string; empty?: string }) {
  if (rows.length === 0) return <p className="muted">{empty ?? "Nothing to show for this period."}</p>;
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <div className="bars">
      {rows.map((row, index) => (
        <div key={`${row.label}-${index}`}>
          <div className="bar-label"><span>{row.label}</span><span>{format(row.value)}</span></div>
          <div className="bar-track"><div className="bar" style={{ width: `${(row.value / max) * 100}%` }} /></div>
        </div>
      ))}
    </div>
  );
}

export type Column<T> = { key: string; label: string; numeric?: boolean; render: (row: T) => ReactNode };

export function DataTable<T>({ columns, rows, rowKey, caption }: { columns: Column<T>[]; rows: T[]; rowKey: (row: T, index: number) => string; caption?: string }) {
  return (
    <div className="table-wrap">
      <table>
        {caption && <caption className="muted">{caption}</caption>}
        <thead><tr>{columns.map((c) => <th key={c.key} className={c.numeric ? "right" : undefined}>{c.label}</th>)}</tr></thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={rowKey(row, index)}>{columns.map((c) => <td key={c.key} className={c.numeric ? "right" : undefined}>{c.render(row)}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
