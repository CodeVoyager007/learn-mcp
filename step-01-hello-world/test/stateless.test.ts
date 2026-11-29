import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createServer } from "../src/server";

// Every 2026-07-28 request carries its protocol version, client info and
// capabilities in _meta, because there is no initialize handshake.
const META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "0" },
  "io.modelcontextprotocol/clientCapabilities": {},
};

// Calls the greet tool through the Worker's own fetch handler, exactly as a
// client would over HTTP.
async function callGreet(id: number, name: string): Promise<string> {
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
      "Mcp-Name": "greet",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name: "greet", arguments: { name }, _meta: META },
    }),
  });
  if (response.status !== 200) throw new Error(`${response.status}: ${await response.text()}`);
  const body = (await response.json()) as {
    id: number;
    result: { structuredContent: { greeting: string } };
  };
  expect(body.id).toBe(id);
  return body.result.structuredContent.greeting;
}

describe("stateless /mcp", () => {
  // greet keeps no per-request data, so the HTTP race below would still pass
  // with one shared McpServer. This check catches that mistake directly.
  it("builds a new McpServer on every factory call", () => {
    expect(createServer()).not.toBe(createServer());
  });

  // The first request also loads the Worker, which takes a few seconds in the
  // test runtime, so it runs alone with a longer timeout before the race.
  it("answers one greet call", async () => {
    expect(await callGreet(100, "Solo")).toContain("Hello, Solo!");
  }, 30_000);

  it("answers 20 concurrent greet calls, each with its own name", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `User${i}`);

    // Fire all requests at once so they overlap inside one isolate.
    const greetings = await Promise.all(names.map((name, i) => callGreet(i + 1, name)));

    greetings.forEach((greeting, i) => {
      expect(greeting).toContain(`Hello, ${names[i]}!`);
      // No other caller's name may appear in this response.
      for (const other of names) {
        if (other !== names[i]) expect(greeting).not.toMatch(new RegExp(`\\b${other}\\b`));
      }
    });
  });
});
