import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/widget.css";
import { resultText, useWidget } from "../shared/useWidget";

type Row = Record<string, string | number | null>;
type Summary = { group_by: "month" | "product" | "customer"; totals: { orders: number; revenue: number; average_order_value: number }; rows: Row[] };
const money = new Intl.NumberFormat("en-PK", { style: "currency", currency: "PKR", maximumFractionDigits: 0 });
function label(row: Row, group: Summary["group_by"]): string {
  if (group === "month") return String(row.month ?? "Month");
  if (group === "product") return String(row.name ?? row.sku ?? "Product");
  return String(row.customer ?? "Customer");
}

function SalesChart() {
  const { error, isConnected, result } = useWidget("sales-chart");
  if (error) return <p className="panel error">Could not connect: {error.message}</p>;
  if (!isConnected || !result) return <p className="panel muted">Loading sales…</p>;
  const data = result.structuredContent as Summary | undefined;
  if (result.isError || !data?.totals || !Array.isArray(data.rows)) return <p className="panel error">{resultText(result)}</p>;
  const rows = data.rows;
  const max = Math.max(1, ...rows.map((row) => Number(row.revenue ?? 0)));
  return <div className="panel">
    <div className="tiles">
      <div className="tile"><span className="muted">Orders</span><strong>{data.totals.orders}</strong></div>
      <div className="tile"><span className="muted">Revenue</span><strong>{money.format(data.totals.revenue)}</strong></div>
      <div className="tile"><span className="muted">Average order</span><strong>{money.format(data.totals.average_order_value)}</strong></div>
    </div>
    <h3>Revenue by {data.group_by}</h3>
    {rows.length === 0 ? <p className="muted">No sales for this period.</p> :
      <div className="bars">{rows.map((row, index) => {
        const amount = Number(row.revenue ?? 0);
        return <div key={String(row.month ?? row.sku ?? row.customer ?? index)}>
          <div className="bar-label"><span>{label(row, data.group_by)}</span><span>{money.format(amount)}</span></div>
          <div className="bar-track"><div className="bar" style={{ width: (amount / max * 100) + "%" }} /></div>
        </div>;
      })}</div>}
  </div>;
}
createRoot(document.getElementById("root")!).render(<StrictMode><SalesChart /></StrictMode>);
