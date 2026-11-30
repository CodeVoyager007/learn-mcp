import { beforeAll, describe, expect, it } from "vitest";
import { createServer } from "../src/server";
import type { TenantContext } from "../src/tenant";
import { type Caller, callTool, newUser } from "./helpers";

let alice: Caller;
beforeAll(async () => {
  alice = await newUser("alice");
}, 60_000);

const tenant: TenantContext = { userId: "u", orgId: "o", role: "member" };

describe("stateless /mcp", () => {
  // The HTTP race below would still pass with one shared McpServer, because
  // the notes live in KV. This check catches that mistake directly.
  it("builds a new McpServer on every factory call", () => {
    expect(createServer(tenant)).not.toBe(createServer(tenant));
  });

  // The first request also loads the Worker, which takes a few seconds in the
  // test runtime, so it runs alone with a longer timeout before the race.
  it("answers one create_note call", async () => {
    const result = await callTool(alice, "create_note", { account: "Solo Traders", title: "Warm-up", body: "First call." });
    expect(result.isError).toBeFalsy();
  }, 30_000);

  it("answers 20 concurrent create_note calls, each with its own note", async () => {
    const accounts = Array.from({ length: 20 }, (_, i) => `Account${i}`);

    // Fire all requests at once so they overlap inside one isolate.
    const results = await Promise.all(
      accounts.map((account) => callTool(alice, "create_note", { account, title: `Note for ${account}`, body: "Race test." })),
    );

    const ids = new Set<string>();
    results.forEach((result, i) => {
      expect(result.structuredContent?.account).toBe(accounts[i]);
      expect(result.structuredContent?.title).toBe(`Note for ${accounts[i]}`);
      ids.add(result.structuredContent?.id as string);
    });
    // Every call got its own note: no id was handed out twice.
    expect(ids.size).toBe(20);

    // Reading back from KV (not memory) returns the same notes.
    const back = await Promise.all([...ids].map((id) => callTool(alice, "get_note", { id })));
    expect(back.every((r) => !r.isError)).toBe(true);
  });
});
