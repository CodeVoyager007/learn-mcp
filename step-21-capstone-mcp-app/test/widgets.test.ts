// The five MCP Apps screens: which tool opens which, that each page is
// self-contained, and that a screen's data comes only from its tool's result.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Caller, callTool, clearInventory, listTools, newUser, rpc, seedInventory } from "./helpers";

let caller: Caller;
const PREFIX = "ui://stockroom-inventory/";

beforeAll(async () => {
  caller = await newUser("widgets");
  await seedInventory(caller.orgId, caller.userId);
});

afterAll(async () => {
  if (caller) await clearInventory(caller.orgId);
});

describe("MCP Apps widgets", () => {
  it("links each screen to the tools that answer with it", async () => {
    const tools = (await listTools(caller)) as unknown as { name: string; _meta?: { ui?: { resourceUri?: string } } }[];
    const uriOf = (name: string) => tools.find((tool) => tool.name === name)?._meta?.ui?.resourceUri;
    expect(uriOf("list_stock")).toMatch(/^ui:\/\/stockroom-inventory\/stock-table-/);
    expect(uriOf("suggest_reorders")).toMatch(/^ui:\/\/stockroom-inventory\/reorder-form-/);
    expect(uriOf("inventory_overview")).toMatch(/^ui:\/\/stockroom-inventory\/inventory-kpis-/);
    expect(uriOf("get_my_plan")).toMatch(/^ui:\/\/stockroom-inventory\/plan-usage-/);
    for (const name of ["get_purchase_order", "submit_po_draft", "decide_purchase_order", "record_po_receipt"]) {
      expect(uriOf(name), name).toMatch(/^ui:\/\/stockroom-inventory\/po-card-/);
    }
    // Plain answers stay plain: no screen where a sentence is enough.
    for (const name of ["view_po_draft", "list_suppliers", "get_product_history"]) expect(uriOf(name), name).toBeUndefined();
  });

  it("serves five self-contained widget pages as MCP App resources", async () => {
    const listed = await rpc(caller, "resources/list");
    const uris = (listed.result as { resources: { uri: string }[] }).resources.map((r) => r.uri).filter((uri) => uri.startsWith(PREFIX));
    expect(uris).toHaveLength(5);
    for (const uri of uris) {
      const read = await rpc(caller, "resources/read", { uri }, uri);
      const contents = (read.result as { contents: { mimeType: string; text: string }[] }).contents;
      expect(contents[0].mimeType).toBe("text/html;profile=mcp-app");
      expect(contents[0].text).toContain("<html");
      expect(contents[0].text).not.toMatch(/<script[^>]+src=/i);
      // No company data is baked into a page: it is the same for everyone.
      expect(contents[0].text).not.toContain(caller.orgId);
    }
  });

  it("gives the reorder form what it needs and records nothing", async () => {
    const suggested = await callTool(caller, "suggest_reorders", {});
    expect(suggested.isError, suggested.content[0]?.text).toBeFalsy();
    const data = suggested.structuredContent as { currency: string; suppliers: { supplier: string; lines: { sku: string; suggested: number }[] }[] };
    expect(data.suppliers.length).toBeGreaterThan(0);
    const skus = data.suppliers.flatMap((s) => s.lines.map((l) => l.sku));
    expect(skus).toEqual(expect.arrayContaining(["RICE-5", "BOX-S"]));
    // TEA-950 is already on order (PO-0002), so it isn't suggested again.
    expect(skus).not.toContain("TEA-950");
    const draft = await callTool(caller, "view_po_draft", {});
    expect(draft.structuredContent!.lines).toEqual([]);
  });
});
