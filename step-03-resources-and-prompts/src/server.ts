import { env } from "cloudflare:workers";
import { McpServer, type ServerNotifier } from "@modelcontextprotocol/server";
import { registerPrompts } from "./prompts";
import { registerResources } from "./resources";
import { registerTools } from "./tools";

// The factory the handler calls on every request. It must build a new
// server each time; returning a shared instance would mix callers' state.
// `env` from cloudflare:workers holds the bindings (like the NOTES KV
// namespace), not request data, so reading it here is safe.
//
// `notify` is the handler's own notifier (handler.notify). The tools use it
// to tell listening clients that the list of note resources has changed.
export function createServer(notify: ServerNotifier): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-03", version: "0.1.0" });
  registerTools(server, env.NOTES, notify);
  registerResources(server, env.NOTES);
  registerPrompts(server);
  return server;
}
