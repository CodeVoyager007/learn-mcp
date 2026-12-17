import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { registerAdminTools } from "./admin-tools";
import { approverFor } from "./approvals";
import { billingDepsFor, meterFor, registerBillingTools } from "./billing-tools";
import { registerCompanyTools } from "./company-tools";
import { registerPurchaseOrderTools } from "./purchase-order-tools";
import { RELEASE } from "./release";
import { registerStockTools } from "./stock-tools";
import type { TenantContext } from "./tenant";
import { routeTenant } from "./tenant-router";
import { guardTools, registerAuditTools } from "./tool-guard";
import { userStateFor } from "./user-state";
import { widgets } from "./widgets";

// Stockroom Inventory's MCP server. The handler calls this factory on every
// request with that request's verified tenant, and it builds a new server
// each time: a shared instance would mix callers' state.
//
// The tenant decides everything a tool can reach. Every query runs through
// the company's forTenant (row-level security plus our own org_id check),
// every Durable Object is named from the verified company and user, and no
// tool takes a company or user id as input.
export function createServer(tenant: TenantContext): McpServer {
  const server = new McpServer({ name: "stockroom-inventory", version: RELEASE });
  const inventory = routeTenant(env, tenant);
  const state = userStateFor(env.USER_STATE, tenant);
  // Typed approval before destructive or committing actions, sealed with a
  // key the client never sees and spent once in this user's object.
  const approve = approverFor({ key: env.REQUEST_STATE_KEY, tenant, useOnce: (nonce, expiresAt) => state.useApproval(nonce, expiresAt) });
  // Self-serve billing: the plan and monthly units, checked on every call.
  const billing = billingDepsFor(env, tenant, approve, env.REQUEST_STATE_KEY);
  // Every tool registered below gets the scope check, the per-user write
  // limit (for tools that change data), the plan check and an audit row.
  guardTools(server, {
    tenant,
    checkWrite: () => state.checkWrite(),
    inventory,
    meter: meterFor(billing),
    giveBack: (period, units) => billing.usage.refund(period, units),
  });
  for (const item of widgets) {
    registerAppResource(server, item.title, item.uri, { description: item.description }, async () => ({
      contents: [{ uri: item.uri, mimeType: RESOURCE_MIME_TYPE, text: item.html }],
    }));
  }
  registerStockTools(server, tenant, inventory);
  registerPurchaseOrderTools(server, tenant, { inventory, state, approve });
  registerCompanyTools(server, tenant, { db: env.AUTH_DB, inventory, baseUrl: env.BETTER_AUTH_URL, approve });
  registerAdminTools(server, env.AUTH_DB, tenant);
  registerBillingTools(server, tenant, billing);
  registerAuditTools(server, tenant, inventory);
  return server;
}
