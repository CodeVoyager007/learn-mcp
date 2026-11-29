import { McpServer } from "@modelcontextprotocol/server";
import { registerTools } from "./tools";

// The factory the handler calls on every request. It must build a new
// server each time; returning a shared instance would mix callers' state.
export function createServer(): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-01", version: "0.1.0" });
  registerTools(server);
  return server;
}
