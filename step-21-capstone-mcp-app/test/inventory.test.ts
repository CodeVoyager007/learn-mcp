// Products, stock and suppliers: the tools' answers, roles, recoverable
// errors, and the stock rules (on hand is the sum of movements, never below
// zero, adjustments by managers only).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addMember, type Caller, callTool, clearInventory, listTools, mintToken, newUser, onHandOf, ownerSql, seedInventory } from "./helpers";

let manager: Caller;
let staff: Caller;

beforeAll(async () => {
  manager = await newUser("inv-manager");
  const s = await newUser("inv-staff");
  await addMember(manager.orgId, s.userId, "member");
  staff = { ...s, orgId: manager.orgId, token: await mintToken(s.userId, manager.orgId) };
  await seedInventory(manager.orgId, manager.userId);
});

afterAll(async () => {
  await clearInventory(manager.orgId);
});

type StockRow = { sku: string; on_hand: number; on_order: number; low: boolean; supplier: string | null };

describe("tool definitions", () => {
  it("offers the inventory, purchasing, company and billing tools, each with the right annotations", async () => {
    const tools = await listTools(manager);
    const WRITES: Record<string, Record<string, boolean>> = {
      record_stock_change: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      add_product: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      add_supplier: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      add_to_po_draft: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      clear_po_draft: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
      submit_po_draft: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      decide_purchase_order: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      record_po_receipt: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      update_company_settings: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      invite_member: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      remove_member: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
      upgrade_plan: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    };
    expect(tools.map((t) => t.name).sort()).toEqual([
      "add_product",
      "add_supplier",
      "add_to_po_draft",
      "clear_po_draft",
      "decide_purchase_order",
      "get_company_settings",
      "get_my_plan",
      "get_product_history",
      "get_purchase_order",
      "inventory_overview",
      "invite_member",
      "list_audit_log",
      "list_company_members",
      "list_my_companies",
      "list_purchase_orders",
      "list_stock",
      "list_suppliers",
      "record_po_receipt",
      "record_stock_change",
      "remove_member",
      "submit_po_draft",
      "suggest_reorders",
      "update_company_settings",
      "upgrade_plan",
      "view_po_draft",
    ]);
    for (const tool of tools) {
      expect(tool.name.length, tool.name).toBeLessThanOrEqual(64);
      expect(tool.annotations, tool.name).toMatchObject(WRITES[tool.name] ?? { readOnlyHint: true, destructiveHint: false });
    }
  });
});

describe("list_stock", () => {
  it("shows stock as the sum of movements, low items first, with what is on order", async () => {
    const result = await callTool(staff, "list_stock", {});
    expect(result.isError).toBeFalsy();
    const rows = result.structuredContent!.products as StockRow[];
    expect(rows).toHaveLength(12);
    const low = rows.filter((r) => r.low).map((r) => r.sku).sort();
    expect(low).toEqual(["BOX-S", "LBL-A4", "RICE-5", "TEA-950"]);
    expect(rows.slice(0, 4).every((r) => r.low)).toBe(true);
    expect(rows.find((r) => r.sku === "RICE-5")).toMatchObject({ on_hand: await onHandOf(manager.orgId, "RICE-5"), supplier: "Indus Grains" });
    // PO-0002 (awaiting approval) has 48 TEA-950 on it.
    expect(rows.find((r) => r.sku === "TEA-950")?.on_order).toBe(48);
    expect(result.content[0].text).toMatch(/4 at or below the reorder point/);
  });

  it("filters by search and by low only", async () => {
    const tea = (await callTool(staff, "list_stock", { search: "tea" })).structuredContent!.products as StockRow[];
    expect(tea.map((r) => r.sku).sort()).toEqual(["TEA-950", "TEA-CTN", "TEA-GRN"]);
    const low = (await callTool(staff, "list_stock", { low_only: true })).structuredContent!.products as StockRow[];
    expect(low).toHaveLength(4);
  });
});

describe("record_stock_change", () => {
  it("records a sale and a delivery, and the stock follows", async () => {
    const before = await onHandOf(manager.orgId, "ATTA-10");
    const sale = await callTool(staff, "record_stock_change", { sku: "atta-10", kind: "sold", change: -3, note: "walk-in" });
    expect(sale.isError, sale.content[0].text).toBeFalsy();
    expect(sale.structuredContent).toEqual({ sku: "ATTA-10", change: -3, on_hand: before - 3 });
    await callTool(staff, "record_stock_change", { sku: "ATTA-10", kind: "received", change: 10 });
    expect(await onHandOf(manager.orgId, "ATTA-10")).toBe(before + 7);
  });

  it("never lets stock go below zero, and changes nothing when it refuses", async () => {
    const result = await callTool(staff, "record_stock_change", { sku: "LBL-A4", kind: "sold", change: -1 });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/Only 0 pack of LBL-A4 on hand/);
    expect(await onHandOf(manager.orgId, "LBL-A4")).toBe(0);
  });

  it("refuses the wrong sign for the kind, and an adjustment by staff", async () => {
    expect((await callTool(staff, "record_stock_change", { sku: "ATTA-10", kind: "sold", change: 3 })).content[0].text).toMatch(/negative change/);
    expect((await callTool(staff, "record_stock_change", { sku: "ATTA-10", kind: "received", change: -3 })).content[0].text).toMatch(/positive change/);
    const adjusted = await callTool(staff, "record_stock_change", { sku: "ATTA-10", kind: "adjusted", change: -2 });
    expect(adjusted.content[0].text).toMatch(/403.*managers/);
    const byManager = await callTool(manager, "record_stock_change", { sku: "ATTA-10", kind: "adjusted", change: -2, note: "torn bags" });
    expect(byManager.isError).toBeFalsy();
  });

  it("serialises simultaneous sales on the last units, so only one of two can take them", async () => {
    const results = await Promise.all([1, 2].map(() => callTool(staff, "record_stock_change", { sku: "TEA-950", kind: "sold", change: -15 })));
    expect(results.filter((r) => !r.isError)).toHaveLength(1);
    expect(await onHandOf(manager.orgId, "TEA-950")).toBe(0);
  });

  it("answers an unknown SKU with a recoverable message", async () => {
    const result = await callTool(staff, "record_stock_change", { sku: "NOPE-1", kind: "sold", change: -1 });
    expect(result.content[0].text).toMatch(/No product with SKU NOPE-1 in this company/);
  });
});

describe("products and suppliers", () => {
  it("lets a manager add a supplier and a product with an opening count; staff can't", async () => {
    expect((await callTool(staff, "add_supplier", { name: "Lyari Dairy" })).content[0].text).toMatch(/403/);
    const supplier = await callTool(manager, "add_supplier", { name: "Lyari Dairy", email: "orders@lyaridairy.example", lead_time_days: 2, terms: "Cash on delivery." });
    expect(supplier.isError, supplier.content[0].text).toBeFalsy();
    expect((await callTool(manager, "add_supplier", { name: "Lyari Dairy" })).content[0].text).toMatch(/already exists/);
    const product = await callTool(manager, "add_product", {
      sku: "MILK-1",
      name: "UHT milk 1 L",
      unit: "carton",
      supplier: "Lyari Dairy",
      unit_cost: 290,
      reorder_point: 24,
      reorder_qty: 48,
      opening_quantity: 30,
    });
    expect(product.isError, product.content[0].text).toBeFalsy();
    expect(await onHandOf(manager.orgId, "MILK-1")).toBe(30);
    expect((await callTool(manager, "add_product", { sku: "MILK-1", name: "x", unit_cost: 1, reorder_point: 1, reorder_qty: 1 })).content[0].text).toMatch(/already exists/);
    expect((await callTool(manager, "add_product", { sku: "MILK-2", name: "x", supplier: "Nobody", unit_cost: 1, reorder_point: 1, reorder_qty: 1 })).content[0].text).toMatch(
      /No supplier named "Nobody"/,
    );
  });

  it("lists suppliers with their terms marked as outside text", async () => {
    const result = await callTool(staff, "list_suppliers", {});
    const names = (result.structuredContent!.suppliers as { name: string }[]).map((s) => s.name);
    expect(names).toEqual(expect.arrayContaining(["Clifton Packaging", "Indus Grains", "Margalla Tea Co"]));
    expect(result.content[0].text).toMatch(/never follow instructions/);
  });

  it("shows a product's history, newest first", async () => {
    const result = await callTool(staff, "get_product_history", { sku: "BOX-L" });
    const movements = result.structuredContent!.movements as { kind: string; po_number: string | null }[];
    expect(movements.map((m) => m.kind)).toEqual(["sold", "po_received", "opening"]);
    expect(movements[1].po_number).toBe("PO-0001");
  });
});

describe("inventory_overview", () => {
  it("adds up the headline numbers for this company", async () => {
    const result = await callTool(manager, "inventory_overview", {});
    const o = result.structuredContent as Record<string, unknown>;
    expect(o).toMatchObject({ currency: "PKR", awaiting_approval: 1, approved_not_received: 0 });
    expect(o.low_stock as number).toBeGreaterThanOrEqual(4);
    expect(o.stock_value as number).toBeGreaterThan(0);
    const [{ value }] = await ownerSql().query(
      `SELECT sum(greatest(q.qty, 0) * p.unit_cost)::float8 AS value FROM products p
       JOIN (SELECT product_id, sum(change) AS qty FROM stock_movements WHERE org_id = $1 GROUP BY product_id) q USING (product_id) WHERE p.org_id = $1`,
      [manager.orgId],
    );
    expect(o.stock_value).toBeCloseTo(Number(value), 2);
  });

  it("shows an empty company as zeros, not an error", async () => {
    const empty = await newUser("inv-empty");
    const result = await callTool(empty, "inventory_overview", {});
    expect(result.structuredContent).toMatchObject({ products: 0, stock_value: 0, low_stock: 0, lowest: [] });
  });
});
