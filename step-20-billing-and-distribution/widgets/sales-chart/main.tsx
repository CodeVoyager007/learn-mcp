import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/widget.css";
import { BarList, KpiRow, money, Panel, Status } from "../shared/ui";
import { resultText, useWidget } from "../shared/useWidget";

type Row = Record<string, string | number | null>;
type Summary = { group_by: "month" | "product" | "customer"; totals: { orders: number; revenue: number; average_order_value: number }; rows: Row[] };

function label(row: Row, group: Summary["group_by"]): string {
  if (group === "month") return String(row.month ?? "Month");
  if (group === "product") return String(row.name ?? row.sku ?? "Product");
  return String(row.customer ?? "Customer");
}

function SalesChart() {
  const { error, isConnected, result } = useWidget("sales-chart");
  if (error) return <Status error={`Could not connect: ${error.message}`} />;
  if (!isConnected || !result) return <Status loading="Loading sales…" />;
  const data = result.structuredContent as Summary | undefined;
  if (result.isError || !data?.totals || !Array.isArray(data.rows)) return <Status error={resultText(result)} />;
  // Step 19: built from the shared library (KPI row plus bar chart).
  const fmt = money("PKR");
  return (
    <Panel title={`Revenue by ${data.group_by}`}>
      <KpiRow
        items={[
          { label: "Orders", value: String(data.totals.orders) },
          { label: "Revenue", value: fmt(data.totals.revenue) },
          { label: "Average order", value: fmt(data.totals.average_order_value) },
        ]}
      />
      <BarList rows={data.rows.map((row) => ({ label: label(row, data.group_by), value: Number(row.revenue ?? 0) }))} format={fmt} empty="No sales for this period." />
    </Panel>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><SalesChart /></StrictMode>);
