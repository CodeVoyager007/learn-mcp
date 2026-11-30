import type { ServerNotifier } from "@modelcontextprotocol/server";
import { exports } from "cloudflare:workers";

// Every 2026-07-28 request carries its protocol version, client info and
// capabilities in _meta, because there is no initialize handshake.
export const META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "0" },
  "io.modelcontextprotocol/clientCapabilities": {},
};

export interface ToolResult {
  isError?: boolean;
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
}

let nextId = 1;

// Calls a tool through the Worker's own fetch handler, exactly as a client
// would over HTTP.
export async function callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const id = nextId++;
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      // In-runtime fetch doesn't add a Host header, and the handler rejects
      // requests without one (DNS-rebinding protection), so set it here.
      Host: "localhost",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": "tools/call",
      "Mcp-Name": name,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name, arguments: args, _meta: META },
    }),
  });
  if (response.status !== 200) throw new Error(`${response.status}: ${await response.text()}`);
  const body = (await response.json()) as { id: number; result?: ToolResult; error?: unknown };
  if (body.id !== id) throw new Error(`response id ${body.id} does not match request id ${id}`);
  if (!body.result) throw new Error(`JSON-RPC error: ${JSON.stringify(body.error)}`);
  return body.result;
}

// Lists tool definitions, to check names, annotations and schemas.
export async function listTools(): Promise<
  { name: string; annotations?: Record<string, boolean>; inputSchema: Record<string, unknown> }[]
> {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      Host: "localhost",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": "tools/list",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method: "tools/list", params: { _meta: META } }),
  });
  if (response.status !== 200) throw new Error(`${response.status}: ${await response.text()}`);
  const body = (await response.json()) as { result: { tools: Awaited<ReturnType<typeof listTools>> } };
  return body.result.tools;
}

// A notifier that does nothing, for building a server outside a request.
export const noopNotifier: ServerNotifier = {
  toolsChanged() {},
  promptsChanged() {},
  resourcesChanged() {},
  resourceUpdated() {},
};

export interface RpcResponse {
  id: number;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

// Sends any MCP request and returns the whole JSON-RPC response, so tests
// can check errors as well as results. `name` fills the Mcp-Name header
// (the prompt name for prompts/get, the URI for resources/read).
export async function rpc(method: string, params: Record<string, unknown> = {}, name?: string): Promise<RpcResponse> {
  const id = nextId++;
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      Host: "localhost",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": method,
      ...(name !== undefined && { "Mcp-Name": name }),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, _meta: META } }),
  });
  if (response.status !== 200) throw new Error(`${response.status}: ${await response.text()}`);
  const body = (await response.json()) as RpcResponse;
  if (body.id !== id) throw new Error(`response id ${body.id} does not match request id ${id}`);
  return body;
}

// Opens a subscriptions/listen stream (server-sent events) and returns a
// function that waits for the next notification with a given method.
export async function listen(notifications: Record<string, unknown>) {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      Host: "localhost",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": "subscriptions/listen",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: nextId++,
      method: "subscriptions/listen",
      params: { notifications, _meta: META },
    }),
  });
  if (response.status !== 200 || !response.body) throw new Error(`${response.status}: ${await response.text()}`);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";

  async function next(method: string): Promise<{ method: string; params?: unknown }> {
    for (;;) {
      // SSE events are separated by a blank line; each data line holds JSON.
      let end;
      while ((end = buffer.indexOf("\n\n")) !== -1) {
        const event = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const data = event
          .split("\n")
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).trim())
          .join("");
        if (!data) continue;
        const message = JSON.parse(data) as { method?: string; params?: unknown };
        if (message.method === method) return { method, params: message.params };
      }
      const { value, done } = await reader.read();
      if (done) throw new Error(`stream ended before ${method}`);
      buffer += value.replace(/\r\n/g, "\n");
    }
  }

  return { next, close: () => reader.cancel() };
}
