import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { callTool, listTools, newUser, rpc, seedSales, deleteSales, type Caller } from "./helpers";

let caller: Caller;

beforeAll(async () => {
  caller = await newUser("widgets");
  await seedSales(caller.orgId);
});

describe("MCP Apps widgets", () => {
  it("links the order and sales tools to their UI resources", async () => {
    const tools = await listTools(caller) as unknown as { name: string; _meta?: { ui?: { resourceUri?: string } } }[];
    expect(tools.find((tool) => tool.name === "list_orders")?._meta?.ui?.resourceUri).toMatch(/^ui:\/\/stockroom\/orders-table-/);
    expect(tools.find((tool) => tool.name === "get_sales_summary")?._meta?.ui?.resourceUri).toMatch(/^ui:\/\/stockroom\/sales-chart-/);
    expect(tools.find((tool) => tool.name === "prepare_order")?._meta?.ui?.resourceUri).toMatch(/^ui:\/\/stockroom\/order-form-/);
  });

  it("serves self-contained widget pages as MCP App resources", async () => {
    const listed = await rpc(caller, "resources/list");
    const resources = (listed.result as { resources: { uri: string }[] }).resources;
    for (const uri of resources.filter((resource) => resource.uri.startsWith("ui://stockroom/")).map((resource) => resource.uri)) {
      const read = await rpc(caller, "resources/read", { uri }, uri);
      const contents = (read.result as { contents: { mimeType: string; text: string }[] }).contents;
      expect(contents[0].mimeType).toBe("text/html;profile=mcp-app");
      expect(contents[0].text).toContain("<html");
      expect(contents[0].text).not.toMatch(/<script[^>]+src=/i);
    }
    expect(resources.filter((resource) => resource.uri.startsWith("ui://stockroom/"))).toHaveLength(7); // step 14: task-status; step 19: kpi-cards, sales-dashboard; step 20: plan-usage
  });

  it("prepares company-scoped choices without recording an order", async () => {
    const before = await callTool(caller, "list_orders", { limit: 1 });
    const prepared = await callTool(caller, "prepare_order", {});
    expect(prepared.isError).toBeFalsy();
    const data = prepared.structuredContent as { customers: unknown[]; products: unknown[]; truncated: boolean; draft: { items: unknown[] } };
    expect(data.customers.length).toBeGreaterThan(0);
    expect(data.products.length).toBeGreaterThan(0);
    expect(data.draft.items).toEqual([]);
    const after = await callTool(caller, "list_orders", { limit: 1 });
    expect((after.structuredContent as { matching_orders: number }).matching_orders)
      .toBe((before.structuredContent as { matching_orders: number }).matching_orders);
  });
});

afterAll(async () => {
  if (caller) await deleteSales(caller.orgId);
});
