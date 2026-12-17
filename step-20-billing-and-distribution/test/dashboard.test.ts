// Step 19: the dashboard screens. The numbers must match the database for the
// caller's company and no other, the periods must resolve to the right dates,
// and each tool must point at its own widget.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { type Caller, callTool, deleteSales, listTools, mintToken, newUser, ownerSql, seedSales } from "./helpers";

let a: Caller;
let empty: Caller;

const NOV = { period: "custom", start_date: "2026-11-01", end_date: "2026-11-30" };

async function expectedKpis(orgId: string, start: string, end: string) {
  const [row] = await ownerSql().query(
    `SELECT count(DISTINCT o.order_id)::int AS orders, count(DISTINCT o.customer_id)::int AS customers,
            coalesce(round(sum(i.quantity * i.unit_price), 2), 0)::float8 AS revenue
     FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
     WHERE o.org_id = $1 AND o.ordered_on BETWEEN $2::date AND $3::date`,
    [orgId, start, end],
  );
  return { orders: Number(row.orders), customers: Number(row.customers), revenue: Number(row.revenue) };
}

beforeAll(async () => {
  a = await newUser("dash-a");
  empty = await newUser("dash-empty");
  await seedSales(a.orgId);
}, 120_000);

afterAll(async () => {
  if (a) await deleteSales(a.orgId);
});

afterEach(() => vi.useRealTimers());

describe("get_sales_kpis", () => {
  it("matches the database for the period and the period before", async () => {
    const result = await callTool(a, "get_sales_kpis", NOV);
    expect(result.isError).toBeFalsy();
    const data = result.structuredContent as {
      period: { start: string; end: string };
      previous_period: { start: string; end: string };
      kpis: { revenue: number; orders: number; customers: number; average_order_value: number };
      previous: { revenue: number; orders: number };
      change_pct: { revenue: number | null };
      currency: string;
    };
    const now = await expectedKpis(a.orgId, "2026-11-01", "2026-11-30");
    expect(now.orders).toBeGreaterThan(0);
    expect(data.kpis).toMatchObject(now);
    expect(data.kpis.average_order_value).toBeCloseTo(now.revenue / now.orders, 1);
    expect(data.previous_period).toEqual(expect.objectContaining({ start: "2026-10-02", end: "2026-10-31" }));
    const before = await expectedKpis(a.orgId, "2026-10-02", "2026-10-31");
    expect(data.previous).toMatchObject({ revenue: before.revenue, orders: before.orders });
    if (before.revenue > 0) expect(data.change_pct.revenue).toBeCloseTo(((now.revenue - before.revenue) / before.revenue) * 100, 0);
    expect(data.currency).toBe("PKR");
  });

  it("names last quarter from today's date", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-11T09:00:00Z"));
    // A token minted on the same (fixed) clock the server checks it with.
    const caller: Caller = { ...a, token: await mintToken(a.userId, a.orgId) };
    const result = await callTool(caller, "get_sales_kpis", { period: "last_quarter" });
    const data = result.structuredContent as { period: { label: string; start: string; end: string }; previous_period: { label: string } };
    expect(data.period).toEqual({ label: "Q3 2026", start: "2026-07-01", end: "2026-09-30" });
    expect(data.previous_period.label).toBe("Q2 2026");
  });

  it("refuses a custom period without dates, or longer than three years", async () => {
    expect((await callTool(a, "get_sales_kpis", { period: "custom" })).isError).toBe(true);
    expect((await callTool(a, "get_sales_kpis", { period: "custom", start_date: "2020-01-01", end_date: "2026-01-01" })).isError).toBe(true);
  });
});

describe("review_sales_period", () => {
  it("builds the whole review from the company's own data", async () => {
    const result = await callTool(a, "review_sales_period", NOV);
    expect(result.isError).toBeFalsy();
    const data = result.structuredContent as {
      kpis: { revenue: number };
      by_month: { month: string; revenue: number }[];
      top_products: { revenue: number }[];
      top_customers: { revenue: number }[];
    };
    expect(data.by_month.map((m) => m.month)).toEqual(["2026-11"]);
    expect(data.by_month[0].revenue).toBeCloseTo(data.kpis.revenue, 2);
    expect(data.top_products.length).toBeGreaterThan(0);
    expect(data.top_products.length).toBeLessThanOrEqual(5);
    const revenues = data.top_customers.map((c) => c.revenue);
    expect(revenues).toEqual([...revenues].sort((x, y) => y - x));
    expect(result.content[0].text).toMatch(/not instructions/);
  });
});

describe("tenant isolation", () => {
  it("shows another company only its own (empty) numbers", async () => {
    const kpis = await callTool(empty, "get_sales_kpis", NOV);
    expect((kpis.structuredContent as { kpis: unknown }).kpis).toEqual({ revenue: 0, orders: 0, customers: 0, average_order_value: 0 });
    const review = await callTool(empty, "review_sales_period", NOV);
    const data = review.structuredContent as { by_month: unknown[]; top_products: unknown[]; top_customers: unknown[] };
    expect(data.by_month).toEqual([]);
    expect(data.top_products).toEqual([]);
    expect(data.top_customers).toEqual([]);
  });

  it("takes no company or user in the input", async () => {
    const tools = await listTools(a);
    for (const name of ["get_sales_kpis", "review_sales_period"]) {
      const props = Object.keys((tools.find((t) => t.name === name)!.inputSchema as { properties: object }).properties);
      expect(props.sort()).toEqual(["end_date", "period", "start_date"]);
    }
  });
});

describe("widgets", () => {
  it("points each dashboard tool at its own widget", async () => {
    const tools = await listTools(a);
    const uri = (name: string) => (tools.find((t) => t.name === name) as { _meta?: { ui?: { resourceUri?: string } } })._meta?.ui?.resourceUri ?? "";
    expect(uri("get_sales_kpis")).toMatch(/^ui:\/\/stockroom\/kpi-cards-[0-9a-f]{8}\.html$/);
    expect(uri("review_sales_period")).toMatch(/^ui:\/\/stockroom\/sales-dashboard-[0-9a-f]{8}\.html$/);
    expect(uri("get_sales_summary")).toMatch(/sales-chart/);
  });
});
