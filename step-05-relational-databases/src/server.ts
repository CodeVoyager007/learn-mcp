import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { registerAdminTools } from "./admin-tools";
import { salesDbFor } from "./sales-db";
import { registerSalesTools } from "./sales-tools";
import type { TenantContext } from "./tenant";

// The factory the handler calls on every request, with that request's
// verified tenant. It must build a new server each time; returning a shared
// instance would mix callers' state. `env` holds bindings and secrets, not
// request data.
//
// The tenant decides everything a tool can reach: the company the sales
// database is scoped to, and the company the admin tool reads. No tool takes
// a company or user id as input.
export function createServer(tenant: TenantContext): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-05", version: "0.1.0" });
  registerSalesTools(server, salesDbFor(env.DATABASE_URL, tenant));
  registerAdminTools(server, env.AUTH_DB, tenant);
  return server;
}
