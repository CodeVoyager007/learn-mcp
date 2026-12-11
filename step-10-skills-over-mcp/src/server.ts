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
  const server = new McpServer({ name: "learn-mcp-step-10", version: "0.1.0" });
  for (const item of widgets) {
    registerAppResource(server, item.title, item.uri, { description: item.description }, async () => ({
      contents: [{ uri: item.uri, mimeType: RESOURCE_MIME_TYPE, text: item.html }],
    }));
  }
  // The tenant router picks the shared or the company's own database. The
  // tools below get the same function either way.
  const sales = routeTenant(env, tenant);
  registerSalesTools(server, sales);
  registerOrderTools(server, sales);
  registerAdminTools(server, env.AUTH_DB, tenant);
  registerCompanyTools(server, tenant, { db: env.AUTH_DB, kv: env.TENANT_KV, sales, baseUrl: env.BETTER_AUTH_URL });
  registerOrderResource(server, sales);
  // Step 8: search by meaning, over the same tenant connection.
  registerPolicyTools(server, sales, embedderFor(env));
  // Step 10: the shared skill, this company's playbook skill, and the admin
  // tool that edits it.
  registerPlaybookTools(server, tenant, sales);
  registerSkills(server, tenant, sales);
  return server;
}
