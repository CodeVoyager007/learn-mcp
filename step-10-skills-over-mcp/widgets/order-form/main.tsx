import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/widget.css";
import { resultText, useWidget, type ToolResult } from "../shared/useWidget";

type Customer = { customer_id: number; name: string; city: string };
type Product = { sku: string; name: string; list_price: number };
type Options = { customers: Customer[]; products: Product[]; truncated: boolean; draft: { customer_id?: number; items?: { sku: string; quantity: number }[] } };
type Line = { sku: string; quantity: number };
const money = new Intl.NumberFormat("en-PK", { style: "currency", currency: "PKR", maximumFractionDigits: 0 });

function OrderForm() {
  const { app, error, isConnected, result } = useWidget("order-form");
  const options = result?.structuredContent as Options | undefined;
  const [customerId, setCustomerId] = useState("");
  const [lines, setLines] = useState<Line[]>([{ sku: "", quantity: 1 }]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => {
    setCustomerId(options?.draft?.customer_id ? String(options.draft.customer_id) : "");
    setLines(options?.draft?.items?.length ? options.draft.items : [{ sku: "", quantity: 1 }]);
    setMessage("");
  }, [result]);
  const productMap = new Map((options?.products ?? []).map((p) => [p.sku, p]));
  const estimate = lines.reduce((sum, line) => sum + (productMap.get(line.sku)?.list_price ?? 0) * line.quantity, 0);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!app || !customerId || !lines.every((line) => line.sku && line.quantity > 0)) return;
    setBusy(true);
    setMessage("");
    try {
      const reply = (await app.callServerTool({
        name: "create_order",
        arguments: { customer_id: Number(customerId), items: lines },
      })) as ToolResult;
      if (reply.isError || !reply.structuredContent?.order_no) throw new Error(resultText(reply));
      const order = reply.structuredContent;
      setMessage("Recorded " + order.order_no + " for " + order.customer + ". Total: " + money.format(Number(order.total)) + ".");
      await app.updateModelContext({ content: [{ type: "text", text: "The order form recorded " + order.order_no + " for " + order.customer + "." }] }).catch(() => undefined);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  if (error) return <p className="panel error">Could not connect: {error.message}</p>;
  if (!isConnected || !result) return <p className="panel muted">Loading order options…</p>;
  if (result.isError || !options) return <p className="panel error">{resultText(result)}</p>;
  return <form className="panel lines" onSubmit={submit}>
    <label>Customer<select required value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
      <option value="">Choose a customer…</option>
      {options.customers.map((customer) => <option key={customer.customer_id} value={customer.customer_id}>{customer.name} — {customer.city}</option>)}
    </select></label>
    {lines.map((line, index) => <div className="row" key={index}>
      <select aria-label={"Product " + (index + 1)} required value={line.sku} onChange={(e) => setLines((old) => old.map((item, i) => i === index ? { ...item, sku: e.target.value } : item))}>
        <option value="">Choose product…</option>{options.products.map((product) => <option key={product.sku} value={product.sku}>{product.name} ({product.sku})</option>)}
      </select>
      <input aria-label={"Quantity " + (index + 1)} type="number" min="1" max="10000" value={line.quantity} onChange={(e) => setLines((old) => old.map((item, i) => i === index ? { ...item, quantity: Number(e.target.value) } : item))} />
      <button type="button" disabled={lines.length === 1} onClick={() => setLines((old) => old.filter((_, i) => i !== index))}>Remove</button>
    </div>)}
    {lines.length < 20 && <button type="button" onClick={() => setLines((old) => [...old, { sku: "", quantity: 1 }])}>Add product</button>}
    {options.truncated && <p className="muted">The lists are limited. Ask in the chat if you need an item that is not shown.</p>}
    <div className="row"><span className="muted">Estimate at current prices: {money.format(estimate)}</span><button type="submit" disabled={busy || !customerId}>{busy ? "Recording…" : "Record order"}</button></div>
    {message && <p role="status">{message}</p>}
  </form>;
}
createRoot(document.getElementById("root")!).render(<StrictMode><OrderForm /></StrictMode>);
