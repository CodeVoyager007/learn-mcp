import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/widget.css";
import { resultText, useWidget, type ToolResult } from "../shared/useWidget";

// Step 14: progress of a sales report run, then the finished report. Used by
// generate_sales_report (as a task or not) and get_report_status. While the
// run is still working, the widget asks get_report_status again every few
// seconds, so the person sees the steps move without asking the model.

type Report = {
  from: string;
  to: string;
  orders: number;
  revenue: number;
  best_month: string | null;
  top_products: { sku: string; name: string; units: number; revenue: number }[];
  top_customers: { customer_id: number; name: string; orders: number; revenue: number }[];
};
type Run = { run_id: string; period: string; status: string; finished: boolean; current_step: string; problem: string | null; report: Report | null };

const money = new Intl.NumberFormat("en-PK", { style: "currency", currency: "PKR", maximumFractionDigits: 0 });
const STAGES = ["queued", "running", "awaiting_approval", "published"];
const WORKING = new Set(["queued", "running"]);

function TaskStatus() {
  const { app, error, isConnected, result } = useWidget("task-status");
  const [run, setRun] = useState<Run | null>(null);
  const [note, setNote] = useState("");

  useEffect(() => {
    setRun((result?.structuredContent as Run | undefined) ?? null);
  }, [result]);

  useEffect(() => {
    if (!app || !run || !WORKING.has(run.status)) return;
    const timer = setTimeout(async () => {
      try {
        const reply = (await app.callServerTool({ name: "get_report_status", arguments: { run_id: run.run_id } })) as ToolResult;
        if (reply.isError) setNote(resultText(reply));
        else setRun(reply.structuredContent as Run);
      } catch (e) {
        setNote(e instanceof Error ? e.message : String(e));
      }
    }, 3000);
    return () => clearTimeout(timer);
  }, [app, run]);

  if (error) return <p className="panel error">Could not connect: {error.message}</p>;
  if (!isConnected || !result) return <p className="panel muted">Loading the report…</p>;
  if (result.isError || !run) return <p className="panel error">{resultText(result)}</p>;

  const stage = Math.max(0, STAGES.indexOf(run.status));
  const report = run.report;
  return <div className="panel">
    <div className="row"><strong>Sales report {run.period}</strong><span className="muted">{run.status.replace("_", " ")}</span></div>
    {!run.finished && run.status !== "awaiting_approval" && <>
      <div className="bar-track" role="progressbar" aria-valuemin={0} aria-valuemax={STAGES.length - 1} aria-valuenow={stage}>
        <div className="bar" style={{ width: ((stage + 1) / STAGES.length) * 100 + "%" }} />
      </div>
      <p className="muted">Now: {run.current_step}</p>
    </>}
    {run.problem && <p className={run.status === "awaiting_confirmation" ? "" : "error"}>{run.problem}</p>}
    {report && <>
      <div className="tiles">
        <div className="tile"><span className="muted">Orders</span><strong>{report.orders}</strong></div>
        <div className="tile"><span className="muted">Revenue</span><strong>{money.format(report.revenue)}</strong></div>
        <div className="tile"><span className="muted">Best month</span><strong>{report.best_month ?? "None"}</strong></div>
      </div>
      <h3>Top products</h3>
      <ul>{report.top_products.map((p) => <li key={p.sku}>{p.name} ({p.sku}): {money.format(p.revenue)}, {p.units} units</li>)}</ul>
      <h3>Top customers</h3>
      <ul>{report.top_customers.map((c) => <li key={c.customer_id}>{c.name}: {money.format(c.revenue)}, {c.orders} orders</li>)}</ul>
      {run.status === "awaiting_approval" && <p className="muted">Built. An admin can approve it in the chat to publish it.</p>}
      {run.status === "published" && <p className="success">Published.</p>}
    </>}
    {note && <p className="error" role="status">{note}</p>}
  </div>;
}
createRoot(document.getElementById("root")!).render(<StrictMode><TaskStatus /></StrictMode>);
