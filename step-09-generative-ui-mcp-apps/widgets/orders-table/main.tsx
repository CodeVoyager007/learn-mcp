import { StrictMode, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/widget.css";
import { resultText, useWidget, type ToolResult } from "../shared/useWidget";

type Order = { order_no: string; ordered_on: string; customer: string; city: string; lines: number; units: number; total: number };
type Page = { orders: Order[]; matching_orders: number; next_cursor: string | null };
const money = new Intl.NumberFormat("en-PK", { style: "currency", currency: "PKR", maximumFractionDigits: 0 });

function OrdersTable() {
  const { app, error, input, isConnected, result } = useWidget("orders-table");
  const [page, setPage] = useState<Page | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => {
    if (result?.structuredContent?.orders) setPage(result.structuredContent as Page);
  }, [result]);

  const orders = useMemo(() => page?.orders ?? [], [page]);
  async function more() {
    if (!app || !page?.next_cursor) return;
    setBusy(true);
    setMessage("");
    try {
      const next = (await app.callServerTool({ name: "list_orders", arguments: { ...input, cursor: page.next_cursor } })) as ToolResult;
      if (next.isError || !next.structuredContent?.orders) throw new Error(resultText(next));
      const nextPage = next.structuredContent as Page;
      setPage((old) => old ? { ...nextPage, orders: [...old.orders, ...nextPage.orders] } : nextPage);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  if (error) return <p className="panel error">Could not connect: {error.message}</p>;
  if (!isConnected || !result) return <p className="panel muted">Loading orders…</p>;
  if (result.isError || !page) return <p className="panel error">{resultText(result)}</p>;
  return <div className="panel">
    <div className="table-wrap"><table>
      <caption className="muted">Showing {orders.length} of {page.matching_orders} matching orders</caption>
      <thead><tr><th>Order</th><th>Date</th><th>Customer</th><th>City</th><th className="right">Lines</th><th className="right">Units</th><th className="right">Total</th></tr></thead>
      <tbody>{orders.map((o) => <tr key={o.order_no}><td>{o.order_no}</td><td>{o.ordered_on}</td><td>{o.customer}</td><td>{o.city}</td><td className="right">{o.lines}</td><td className="right">{o.units}</td><td className="right">{money.format(o.total)}</td></tr>)}</tbody>
    </table></div>
    {message && <p className="error" role="alert">{message}</p>}
    {page.next_cursor && <button onClick={more} disabled={busy}>{busy ? "Loading…" : "Load more"}</button>}
  </div>;
}

createRoot(document.getElementById("root")!).render(<StrictMode><OrdersTable /></StrictMode>);
