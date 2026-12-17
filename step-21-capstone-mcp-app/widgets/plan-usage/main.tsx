import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/widget.css";
import { KpiRow, Panel, Status } from "../shared/ui";
import { resultText, useWidget } from "../shared/useWidget";

// Step 20: the company's plan and this month's usage. It shows no checkout
// and takes no payment details: the only action is a link to the plans
// page, opened by the host outside the chat. The upgrade itself goes
// through upgrade_plan and Stripe's own Checkout page.

type Plan = { plan_id: string; title: string; monthly_units: number; price: string };
type Data = {
  plan: string;
  status: string;
  used: number;
  limit: number;
  remaining: number;
  period: string;
  resets_at: string;
  current_period_end: string | null;
  upgrade_url: string | null;
  plans: Plan[];
};

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

function PlanUsage() {
  const { app, error, isConnected, result } = useWidget("plan-usage");
  const [linkProblem, setLinkProblem] = useState<string | null>(null);
  if (error) return <Status error={`Could not connect: ${error.message}`} />;
  if (!isConnected || !result) return <Status loading="Loading your plan…" />;
  const data = result.structuredContent as Data | undefined;
  if (result.isError || !data || typeof data.used !== "number") return <Status error={resultText(result)} />;
  const share = data.limit > 0 ? Math.min(100, Math.round((data.used / data.limit) * 100)) : 0;
  const tone = share >= 100 ? "full" : share >= 80 ? "high" : "ok";

  async function openPlans() {
    if (!app || !data?.upgrade_url) return;
    const opened = await app.openLink({ url: data.upgrade_url });
    if (opened.isError) setLinkProblem(`Open this address in your browser: ${data.upgrade_url}`);
  }

  return (
    <Panel title={`${data.plan} plan`} subtitle={`${data.status === "active" ? "Active" : data.status === "past_due" ? "Payment overdue" : "Cancelled"}. Usage for ${data.period} resets on ${day(data.resets_at)} (UTC).`}>
      <KpiRow
        items={[
          { label: "Used", value: data.used.toLocaleString() },
          { label: "Left", value: data.remaining.toLocaleString() },
          { label: "Monthly units", value: data.limit.toLocaleString() },
        ]}
      />
      <div className={`meter meter-${tone}`} role="meter" aria-valuemin={0} aria-valuemax={data.limit} aria-valuenow={data.used} aria-label="Units used this month">
        <div className="meter-fill" style={{ width: `${share}%` }} />
      </div>
      <p className="muted">{share}% of this month's units used.{data.current_period_end ? ` The paid period runs to ${day(data.current_period_end)}.` : ""}</p>
      {data.plans.length > 0 && (
        <ul className="plan-list">
          {data.plans.map((p) => (
            <li key={p.plan_id} className={p.title === data.plan ? "current" : undefined}>
              <strong>{p.title}</strong> {p.monthly_units.toLocaleString()} units a month, {p.price}
            </li>
          ))}
        </ul>
      )}
      {data.upgrade_url && (
        <p>
          <button type="button" className="touch" onClick={openPlans}>See plans (opens in your browser)</button>
        </p>
      )}
      {linkProblem && <p className="muted">{linkProblem}</p>}
    </Panel>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><PlanUsage /></StrictMode>);
