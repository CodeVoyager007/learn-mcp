import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { registerAdminTools } from "./admin-tools";
import { registerCompanyTools } from "./company-tools";
import { registerOrderResource } from "./order-resource";
import { registerOrderTools } from "./order-tools";
import { embedderFor } from "./embeddings";
import { registerPolicyTools } from "./policy-tools";
import { routeTenant } from "./tenant-router";
import { registerPlaybookTools } from "./playbook-tools";
import { registerSkills } from "./skills";
import { registerSalesTools } from "./sales-tools";
import { registerDraftTools } from "./draft-tools";
import { registerImportTools } from "./order-imports";
import { registerReportTools } from "./report-tools";
import { registerReportTasks } from "./report-tasks";
import { registerEventMethods } from "./event-tools";
import { nudgeEvents } from "./event-publisher";
import { tenantEnvelope } from "./tenant";
import { userStateFor } from "./user-state";
import { guardTools, registerAuditTools } from "./tool-guard";
import { approverFor } from "./approvals";
import { registerDashboardTools } from "./dashboard-tools";
import { billingDepsFor, meterFor, registerBillingTools } from "./billing-tools";
import { currentPlan } from "./billing-store";
import type { TenantContext } from "./tenant";
import { widgets } from "./widgets";

// The factory the handler calls on every request, with that request's
// verified tenant. It must build a new server each time; returning a shared
// instance would mix callers' state. `env` holds bindings and secrets, not
// request data.
//
// The tenant decides everything a tool can reach: every sales query runs
// through forTenant() with this tenant's company, as the connector role,
// through Hyperdrive. No tool takes a company or user id as input.
export function createServer(tenant: TenantContext): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-20", version: "0.1.0" });
  // Step 11: this user's own Durable Object, named from the verified company
  // and user. Every write tool registered below checks its rate limit first.
  const state = userStateFor(env.USER_STATE, tenant);
  // The tenant router picks the shared or the company's own database. The
  // tools below get the same function either way.
  const sales = routeTenant(env, tenant);
  // Step 16: every tool registered below gets a scope check, the write limit
  // (for tools that change data) and an audit row. See src/tool-guard.ts.
  // Step 16: typed approval before destructive tools, sealed with a key the
  // client never sees and spent once in this user's Durable Object.
  const approve = approverFor({ key: env.REQUEST_STATE_KEY, tenant, useOnce: (nonce, expiresAt) => state.useApproval(nonce, expiresAt) });
  // Step 20: the company's plan and monthly units, checked on every call.
  const billing = billingDepsFor(env, tenant, approve, env.REQUEST_STATE_KEY);
  const planOf = async () => (await currentPlan(billing.shared, tenant.orgId)).plan_id;
  guardTools(server, { tenant, checkWrite: () => state.checkWrite(), sales, meter: meterFor(billing), giveBack: (period, units) => billing.usage.refund(period, units) });
  for (const item of widgets) {
    registerAppResource(server, item.title, item.uri, { description: item.description }, async () => ({
      contents: [{ uri: item.uri, mimeType: RESOURCE_MIME_TYPE, text: item.html }],
    }));
  }
  registerSalesTools(server, sales);
  // Step 15: after an order commits, ask for its events to be published.
  const publishEvents = () => nudgeEvents(env.EVENTS, tenantEnvelope(tenant));
  registerOrderTools(server, sales, publishEvents);
  registerAdminTools(server, env.AUTH_DB, tenant);
  registerCompanyTools(server, tenant, { db: env.AUTH_DB, kv: env.TENANT_KV, sales, baseUrl: env.BETTER_AUTH_URL, approve });
  registerOrderResource(server, sales);
  // Step 8: search by meaning, over the same tenant connection.
  registerPolicyTools(server, sales, embedderFor(env));
  // Step 10: the shared skill, this company's playbook skill, and the admin
  // tool that edits it.
  registerPlaybookTools(server, tenant, sales);
  registerSkills(server, tenant, sales);
  // Step 11: the draft order, kept in the user's UserState object.
  registerDraftTools(server, sales, state, publishEvents, approve);
  // Step 12: bulk import through the order-imports queue.
  registerImportTools(server, tenant, sales, env.ORDER_IMPORTS, approve, planOf);
  // Step 13: the year-end report Workflow and its approval.
  registerReportTools(server, tenant, sales, env.SALES_REPORT, approve, planOf);
  // Step 14: the same report as an MCP task (tasks/get, update, cancel).
  registerReportTasks(server, tenant, sales, env.SALES_REPORT);
  // Step 15: events (poll and webhook) and the list_recent_events fallback.
  registerEventMethods(server, tenant, sales, env.COMPANY_EVENTS);
  // Step 19: the intent-driven dashboard screens.
  registerDashboardTools(server, tenant, { sales, kv: env.TENANT_KV });
  // Step 20: get_my_plan, and upgrade_plan unless upgrade links are hidden.
  registerBillingTools(server, tenant, billing);
  // Step 16: the audit log, for admins.
  registerAuditTools(server, tenant, sales);
  return server;
}
