import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/widget.css";
import { KpiRow, money, Panel, Status } from "../shared/ui";
import { resultText, useWidget } from "../shared/useWidget";

type Kpis = { revenue: number; orders: number; customers: number; average_order_value: number };
type Data = { period: { label: string; start: string; end: string }; previous_period: { label: string }; currency: string; kpis: Kpis; change_pct: Record<keyof Kpis, number | null> };

function KpiCards() {
  const { error, isConnected, result } = useWidget("kpi-cards");
  if (error) return <Status error={`Could not connect: ${error.message}`} />;
  if (!isConnected || !result) return <Status loading="Loading the numbers…" />;
  const data = result.structuredContent as Data | undefined;
  if (result.isError || !data?.kpis) return <Status error={resultText(result)} />;
  const fmt = money(data.currency);
  return (
    <Panel title={data.period.label} subtitle={`${data.period.start} to ${data.period.end}, compared with ${data.previous_period.label}`}>
      <KpiRow
        items={[
          { label: "Revenue", value: fmt(data.kpis.revenue), changePct: data.change_pct.revenue },
          { label: "Orders", value: String(data.kpis.orders), changePct: data.change_pct.orders },
          { label: "Customers", value: String(data.kpis.customers), changePct: data.change_pct.customers },
          { label: "Average order", value: fmt(data.kpis.average_order_value), changePct: data.change_pct.average_order_value },
        ]}
      />
    </Panel>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><KpiCards /></StrictMode>);
