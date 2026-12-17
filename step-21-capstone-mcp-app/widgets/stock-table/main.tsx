import { StrictMode, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/widget.css";
import { DataTable, money, Panel, Status } from "../shared/ui";
import { resultText, useWidget } from "../shared/useWidget";

// Stock levels for list_stock: low items flagged and listed first, with a
// filter box and a toggle for low items only. Read only.

type Row = { sku: string; name: string; unit: string; supplier: string | null; on_hand: number; on_order: number; reorder_point: number; reorder_qty: number; unit_cost: number; low: boolean };
type Data = { currency: string; products: Row[]; low_count: number };

function StockTable() {
  const { error, isConnected, result } = useWidget("stock-table");
  const [filter, setFilter] = useState("");
  const [lowOnly, setLowOnly] = useState(false);
  const data = result?.structuredContent as Data | undefined;
  const rows = useMemo(() => {
    const term = filter.trim().toLowerCase();
    return (data?.products ?? []).filter((r) => (!lowOnly || r.low) && (!term || r.sku.toLowerCase().includes(term) || r.name.toLowerCase().includes(term)));
  }, [data, filter, lowOnly]);
  if (error) return <Status error={`Could not connect: ${error.message}`} />;
  if (!isConnected || !result) return <Status loading="Loading stock…" />;
  if (result.isError || !data?.products) return <Status error={resultText(result)} />;
  const fmt = money(data.currency);
  return (
    <Panel title="Stock" subtitle={`${data.products.length} product(s), ${data.low_count} at or below the reorder point`}>
      <div className="row">
        <input aria-label="Filter by SKU or name" placeholder="Filter by SKU or name" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <label className="row"><input type="checkbox" checked={lowOnly} onChange={(e) => setLowOnly(e.target.checked)} /> Low only</label>
      </div>
      <DataTable
        rows={rows}
        rowKey={(r) => r.sku}
        columns={[
          { key: "sku", label: "SKU", render: (r) => <span className={r.low ? "flag-low" : undefined}>{r.low ? "● " : ""}{r.sku}</span> },
          { key: "name", label: "Product", render: (r) => r.name },
          { key: "on_hand", label: "On hand", numeric: true, render: (r) => `${r.on_hand} ${r.unit}` },
          { key: "on_order", label: "On order", numeric: true, render: (r) => (r.on_order ? r.on_order : "") },
          { key: "reorder_point", label: "Reorder at", numeric: true, render: (r) => r.reorder_point },
          { key: "value", label: "Value", numeric: true, render: (r) => fmt(Math.max(0, r.on_hand) * r.unit_cost) },
          { key: "supplier", label: "Supplier", render: (r) => r.supplier ?? "none" },
        ]}
      />
    </Panel>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><StockTable /></StrictMode>);
