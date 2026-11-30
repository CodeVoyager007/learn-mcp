import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { registerAdminTools } from "./admin-tools";
import { registerPrompts } from "./prompts";
import { registerResources } from "./resources";
import { noteStoreFor, type TenantContext } from "./tenant";
import { registerNoteTools } from "./tools";

// The factory the handler calls on every request, with that request's
// verified tenant. It must build a new server each time; returning a shared
// instance would mix callers' state. `env` holds bindings, not request data.
//
// The tenant decides everything a tool can reach: the note store's key
// prefix and the company the admin tool reads. No tool takes a company or
// user id as input.
export function createServer(tenant: TenantContext): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-04", version: "0.1.0" });
  const notes = noteStoreFor(env.NOTES, tenant);
  registerNoteTools(server, notes);
  registerAdminTools(server, env.AUTH_DB, tenant);
  registerResources(server, notes);
  registerPrompts(server);
  return server;
}
