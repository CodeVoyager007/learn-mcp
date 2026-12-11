// list_orders, get_sales_summary and create_order, end to end through /mcp,
// as the connector role through the HYPERDRIVE binding.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Caller, callTool, deleteSales, newUser, ownerSql, seedSales } from "./helpers";

let alice: Caller;
let orders = 0;
let karachiFoods = 0; // a customer id in Alice's company

beforeAll(async () => {
  alice = await newUser("alice");
  orders = await seedSales(alice.orgId);
  const [row] = await ownerSql().query("SELECT customer_id FROM customers WHERE org_id = $1 AND name = 'Karachi Foods'", [alice.orgId]);
  karachiFoods = Number(row.customer_id);
});

afterAll(async () => {
  await deleteSales(alice.orgId);
});

interface OrderRow {
  order_id: number;
  order_no: string;
  ordered_on: string;
  customer: string;
  total: number;
}
interface Page {
  orders: OrderRow[];
  matching_orders: number;
  next_cursor: string | null;
}

async function list(args: Record<string, unknown> = {}): Promise<Page> {
  const result = await callTool(alice, "list_orders", args);
  expect(result.isError, result.content[0]?.text).toBeFalsy();
  return result.structuredContent as unknown as Page;
}

describe("list_orders", () => {
  it("returns one page, newest first, with a cursor and the total that match", async () => {
    const page = await list();
    expect(page.orders).toHaveLength(20);
    expect(page.matching_orders).toBe(orders);
    expect(page.next_cursor).toBeTruthy();
    const dates = page.orders.map((o) => o.ordered_on);
    expect([...dates].sort().reverse()).toEqual(dates);
    expect(dates[0]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("pages through every order exactly once", async () => {
    const seen: number[] = [];
    let cursor: string | null = null;
    do {
      const page: Page = await list({ limit: 50, ...(cursor && { cursor }) });
      seen.push(...page.orders.map((o) => o.order_id));
      cursor = page.next_cursor;
    } while (cursor);
    expect(seen).toHaveLength(orders);
    expect(new Set(seen).size).toBe(orders);
  });

  it("filters by customer, product and date range", async () => {
    const karachi = await list({ customer: "karachi", limit: 50 });
    expect(karachi.orders.length).toBeGreaterThan(0);
    expect(new Set(karachi.orders.map((o) => o.customer))).toEqual(new Set(["Karachi Foods"]));

    const march = await list({ start_date: "2026-03-01", end_date: "2026-03-31", limit: 50 });
    expect(march.orders.every((o) => o.ordered_on.startsWith("2026-03"))).toBe(true);

    const rice = await list({ product_sku: "rice-5", limit: 5 });
    expect(rice.matching_orders).toBeGreaterThan(0);
    expect(rice.matching_orders).toBeLessThan(orders);
  });

  it("treats % in the customer filter as text, not a wildcard", async () => {
    expect((await list({ customer: "%" })).matching_orders).toBe(0);
  });

  it("puts the rows in the text, and refuses a cursor it didn't make", async () => {
    const result = await callTool(alice, "list_orders", { limit: 2 });
    expect(result.content[0].text).toContain((result.structuredContent as unknown as Page).orders[0].order_no);
    const bad = await callTool(alice, "list_orders", { cursor: "not-a-cursor" });
    expect(bad.isError).toBe(true);
    expect(bad.content[0].text).toMatch(/without a cursor/);
  });
});

describe("get_sales_summary", () => {
  it("adds the months up to the overall total", async () => {
    const result = await callTool(alice, "get_sales_summary", { group_by: "month" });
    expect(result.isError).toBeFalsy();
    const { totals, rows } = result.structuredContent as { totals: { orders: number; revenue: number }; rows: { revenue: number }[] };
    expect(totals.orders).toBe(orders);
    expect(rows.reduce((sum, r) => sum + r.revenue, 0)).toBeCloseTo(totals.revenue, 2);
  });

  it("returns the top products and customers, limited", async () => {
    const products = await callTool(alice, "get_sales_summary", { group_by: "product", limit: 3 });
    expect((products.structuredContent!.rows as unknown[]).length).toBe(3);
    const customers = await callTool(alice, "get_sales_summary", { group_by: "customer", start_date: "2026-11-01", end_date: "2026-11-30" });
    expect(customers.content[0].text).toContain("Karachi Foods");
  });
});

describe("create_order", () => {
  async function count(): Promise<number> {
    const [row] = await ownerSql().query("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [alice.orgId]);
    return row.n;
  }

  it("saves the order and its lines at today's list price, with the next order number", async () => {
    const result = await callTool(alice, "create_order", {
      customer_id: karachiFoods,
      items: [
        { sku: "RICE-5", quantity: 3 },
        { sku: "oil-5", quantity: 2 },
      ],
    });
    expect(result.isError, result.content[0]?.text).toBeFalsy();
    const order = result.structuredContent as { order_id: number; order_no: string; total: number; lines: { sku: string; unit_price: number }[] };
    expect(order.order_no).toBe("SO-1196");
    const [rice] = await ownerSql().query("SELECT list_price::float8 AS p FROM products WHERE org_id = $1 AND sku = 'RICE-5'", [alice.orgId]);
    expect(order.lines.find((l) => l.sku === "RICE-5")!.unit_price).toBe(rice.p);

    const saved = await ownerSql().query(
      "SELECT quantity, unit_price::float8 AS unit_price FROM order_items WHERE org_id = $1 AND order_id = $2",
      [alice.orgId, order.order_id],
    );
    expect(saved).toHaveLength(2);
    expect(saved.reduce((s, l) => s + l.quantity * l.unit_price, 0)).toBeCloseTo(order.total, 2);
    // It is the newest order now.
    expect((await list({ limit: 1 })).orders[0].order_no).toBe("SO-1196");
  });

  it("saves nothing when any line is wrong, and says what to fix", async () => {
    const before = await count();
    const unknown = await callTool(alice, "create_order", {
      customer_id: karachiFoods,
      items: [
        { sku: "RICE-5", quantity: 1 },
        { sku: "NOPE-1", quantity: 1 },
      ],
    });
    expect(unknown.isError).toBe(true);
    expect(unknown.content[0].text).toContain("Unknown SKU: NOPE-1");

    const twice = await callTool(alice, "create_order", {
      customer_id: karachiFoods,
      items: [
        { sku: "RICE-5", quantity: 1 },
        { sku: "rice-5", quantity: 2 },
      ],
    });
    expect(twice.isError).toBe(true);
    const future = await callTool(alice, "create_order", { customer_id: karachiFoods, items: [{ sku: "RICE-5", quantity: 1 }], ordered_on: "2099-01-01" });
    expect(future.isError).toBe(true);
    const zero = await callTool(alice, "create_order", { customer_id: karachiFoods, items: [{ sku: "RICE-5", quantity: 0 }] });
    expect(zero.isError).toBe(true);
    expect(await count()).toBe(before);
  });

  it("gives every one of five simultaneous orders its own number", async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, () => callTool(alice, "create_order", { customer_id: karachiFoods, items: [{ sku: "ATTA-10", quantity: 1 }] })),
    );
    for (const r of results) expect(r.isError, r.content[0]?.text).toBeFalsy();
    const numbers = results.map((r) => (r.structuredContent as { order_no: string }).order_no);
    expect(new Set(numbers).size).toBe(5);
  });
});
