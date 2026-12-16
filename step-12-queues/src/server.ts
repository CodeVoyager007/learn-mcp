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
import { userStateFor } from "./user-state";
import { limitWriteTools } from "./write-limit";
import type { TenantContext } from "./tenant";
import { widgets } from "./widgets";

// ChatGPT's MCP client currently rejects a server that advertises the skills
// extension ("We couldn't confirm the connection"), so that one client gets
// the playbook tools without it. The id comes from the verified token's
// client_id/azp claim, never from tool input.
const CHATGPT_CLIENT_ID = "https://chatgpt.com/oauth/client.json";

// TEMPORARY bisect switch: BISECT_SKIP_TOOLS lists tool names; a listed tool
// registers nothing, so it never appears in tools/list. One client test can
// then tell which tool, or how many tools, stops an import. Unset means
// every tool is registered, exactly as before.
function skipTools(server: McpServer, raw: string | undefined): void {
  const names = new Set((raw ?? "").split(",").map((s) => s.trim()).filter(Boolean));
  if (names.size === 0) return;
  const originalRegister = server.registerTool.bind(server);
  // registerTool is generic over each tool's schemas. The wrapper passes
  // every argument through unchanged, so the loose type here is safe.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (server as any).registerTool = (name: string, ...rest: unknown[]) =>
    names.has(name) ? undefined : (originalRegister as unknown as (n: string, ...a: unknown[]) => unknown)(name, ...rest);
}

// The factory the handler calls on every request, with that request's
// verified tenant. It must build a new server each time; returning a shared
// instance would mix callers' state. `env` holds bindings and secrets, not
// request data.
//
// The tenant decides everything a tool can reach: every sales query runs
// through forTenant() with this tenant's company, as the connector role,
// through Hyperdrive. No tool takes a company or user id as input.
export function createServer(tenant: TenantContext, options: { oauthClientId?: string } = {}): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-12", version: "0.1.0" });
  // Step 11: this user's own Durable Object, named from the verified company
  // and user. Every write tool registered below checks its rate limit first.
  const state = userStateFor(env.USER_STATE, tenant);
  limitWriteTools(server, () => state.checkWrite());
  skipTools(server, (env as unknown as { BISECT_SKIP_TOOLS?: string }).BISECT_SKIP_TOOLS);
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
  if (options.oauthClientId !== CHATGPT_CLIENT_ID) registerSkills(server, tenant, sales);
  // Step 11: the draft order, kept in the user's UserState object.
  registerDraftTools(server, sales, state);
  // Step 12: bulk import through the order-imports queue.
  registerImportTools(server, tenant, sales, env.ORDER_IMPORTS);
  return server;
}
