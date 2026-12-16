import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { describe, expect, it } from "vitest";
import { createServer } from "../src/server";

// Audits what tools/list sends, without the HTTP route: the route reads the
// company registry from Neon before answering, and the local Neon app
// password is stale, so an HTTP audit cannot run. A client wired straight to
// createServer sees the same tool schemas ChatGPT would.
const tenant = {
  userId: "audit-user",
  orgId: "audit-org",
  role: "admin" as const,
  tier: "shared" as const,
  dbBinding: null,
  requestId: "audit",
};

describe("tools/list schema audit", () => {
  it("has no const, no uuid format, no \\p{ regex, and only email/date formats", async () => {
    const server = createServer(tenant);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: "audit", version: "0" });
    await client.connect(clientTransport);
    const { tools } = await client.listTools();
    await client.close();

    const found = { consts: [] as string[], uuidFormats: [] as string[], pbrace: [] as string[], formats: new Set<string>() };
    const walk = (node: unknown, path: string): void => {
      if (typeof node === "string") {
        if (node.includes("\\p{")) found.pbrace.push(path);
        return;
      }
      if (Array.isArray(node)) {
        node.forEach((v, i) => walk(v, `${path}[${i}]`));
        return;
      }
      if (node && typeof node === "object") {
        for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
          if (k === "const") found.consts.push(`${path}.${k}`);
          if (k === "format" && v === "uuid") found.uuidFormats.push(path);
          if (k === "format" && typeof v === "string") found.formats.add(v);
          walk(v, `${path}.${k}`);
        }
      }
    };
    walk(tools, "$");
    const formats = [...found.formats];
    const unexpectedFormats = formats.filter((f) => f !== "email" && f !== "date");
    console.log(
      "SCHEMA_AUDIT " +
        JSON.stringify({
          tools: tools.length,
          consts: found.consts.length,
          uuidFormats: found.uuidFormats.length,
          pbrace: found.pbrace.length,
          formats,
          unexpectedFormats,
          names: tools.map((t) => t.name),
        }),
    );
    expect(found.consts).toEqual([]);
    expect(found.uuidFormats).toEqual([]);
    expect(found.pbrace).toEqual([]);
    expect(unexpectedFormats).toEqual([]);
  }, 120000);
});
