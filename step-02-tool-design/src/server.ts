import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { registerTools } from "./tools";

// The factory the handler calls on every request. It must build a new
// server each time; returning a shared instance would mix callers' state.
// `env` from cloudflare:workers holds the bindings (like the NOTES KV
// namespace), not request data, so reading it here is safe.
export function createServer(): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-02", version: "0.1.0" });
  registerTools(server, env.NOTES);
  return server;
}
