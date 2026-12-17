import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/widget.css";
import { BarList, KpiRow, money, Panel, Status } from "../shared/ui";
import { resultText, useWidget } from "../shared/useWidget";

// The inventory dashboard for inventory_overview.

type Data = {
  currency: string;
  products: number;
  stock_value: number;
  low_stock: number;
  out_of_stock: number;
  awaiting_approval: number;
  approved_not_received: number;
  open_order_value: number;
  received_this_month: number;
  lowest: Array<{ sku: string; name: string; on_hand: number; reorder_point: number }>;
};

function InventoryKpis() {
  const { error, isConnected, result } = useWidget("inventory-kpis");
  if (error) return <Status error={`Could not connect: ${error.message}`} />;
  if (!isConnected || !result) return <Status loading="Loading the dashboard…" />;
  const d = result.structuredContent as Data | undefined;
  if (result.isError || !d || typeof d.stock_value !== "number") return <Status error={resultText(result)} />;
  const fmt = money(d.currency);
  return (
    <Panel title="Stockroom today" subtitle={`${d.products} products`}>
      <KpiRow
        items={[
          { label: "Stock value", value: fmt(d.stock_value) },
          { label: "Low stock", value: `${d.low_stock} (${d.out_of_stock} out)` },
          { label: "Awaiting approval", value: String(d.awaiting_approval) },
          { label: "Awaiting delivery", value: String(d.approved_not_received) },
        ]}
      />
      <KpiRow items={[{ label: "On open orders", value: fmt(d.open_order_value) }, { label: "Received this month", value: fmt(d.received_this_month) }]} />
      <h4>Lowest items (on hand)</h4>
      <BarList rows={d.lowest.map((l) => ({ label: `${l.sku} ${l.name} (reorder at ${l.reorder_point})`, value: Math.max(0, l.on_hand) }))} format={(n) => String(n)} empty="Nothing is low. Every product is above its reorder point." />
    </Panel>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><InventoryKpis /></StrictMode>);
