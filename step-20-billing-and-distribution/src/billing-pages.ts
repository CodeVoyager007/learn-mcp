import { render } from "./pages";
import { dollars, PLAN_CATALOG } from "./plans";

// Step 20: two public pages, outside the chat.
//
// /billing        the plans and what each costs. Limit messages and the
//                 plan-usage widget link here. It holds no checkout: an
//                 owner or admin upgrades with upgrade_plan, which opens
//                 Stripe's own Checkout page for their company.
// /billing/done   where Stripe sends the person after paying. It changes
//                 nothing: the plan moves only when Stripe's signed webhook
//                 arrives.
//
// Neither page reads a session, a company or the database. With
// UPGRADE_LINKS set to "hide" (a ChatGPT listing), /billing shows no prices.

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

export function handleBillingPage(request: Request, env: Env): Response | null {
  if (request.method !== "GET") return null;
  const { pathname } = new URL(request.url);
  if (pathname === "/billing") {
    if ((env.UPGRADE_LINKS as string) === "hide") {
      return render({
        title: "Stockroom usage",
        body: `<h1>Usage limits</h1><p>Each company has a monthly number of usage units. Ask Stockroom in your chat app "what's my plan?" to see how many are left.</p>`,
        script: "",
      });
    }
    const rows = PLAN_CATALOG.map(
      (p) => `<li><strong>${esc(p.title)}</strong>, ${esc(dollars(p.price_usd_cents))}: ${p.monthly_units.toLocaleString("en-US")} units a month. ${esc(p.summary)}</li>`,
    ).join("");
    return render({
      title: "Stockroom plans",
      body:
        `<h1>Plans</h1><ul class="plans">${rows}</ul>` +
        `<p>One tool call is one unit. A yearly sales report uses 50 units per year it covers, and a bulk import uses one unit per 10 rows. Usage starts again on the first day of each month (UTC).</p>` +
        `<p>To upgrade, a company owner or admin asks Stockroom in Claude or ChatGPT to upgrade the plan. Payment happens on Stripe's own secure page; Stockroom never sees card details.</p>`,
      script: "",
    });
  }
  if (pathname === "/billing/done") {
    return render({
      title: "Payment received",
      body: `<h1>Thank you</h1><p>Stripe has your payment details. Your company's plan changes as soon as Stripe confirms the payment to Stockroom, usually within a minute. Go back to your chat and ask "what's my plan?" to check.</p>`,
      script: "",
    });
  }
  return null;
}
