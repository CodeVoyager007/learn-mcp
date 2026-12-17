import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/widget.css";
import { money, Panel, Status } from "../shared/ui";
import { resultText, type ToolResult, useWidget } from "../shared/useWidget";

// The reorder form for suggest_reorders. One supplier at a time (one
// purchase order goes to one supplier): the person adjusts quantities, puts
// them in their purchase-order draft, then submits it. Both buttons call the
// same tools the model would (add_to_po_draft, submit_po_draft), so the
// server checks everything exactly as it does for the model; the order then
// waits for a manager's approval.

type Line = { sku: string; name: string; unit: string; on_hand: number; on_order: number; reorder_point: number; suggested: number; unit_cost: number };
type Group = { supplier: string | null; lines: Line[] };
type Data = { currency: string; suppliers: Group[] };

function ReorderForm() {
  const { app, error, isConnected, result } = useWidget("reorder-form");
  const data = result?.structuredContent as Data | undefined;
  const [picked, setPicked] = useState(0);
  const [qty, setQty] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [drafted, setDrafted] = useState(false);

  useEffect(() => {
    if (!data?.suppliers) return;
    setQty(Object.fromEntries(data.suppliers.flatMap((g) => g.lines.map((l) => [l.sku, l.suggested]))));
  }, [data]);

  if (error) return <Status error={`Could not connect: ${error.message}`} />;
  if (!isConnected || !result) return <Status loading="Working out what to reorder…" />;
  if (result.isError || !data?.suppliers) return <Status error={resultText(result)} />;
  if (data.suppliers.length === 0) return <Panel title="Reorder"><p>Nothing needs reordering right now.</p></Panel>;

  const fmt = money(data.currency);
  const group = data.suppliers[Math.min(picked, data.suppliers.length - 1)];
  const orderable = group.supplier !== null;
  const total = group.lines.reduce((sum, l) => sum + (qty[l.sku] ?? 0) * l.unit_cost, 0);

  async function call(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    const reply = (await app!.callServerTool({ name, arguments: args })) as ToolResult;
    if (reply.isError) throw new Error(resultText(reply));
    return reply;
  }

  async function addToDraft() {
    if (!app) return;
    setBusy(true);
    setMessage("");
    try {
      const items = group.lines.map((l) => ({ sku: l.sku, quantity: Math.max(0, Math.round(qty[l.sku] ?? 0)) }));
      const reply = await call("add_to_po_draft", { items, replace: true });
      setDrafted(true);
      setMessage(resultText(reply));
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function submit() {
    if (!app) return;
    setBusy(true);
    setMessage("");
    try {
      const reply = await call("submit_po_draft", {});
      setDrafted(false);
      setMessage(resultText(reply));
      const order = reply.structuredContent as { po_number?: string } | undefined;
      if (order?.po_number) await app.updateModelContext({ content: [{ type: "text", text: `The reorder form submitted ${order.po_number} for ${group.supplier}; it awaits a manager's approval.` }] }).catch(() => undefined);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel title="Reorder" subtitle="Suggested quantities cover the reorder quantity plus any shortfall. Change them before adding.">
      {data.suppliers.length > 1 && (
        <label className="row">
          Supplier
          <select value={picked} onChange={(e) => { setPicked(Number(e.target.value)); setDrafted(false); setMessage(""); }}>
            {data.suppliers.map((g, i) => <option key={g.supplier ?? "none"} value={i}>{g.supplier ?? "No supplier set"} ({g.lines.length})</option>)}
          </select>
        </label>
      )}
      <div className="table-wrap">
        <table>
          <thead><tr><th>SKU</th><th>Product</th><th className="right">On hand</th><th className="right">On order</th><th className="right">Order</th></tr></thead>
          <tbody>
            {group.lines.map((l) => (
              <tr key={l.sku}>
                <td>{l.sku}</td>
                <td>{l.name}</td>
                <td className="right">{l.on_hand} {l.unit}</td>
                <td className="right">{l.on_order || ""}</td>
                <td className="right">
                  <input type="number" min={0} max={10000} aria-label={`Quantity of ${l.sku}`} value={qty[l.sku] ?? 0} onChange={(e) => setQty({ ...qty, [l.sku]: Number(e.target.value) })} style={{ width: 80 }} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted">Estimated total {fmt(total)}{orderable ? "" : ". These products have no supplier set, so a manager has to add one before they can be ordered."}</p>
      <div className="row">
        <button type="button" className="touch" disabled={busy || !orderable} onClick={addToDraft}>Add to draft</button>
        <button type="button" className="touch" disabled={busy || !drafted} onClick={submit}>Submit purchase order</button>
      </div>
      {message && <p role="status">{message}</p>}
    </Panel>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><ReorderForm /></StrictMode>);
