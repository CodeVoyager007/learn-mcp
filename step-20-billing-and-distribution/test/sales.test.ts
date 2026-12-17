// The sales tools, end to end through /mcp, against a real Neon branch.
import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forTenant, type SalesDb, TenantQueryError } from "../src/sales-db";
import { QUESTION_NAMES, QUESTIONS } from "../src/sales-questions";
import { type Caller, callTool, deleteSales, listTools, newUser, seedSales } from "./helpers";

let alice: Caller;
let orders = 0;

beforeAll(async () => {
  alice = await newUser("alice");
  orders = await seedSales(alice.orgId);
});

afterAll(async () => {
  await deleteSales(alice.orgId);
});

type Rows = Record<string, unknown>[];

async function ask(question: string, extra: Record<string, unknown> = {}) {
  const result = await callTool(alice, "answer_business_question", { question, ...extra });
  expect(result.isError, result.content[0]?.text).toBeFalsy();
  return result.structuredContent!.rows as Rows;
}

describe("tool definitions", () => {
  it("offers the sales, order, company and draft tools, each with the right annotations", async () => {
    const tools = await listTools(alice);
    // Step 7 adds the company tools; their annotations are checked below.
    // Step 8 adds find_products and search_sales_policy, both read-only.
    const COMPANY_WRITES: Record<string, Record<string, boolean>> = {
      update_company_settings: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      invite_member: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      remove_member: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
      update_company_playbook: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      // Step 11: the draft tools write to the user's own Durable Object;
      // only submit_draft reaches Neon, and it never records a draft twice.
      add_to_draft: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      clear_draft: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
      submit_draft: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      // Step 12: queues an import; each run creates new orders.
      bulk_import_orders: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      // Step 13: starts a Workflow run; approving twice changes nothing.
      start_sales_report: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      approve_report: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      // Step 14: the same report as a task.
      generate_sales_report: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      answer_report_size: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      // Step 20: records a Stripe Checkout session; the plan changes only
      // when Stripe's webhook says so.
      upgrade_plan: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    };
    expect(tools.map((t) => t.name).sort()).toEqual([
      "add_to_draft",
      "answer_business_question",
      "answer_report_size",
      "approve_report",
      "bulk_import_orders",
      "clear_draft",
      "compare_designs",
      "create_order",
      "describe_schema",
      "find_products",
      "generate_sales_report",
      "get_company_settings",
      "get_import_status",
      "get_my_plan",
      "get_report_status",
      "get_sales_kpis",
      "get_sales_summary",
      "invite_member",
      "list_audit_log",
      "list_company_members",
      "list_my_companies",
      "list_orders",
      "list_recent_events",
      "prepare_order",
      "remove_member",
      "review_sales_period",
      "search_sales_policy",
      "start_sales_report",
      "submit_draft",
      "update_company_playbook",
      "update_company_settings",
      "upgrade_plan",
      "view_draft",
    ]);
    for (const tool of tools) {
      if (tool.name === "create_order") {
        expect(tool.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false });
      } else if (COMPANY_WRITES[tool.name]) {
        expect(tool.annotations, tool.name).toMatchObject(COMPANY_WRITES[tool.name]);
      } else {
        expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
      }
    }
  });

  it("offers questions and comparisons as enums, never free SQL", async () => {
    const tools = await listTools(alice);
    const answer = tools.find((t) => t.name === "answer_business_question")!;
    const props = answer.inputSchema.properties as Record<string, { enum?: string[] }>;
    expect(props.question.enum).toEqual([...QUESTION_NAMES]);
    expect(Object.keys(props).sort()).toEqual(["end_date", "limit", "question", "start_date"]);
  });
});

describe("describe_schema", () => {
  it("describes the five 3NF tables with this company's row counts", async () => {
    const result = await callTool(alice, "describe_schema", {});
    expect(result.isError).toBeFalsy();
    const tables = result.structuredContent!.tables as {
      name: string;
      rows: number;
      columns: { name: string }[];
      constraints: { kind: string; definition: string }[];
    }[];
    expect(tables.map((t) => t.name)).toEqual(["customers", "categories", "products", "orders", "order_items"]);
    const byName = Object.fromEntries(tables.map((t) => [t.name, t]));
    expect(byName.orders.rows).toBe(orders);
    expect(byName.customers.rows).toBe(13);
    expect(byName.categories.rows).toBe(5);
    // The company is part of every key.
    expect(byName.order_items.constraints).toContainEqual({
      kind: "foreign key",
      definition: "FOREIGN KEY (org_id, order_id) REFERENCES orders(org_id, order_id) ON DELETE CASCADE",
    });
    expect(byName.customers.constraints).toContainEqual({ kind: "primary key", definition: "PRIMARY KEY (org_id, customer_id)" });
    expect(byName.order_items.columns.map((c) => c.name)).toContain("unit_price");
  });
});

describe("answer_business_question", () => {
  it.each(QUESTION_NAMES)("answers %s with fixed SQL", async (question) => {
    const rows = await ask(question);
    // Every demo question has an answer except products_not_sold over all time.
    if (question !== "products_not_sold") expect(rows.length).toBeGreaterThan(0);
  });

  it("agrees with itself: monthly revenue adds up to the overall total", async () => {
    const months = await ask("monthly_revenue");
    const [overall] = await ask("average_order_value");
    const sum = months.reduce((total, m) => total + Number(m.revenue), 0);
    expect(sum).toBeCloseTo(Number(overall.revenue), 2);
    expect(months.reduce((total, m) => total + Number(m.orders), 0)).toBe(orders);
    expect(overall.orders).toBe(orders);
  });

  it("puts the answer rows in the text, for clients that only read text", async () => {
    const result = await callTool(alice, "answer_business_question", {
      question: "top_customers",
      start_date: "2026-11-01",
      end_date: "2026-11-30",
      limit: 3,
    });
    expect(result.content[0].text).toContain("Karachi Foods");
    expect(result.content[0].text).toContain("112392");
  });

  it("filters by date range", async () => {
    const march = await ask("monthly_revenue", { start_date: "2026-03-01", end_date: "2026-03-31" });
    expect(march.map((m) => m.month)).toEqual(["2026-03"]);
  });

  it("respects the limit on ranked lists", async () => {
    expect(await ask("top_customers", { limit: 3 })).toHaveLength(3);
  });

  it("finds the customer who stopped ordering", async () => {
    const lapsed = await ask("lapsed_customers");
    expect(lapsed.map((c) => c.customer)).toContain("Hyderabad Bazaar");
  });

  it("shows products sold at more than one price, next to today's list price", async () => {
    const changes = await ask("price_changes", { limit: 50 });
    const rice = changes.find((p) => p.sku === "RICE-5")!;
    expect(rice.list_price_now).toBe(2690);
    expect(Number(rice.lowest_sale_price)).toBeLessThan(2690);
  });

  it("rejects a start date after the end date, and unknown questions", async () => {
    const backwards = await callTool(alice, "answer_business_question", {
      question: "monthly_revenue",
      start_date: "2026-05-01",
      end_date: "2026-04-01",
    });
    expect(backwards.isError).toBe(true);
    const unknown = await callTool(alice, "answer_business_question", { question: "SELECT * FROM customers" });
    expect(unknown.isError).toBe(true);
    const badDate = await callTool(alice, "answer_business_question", { question: "monthly_revenue", start_date: "last month" });
    expect(badDate.isError).toBe(true);
  });
});

describe("compare_designs", () => {
  async function compare(comparison: string) {
    const result = await callTool(alice, "compare_designs", { comparison });
    expect(result.isError, result.content[0]?.text).toBeFalsy();
    return result.structuredContent as { flat: Rows; normalized: Rows; anomalies: string[] };
  }

  it("shows the spreadsheet giving Karachi Foods two cities, and 3NF one", async () => {
    const { flat, normalized, anomalies } = await compare("customer_cities");
    expect(flat).toContainEqual(expect.objectContaining({ email: "orders@karachifoods.pk", cities: ["Hyderabad", "Karachi"] }));
    expect(normalized).toContainEqual({ name: "Karachi Foods", email: "orders@karachifoods.pk", city: "Hyderabad" });
    expect(anomalies.join(" ")).toContain("orders@karachifoods.pk");
  });

  it("shows two spellings of one customer and one SKU with two names", async () => {
    expect((await compare("customer_names")).anomalies.join(" ")).toContain("Lahore Mart Pvt Ltd");
    const products = await compare("product_names");
    expect(products.anomalies.join(" ")).toContain("Basmati Rice 5 kg");
    expect(products.anomalies.join(" ")).toContain("packed into one cell");
  });

  it("shows Spices with two tax rates in the sheet and one in 3NF", async () => {
    const { normalized, anomalies } = await compare("category_tax_rates");
    expect(anomalies.join(" ")).toContain("Spices");
    expect(normalized).toContainEqual({ category: "Spices", tax_rate: 0.1 });
  });

  it("shows revenue the spreadsheet can't sum", async () => {
    const { anomalies } = await compare("total_revenue");
    expect(anomalies).toHaveLength(1);
    expect(anomalies[0]).toMatch(/6 spreadsheet row/);
  });
});

describe("the database layer", () => {
  const run = <T>(fn: (db: SalesDb) => Promise<T>, write = false) =>
    forTenant(env.HYPERDRIVE.connectionString, { userId: "u", orgId: alice.orgId, role: "member", tier: "shared", dbBinding: null, requestId: "r" }, fn, { write });

  it("puts the company filter in every question's SQL", () => {
    for (const name of QUESTION_NAMES) expect(QUESTIONS[name].sql).toMatch(/\borg_id = \$1\b/);
  });

  it("refuses a query that doesn't filter on the company", async () => {
    await expect(run((db) => db.query("SELECT count(*) FROM customers"))).rejects.toBeInstanceOf(TenantQueryError);
    await expect(run((db) => db.catalog("SELECT * FROM customers"))).rejects.toBeInstanceOf(TenantQueryError);
  });

  it("runs reads read-only, so even our own SQL can't write outside create_order", async () => {
    await expect(
      run((db) => db.query("INSERT INTO categories (org_id, name, tax_rate) SELECT org_id, 'Nope', 0 FROM categories WHERE org_id = $1 LIMIT 1")),
    ).rejects.toThrow(/read-only/);
    const [row] = await run((db) => db.query("SELECT count(*)::int AS n FROM categories WHERE org_id = $1 AND name = 'Nope'"));
    expect(row.n).toBe(0);
  });
});
