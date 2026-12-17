import { StrictMode, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/widget.css";
import { resultText, useWidget, type ToolResult } from "../shared/useWidget";
import { DataTable, money, Panel, Status } from "../shared/ui";

type Order = { order_no: string; ordered_on: string; customer: string; city: string; lines: number; units: number; total: number };
type Page = { orders: Order[]; matching_orders: number; next_cursor: string | null };
const fmt = money("PKR");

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
  if (error) return <Status error={`Could not connect: ${error.message}`} />;
  if (!isConnected || !result) return <Status loading="Loading orders…" />;
  if (result.isError || !page) return <Status error={resultText(result)} />;
  // Step 19: the shared DataTable, so every table looks the same.
  return <Panel>
    <DataTable<Order>
      caption={`Showing ${orders.length} of ${page.matching_orders} matching orders`}
      rows={orders}
      rowKey={(o) => o.order_no}
      columns={[
        { key: "order_no", label: "Order", render: (o) => o.order_no },
        { key: "ordered_on", label: "Date", render: (o) => o.ordered_on },
        { key: "customer", label: "Customer", render: (o) => o.customer },
        { key: "city", label: "City", render: (o) => o.city },
        { key: "lines", label: "Lines", numeric: true, render: (o) => o.lines },
        { key: "units", label: "Units", numeric: true, render: (o) => o.units },
        { key: "total", label: "Total", numeric: true, render: (o) => fmt(o.total) },
      ]}
    />
    {message && <p className="error" role="alert">{message}</p>}
    {page.next_cursor && <button onClick={more} disabled={busy}>{busy ? "Loading…" : "Load more"}</button>}
  </Panel>;
}

createRoot(document.getElementById("root")!).render(<StrictMode><OrdersTable /></StrictMode>);
