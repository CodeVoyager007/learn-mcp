import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

// Created once, when the Worker starts. The handler holds no request data:
// it calls createServer() for every request, so each request gets its own
// McpServer and nothing leaks between callers.
const handler = createMcpHandler(createServer, {
  route: "/mcp",
  // Clients on pre-2026-07-28 protocol versions get a fresh server per POST
  // and no session, so older Claude or ChatGPT builds can still connect.
  legacy: "stateless",
});

export default {
  // Wrap the handler in a fetch method instead of exporting it directly:
  // Wrangler treats a function default export as an entrypoint class.
  fetch(request, env, ctx) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
