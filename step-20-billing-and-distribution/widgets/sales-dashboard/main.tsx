import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/widget.css";
import { BarList, DataTable, KpiRow, money, Panel, Status } from "../shared/ui";
import { resultText, useWidget } from "../shared/useWidget";

type Kpis = { revenue: number; orders: number; customers: number; average_order_value: number };
type Product = { sku: string; name: string; units: number; revenue: number };
type Customer = { customer: string; city: string | null; orders: number; revenue: number };
type Review = {
  period: { label: string; start: string; end: string };
  previous_period: { label: string };
  currency: string;
  kpis: Kpis;
  change_pct: Record<keyof Kpis, number | null>;
  by_month: { month: string; orders: number; revenue: number }[];
  top_products: Product[];
  top_customers: Customer[];
};

function SalesDashboard() {
  const { error, isConnected, result } = useWidget("sales-dashboard");
  if (error) return <Status error={`Could not connect: ${error.message}`} />;
  if (!isConnected || !result) return <Status loading="Building the review…" />;
  const data = result.structuredContent as Review | undefined;
  if (result.isError || !data?.kpis) return <Status error={resultText(result)} />;
  const fmt = money(data.currency);
  return (
    <Panel title={`${data.period.label} review`} subtitle={`${data.period.start} to ${data.period.end}, compared with ${data.previous_period.label}`}>
      <KpiRow
        items={[
          { label: "Revenue", value: fmt(data.kpis.revenue), changePct: data.change_pct.revenue },
          { label: "Orders", value: String(data.kpis.orders), changePct: data.change_pct.orders },
          { label: "Customers", value: String(data.kpis.customers), changePct: data.change_pct.customers },
          { label: "Average order", value: fmt(data.kpis.average_order_value), changePct: data.change_pct.average_order_value },
        ]}
      />
      <h4>Revenue by month</h4>
      <BarList rows={data.by_month.map((m) => ({ label: m.month, value: m.revenue }))} format={fmt} empty="No sales in this period." />
      <div className="grid-2">
        <div>
          <h4>Top products</h4>
          <DataTable<Product>
            rows={data.top_products}
            rowKey={(p) => p.sku}
            columns={[
              { key: "name", label: "Product", render: (p) => p.name },
              { key: "units", label: "Units", numeric: true, render: (p) => p.units },
              { key: "revenue", label: "Revenue", numeric: true, render: (p) => fmt(p.revenue) },
            ]}
          />
        </div>
        <div>
          <h4>Top customers</h4>
          <DataTable<Customer>
            rows={data.top_customers}
            rowKey={(c, i) => `${c.customer}-${i}`}
            columns={[
              { key: "customer", label: "Customer", render: (c) => c.customer },
              { key: "orders", label: "Orders", numeric: true, render: (c) => c.orders },
              { key: "revenue", label: "Revenue", numeric: true, render: (c) => fmt(c.revenue) },
            ]}
          />
        </div>
      </div>
    </Panel>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><SalesDashboard /></StrictMode>);
