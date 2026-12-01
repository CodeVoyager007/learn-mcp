import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { registerAdminTools } from "./admin-tools";
import { registerOrderTools } from "./order-tools";
import { salesFor } from "./sales-db";
import { registerSalesTools } from "./sales-tools";
import type { TenantContext } from "./tenant";

// The factory the handler calls on every request, with that request's
// verified tenant. It must build a new server each time; returning a shared
// instance would mix callers' state. `env` holds bindings and secrets, not
// request data.
//
// The tenant decides everything a tool can reach: every sales query runs
// through forTenant() with this tenant's company, as the connector role,
// through Hyperdrive. No tool takes a company or user id as input.
export function createServer(tenant: TenantContext): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-06", version: "0.1.0" });
  const sales = salesFor(env.HYPERDRIVE.connectionString, tenant);
  registerSalesTools(server, sales);
  registerOrderTools(server, sales);
  registerAdminTools(server, env.AUTH_DB, tenant);
  return server;
}
