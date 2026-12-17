import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/widget.css";
import { DataTable, money, Panel, Status } from "../shared/ui";
import { resultText, useWidget } from "../shared/useWidget";

// One purchase order, for get_purchase_order, submit_po_draft,
// decide_purchase_order and record_po_receipt. Read only: approving and
// receiving go through their own tools, where the server checks the role
// and asks for confirmation.

type Line = { sku: string; name: string; unit: string; quantity: number; unit_cost: number; line_total: number };
type Order = {
  currency: string;
  po_number: string;
  supplier: string;
  supplier_email: string | null;
  status: "awaiting_approval" | "approved" | "rejected" | "received" | "cancelled";
  note: string | null;
  decision_note: string | null;
  created_at: string;
  decided_at: string | null;
  received_at: string | null;
  total: number;
  lines: Line[];
};

const STATUS: Record<Order["status"], string> = {
  awaiting_approval: "Waiting for a manager's approval",
  approved: "Approved, waiting for delivery",
  rejected: "Rejected",
  received: "Received",
  cancelled: "Cancelled",
};
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "");

function PoCard() {
  const { error, isConnected, result } = useWidget("po-card");
  if (error) return <Status error={`Could not connect: ${error.message}`} />;
  if (!isConnected || !result) return <Status loading="Loading the order…" />;
  const o = result.structuredContent as Order | undefined;
  if (result.isError || !o?.po_number) return <Status error={resultText(result)} />;
  const fmt = money(o.currency);
  return (
    <Panel title={`${o.po_number} · ${o.supplier}`} subtitle={`${STATUS[o.status]}. Created ${day(o.created_at)}${o.decided_at ? `, decided ${day(o.decided_at)}` : ""}${o.received_at ? `, received ${day(o.received_at)}` : ""}.`}>
      <p className={`badge badge-${o.status}`}>{STATUS[o.status]}</p>
      <DataTable
        rows={o.lines}
        rowKey={(l) => l.sku}
        caption={`Total ${fmt(o.total)}`}
        columns={[
          { key: "sku", label: "SKU", render: (l) => l.sku },
          { key: "name", label: "Product", render: (l) => l.name },
          { key: "qty", label: "Quantity", numeric: true, render: (l) => `${l.quantity} ${l.unit}` },
          { key: "cost", label: "Unit cost", numeric: true, render: (l) => fmt(l.unit_cost) },
          { key: "total", label: "Line total", numeric: true, render: (l) => fmt(l.line_total) },
        ]}
      />
      {o.note && <p className="muted">Note: {o.note}</p>}
      {o.decision_note && <p className="muted">Decision note: {o.decision_note}</p>}
    </Panel>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><PoCard /></StrictMode>);
