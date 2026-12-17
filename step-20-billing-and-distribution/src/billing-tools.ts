import { createRequestStateCodec, inputRequired, type McpServer, type ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Approve } from "./approvals";
import { type CompanyPlan, currentPlan, recordCheckoutSession, stripeCustomerOf } from "./billing-store";
import { type CompanyUsage, companyUsageFor } from "./company-usage";
import { COST_CONFIRMED_TOOLS, dollars, needsCostConfirmation, PAID_PLANS, type PaidPlan, PLAN_CATALOG, UNMETERED_TOOLS, unitsFor, usagePeriod } from "./plans";
import { createCheckoutSession, StripeConfigError } from "./stripe";
import type { TenantContext } from "./tenant";
import { toolError } from "./tool-result";
import { widget } from "./widgets";

// Step 20: the plan check on every tool call, get_my_plan and upgrade_plan.
//
// The server decides, on every call, whether this company's plan allows it
// (book lesson 17.9): the plan is read from Neon and the units are counted
// in the company's CompanyUsage Durable Object, both on this call. Not the
// model, not the widget, not the tool description.
//
// Payment never happens in the chat. upgrade_plan creates a Stripe Checkout
// session on the server and sends the person to Stripe's page with a
// URL-mode elicitation (or, for clients without it, a plain link). The plan
// changes only when Stripe's signed webhook says the payment went through.

export interface BillingDeps {
  orgId: string;
  shared: string;
  usage: DurableObjectStub<CompanyUsage>;
  baseUrl: string;
  // false for a ChatGPT directory listing: limits stay, upgrade links go.
  showUpgrades: boolean;
  approve: Approve;
  stripeKey: string | undefined;
  prices: Record<PaidPlan, string>;
  requestStateKey: string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ToolStop = any;
// stop: return this instead of running the tool. charged: the units taken
// for this call, given back by the guard if the call ends up doing nothing.
export type MeterResult = { stop: ToolStop } | { charged: { period: string; units: number } | null };
export type Meter = (tool: string, args: Record<string, unknown>, ctx: ServerContext | undefined) => Promise<MeterResult>;

const longDay = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

export function plansPageUrl(baseUrl: string): string {
  return `${baseUrl}/billing`;
}

export function limitMessage(plan: CompanyPlan, used: number, units: number, deps: Pick<BillingDeps, "baseUrl" | "showUpgrades">): string {
  const { period, resetsAt } = usagePeriod();
  const base =
    `Monthly limit reached: this company has used ${used} of its ${plan.monthly_units} units for ${period}, and this call needs ${units}. ` +
    `Nothing was done. The count starts again on ${longDay(resetsAt)} (UTC).`;
  if (!deps.showUpgrades) return `${base} A company admin can see the details with get_my_plan.`;
  return `${base} A company owner or admin can upgrade with upgrade_plan, or see the plans at ${plansPageUrl(deps.baseUrl)} (it opens outside the chat). Retrying before then fails the same way.`;
}

function costSummary(tool: string, units: number, plan: CompanyPlan, used: number, args: Record<string, unknown>): string {
  const share = Math.round((units / plan.monthly_units) * 100);
  const what =
    tool === "generate_sales_report" && args.last_year !== undefined && args.last_year !== args.first_year
      ? `This report covers ${args.first_year} to ${args.last_year} and`
      : "This report";
  return `${what} uses ${units} of your ${plan.title} plan's ${plan.monthly_units} monthly units (${share}%). You have ${Math.max(0, plan.monthly_units - used)} left this month.`;
}

export function meterFor(deps: BillingDeps): Meter {
  return async (tool, args, ctx) => {
    if (UNMETERED_TOOLS.has(tool)) return { charged: null };
    let plan: CompanyPlan;
    try {
      plan = await currentPlan(deps.shared, deps.orgId);
    } catch (error) {
      console.error("plan check failed", { tool, code: (error as { code?: string })?.code });
      return { stop: toolError("The plan check didn't answer just now, so nothing was done. Try the same call again in a moment.") };
    }
    const units = unitsFor(tool, args);
    const { period } = usagePeriod();
    const now = await deps.usage.view(period);
    if (now.used + units > plan.monthly_units) return { stop: toolError(limitMessage(plan, now.used, units, deps)) };
    if (ctx && COST_CONFIRMED_TOOLS.has(tool) && needsCostConfirmation(units, plan.monthly_units)) {
      const outcome = await deps.approve(ctx, { tool, word: "confirm", summary: costSummary(tool, units, plan, now.used, args), args });
      if (!outcome.approved) return { stop: outcome.result };
    }
    // The Durable Object checks again and records, one call at a time.
    const verdict = await deps.usage.consume(period, units, plan.monthly_units);
    if (!verdict.allowed) return { stop: toolError(limitMessage(plan, verdict.used, units, deps)) };
    return { charged: { period, units } };
  };
}

// The task path for generate_sales_report (src/report-tasks.ts) answers
// before any tool handler runs. It charges here, or hands the call to the
// normal handler when the cost needs the user's confirmation first.
export async function meterTaskStart(deps: UsageDeps, tool: string, args: Record<string, unknown>): Promise<"use_normal_handler" | ToolStop | null> {
  const plan = await currentPlan(deps.shared, deps.orgId);
  const units = unitsFor(tool, args);
  if (needsCostConfirmation(units, plan.monthly_units)) return "use_normal_handler";
  const verdict = await deps.usage.consume(usagePeriod().period, units, plan.monthly_units);
  if (!verdict.allowed) return toolError(limitMessage(plan, verdict.used, units, deps));
  return null;
}

// What the meter needs to count units (the task path uses only this).
export type UsageDeps = Pick<BillingDeps, "orgId" | "shared" | "usage" | "baseUrl" | "showUpgrades">;

export function usageDepsFor(env: Env, tenant: Pick<TenantContext, "orgId">): UsageDeps {
  return {
    orgId: tenant.orgId,
    shared: env.HYPERDRIVE.connectionString,
    usage: companyUsageFor(env.COMPANY_USAGE, tenant.orgId),
    baseUrl: env.BETTER_AUTH_URL,
    showUpgrades: (env.UPGRADE_LINKS as string) !== "hide",
  };
}

// The request-state key is passed in by server.ts, the one place that reads it.
export function billingDepsFor(env: Env, tenant: Pick<TenantContext, "orgId">, approve: Approve, requestStateKey: string): BillingDeps {
  return {
    ...usageDepsFor(env, tenant),
    approve,
    stripeKey: env.STRIPE_SECRET_KEY,
    prices: { pro: env.STRIPE_PRICE_PRO, team: env.STRIPE_PRICE_TEAM },
    requestStateKey,
  };
}

const planRow = z.object({ plan_id: z.string(), title: z.string(), monthly_units: z.number(), price: z.string() });
const PlanView = z.object({
  plan_id: z.string(),
  plan: z.string(),
  status: z.enum(["active", "past_due", "canceled"]),
  used: z.number(),
  limit: z.number(),
  remaining: z.number(),
  period: z.string(),
  resets_at: z.string(),
  current_period_end: z.string().nullable(),
  upgrade_url: z.string().nullable(),
  plans: z.array(planRow),
});

const UPGRADE_KEY = "checkout";
const UPGRADE_TTL_SECONDS = 30 * 60;

function canOpenUrl(ctx: ServerContext): boolean {
  const envelope = (ctx.mcpReq.envelope ?? {}) as Record<string, unknown>;
  const caps = envelope["io.modelcontextprotocol/clientCapabilities"] as { elicitation?: { url?: unknown } | null } | undefined;
  return caps?.elicitation?.url !== undefined && caps.elicitation.url !== null;
}

export function registerBillingTools(server: McpServer, tenant: TenantContext, deps: BillingDeps): void {
  const planWidget = { ui: { resourceUri: widget("plan-usage").uri } };

  server.registerTool(
    "get_my_plan",
    {
      title: "See the plan and usage",
      description:
        "Show this company's plan, how many of this month's usage units it has used and how many are left, and when the count resets. One tool call is one unit; reports and imports cost more. Use it when someone asks about their plan, their limits or why a call was refused for the monthly limit. It never counts against the limit.",
      inputSchema: z.strictObject({}),
      outputSchema: PlanView,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: planWidget,
    },
    async () => {
      let plan: CompanyPlan;
      try {
        plan = await currentPlan(deps.shared, tenant.orgId);
      } catch {
        return toolError("The plan couldn't be read just now. Try again in a moment.");
      }
      const { period, resetsAt } = usagePeriod();
      const { used } = await deps.usage.view(period);
      const view: z.infer<typeof PlanView> = {
        plan_id: plan.plan_id,
        plan: plan.title,
        status: plan.status,
        used,
        limit: plan.monthly_units,
        remaining: Math.max(0, plan.monthly_units - used),
        period,
        resets_at: resetsAt,
        current_period_end: plan.current_period_end,
        upgrade_url: deps.showUpgrades ? plansPageUrl(deps.baseUrl) : null,
        plans: deps.showUpgrades ? PLAN_CATALOG.map((p) => ({ plan_id: p.plan_id, title: p.title, monthly_units: p.monthly_units, price: dollars(p.price_usd_cents) })) : [],
      };
      const status = plan.status === "past_due" ? " The last payment failed; Stripe will try again." : plan.status === "canceled" ? " The paid subscription was cancelled." : "";
      const more = deps.showUpgrades && plan.plan_id !== "team" ? ` An owner or admin can upgrade with upgrade_plan, or see the plans at ${view.upgrade_url}.` : "";
      return {
        content: [{ type: "text" as const, text: `${plan.title} plan: ${used} of ${plan.monthly_units} units used for ${period}, ${view.remaining} left, resets on ${longDay(resetsAt)} (UTC).${status}${more}` }],
        structuredContent: view,
      };
    },
  );

  if (!deps.showUpgrades) return;

  type Sealed = { session_id: string; plan: PaidPlan };
  const codec = createRequestStateCodec<Sealed>({
    key: deps.requestStateKey,
    ttlSeconds: UPGRADE_TTL_SECONDS,
    bind: () => ["stockroom-upgrade-v1", tenant.orgId, tenant.userId].join("\n"),
  });

  server.registerTool(
    "upgrade_plan",
    {
      title: "Upgrade the plan",
      description:
        "Start an upgrade of this company's plan to Pro or Team. Company owners and admins only. It opens Stripe's own Checkout page in the browser, outside the chat; never ask for card details in the chat. The plan changes only after Stripe confirms the payment, so check with get_my_plan afterwards.",
      inputSchema: z.strictObject({ plan: z.enum(PAID_PLANS).describe("The plan to move to: pro or team.") }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ plan: wanted }, ctx) => {
      if (tenant.role !== "admin") {
        return toolError(`Forbidden (403): only a company owner or admin can change the plan. Ask one of them, or see the plans at ${plansPageUrl(deps.baseUrl)}.`);
      }
      let plan: CompanyPlan;
      try {
        plan = await currentPlan(deps.shared, tenant.orgId);
      } catch {
        return toolError("The plan couldn't be read just now. Try again in a moment.");
      }
      const target = PLAN_CATALOG.find((p) => p.plan_id === wanted)!;

      // Round two: the person came back from Stripe's page.
      const state = ctx.mcpReq.requestState<unknown>();
      if (state !== undefined || ctx.mcpReq.inputResponses?.[UPGRADE_KEY] !== undefined) {
        let sealed: Sealed;
        try {
          if (typeof state !== "string") throw new Error("missing");
          sealed = await codec.verify(state, ctx);
        } catch {
          return toolError("Not done: that checkout link isn't valid any more. Call upgrade_plan again for a new one. Nothing was charged by this call.");
        }
        const answer = ctx.mcpReq.inputResponses?.[UPGRADE_KEY] as { action?: string } | undefined;
        if (answer?.action !== "accept") return { content: [{ type: "text" as const, text: "Upgrade cancelled. Nothing was charged and the plan is unchanged." }] };
        if (plan.plan_rank >= target.plan_rank && plan.status === "active") {
          return { content: [{ type: "text" as const, text: `Done: this company is on the ${plan.title} plan now (${plan.monthly_units} units a month).` }] };
        }
        return {
          content: [
            {
              type: "text" as const,
              text: `Not changed yet: the plan moves to ${target.title} as soon as Stripe confirms the payment for checkout ${sealed.session_id}, usually within a minute. Call get_my_plan to check. If the payment wasn't finished, nothing was charged.`,
            },
          ],
        };
      }

      if (plan.plan_rank >= target.plan_rank && plan.status === "active") {
        return { content: [{ type: "text" as const, text: `This company is already on the ${plan.title} plan, which includes everything in ${target.title}. Nothing to do.` }] };
      }

      // Round one: a Checkout session for this company, created here.
      let session;
      try {
        session = await createCheckoutSession(deps.stripeKey, {
          priceId: deps.prices[wanted],
          orgId: tenant.orgId,
          plan: wanted,
          customerId: await stripeCustomerOf(deps.shared, tenant.orgId),
          successUrl: `${deps.baseUrl}/billing/done`,
          cancelUrl: plansPageUrl(deps.baseUrl),
        });
        await recordCheckoutSession(deps.shared, tenant.orgId, session.id, wanted, tenant.userId);
      } catch (error) {
        if (error instanceof StripeConfigError) return toolError(`Upgrades aren't available right now: ${error.message}`);
        console.error("checkout session failed", { orgId: tenant.orgId, requestId: tenant.requestId, message: (error as Error)?.message });
        return toolError("Stripe didn't create the checkout page just now. Nothing was charged. Try again in a minute.");
      }
      const message = `Upgrade to ${target.title} (${target.monthly_units} units a month, ${dollars(target.price_usd_cents)}): open Stripe's secure checkout page to pay. Card details go to Stripe only, never into this chat.`;
      if (canOpenUrl(ctx)) {
        return inputRequired({
          inputRequests: { [UPGRADE_KEY]: inputRequired.elicitUrl({ message, url: session.url }) },
          requestState: await codec.mint({ session_id: session.id, plan: wanted }, ctx),
        });
      }
      return {
        content: [
          {
            type: "text" as const,
            text: `${message}\nCheckout link (give it to the user to open in their browser): ${session.url}\nThe plan changes when Stripe confirms the payment; check with get_my_plan afterwards.`,
          },
        ],
      };
    },
  );
}
