import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import type { ForTenant, Row, SalesDb } from "./sales-db";
import { recordOrderEvents } from "./events";
import { QUESTIONS } from "./sales-questions";
import { databaseError, toolError } from "./tool-result";
import { widget } from "./widgets";

// The production data tools: a paginated list, a summary, and one write.
// Each one runs inside forTenant(), so the company comes from the verified
// token and row-level security filters every row. Results are small on
// purpose: a page of orders or a handful of totals, never a whole table.

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

const PAGE_MAX = 50;
const isoDate = z.iso.date();

// ---------------------------------------------------------------------------
// Cursors. A cursor is the (date, id) of the last order on the page, so the
// next page starts right after it ("keyset" pagination). Unlike OFFSET it
// stays correct when new orders arrive between pages, and stays fast deep in
// the list. It carries no company: row-level security decides whose rows a
// cursor can reach, so a cursor pasted from another company finds nothing.

const Cursor = z.object({ d: isoDate, id: z.number().int().positive() });
type Cursor = z.infer<typeof Cursor>;

function encodeCursor(cursor: Cursor): string {
  return btoa(JSON.stringify(cursor)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeCursor(text: string): Cursor | null {
  try {
    return Cursor.parse(JSON.parse(atob(text.replace(/-/g, "+").replace(/_/g, "/"))));
  } catch {
    return null;
  }
}

// A user's search text goes into ILIKE as data, but % and _ would still act
// as wildcards inside it, so escape them.
const likeText = (text: string) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

// The filters list_orders shares between its page query and its count.
// $2/$3 date range, $4 customer text, $5 product SKU.
const ORDER_FILTERS = `
  o.org_id = $1
  AND ($2::date IS NULL OR o.ordered_on >= $2::date)
  AND ($3::date IS NULL OR o.ordered_on <= $3::date)
  AND ($4::text IS NULL OR cu.name ILIKE $4 OR cu.email ILIKE $4)
  AND ($5::text IS NULL OR EXISTS (
        SELECT 1 FROM order_items AS fi
        JOIN products AS fp ON fp.org_id = fi.org_id AND fp.product_id = fi.product_id
        WHERE fi.org_id = o.org_id AND fi.order_id = o.order_id AND fp.sku = $5))`;

const ORDER_PAGE = `
  SELECT o.order_id, o.order_no, o.ordered_on, o.customer_id, cu.name AS customer, cu.city,
         count(*)::int AS lines,
         sum(i.quantity)::int AS units,
         round(sum(i.quantity * i.unit_price), 2)::float8 AS total
  FROM orders AS o
  JOIN customers AS cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
  JOIN order_items AS i ON i.org_id = o.org_id AND i.order_id = o.order_id
  WHERE ${ORDER_FILTERS}
    AND ($6::date IS NULL OR (o.ordered_on, o.order_id) < ($6::date, $7::bigint))
  GROUP BY o.org_id, o.order_id, cu.org_id, cu.customer_id
  ORDER BY o.ordered_on DESC, o.order_id DESC
  LIMIT $8`;

const ORDER_COUNT = `
  SELECT count(*)::int AS n
  FROM orders AS o
  JOIN customers AS cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
  WHERE ${ORDER_FILTERS}`;

// ---------------------------------------------------------------------------
// get_sales_summary reuses the reviewed queries behind answer_business_question.

const GROUPS = {
  month: QUESTIONS.monthly_revenue,
  product: QUESTIONS.top_products,
  customer: QUESTIONS.top_customers,
} as const;
const GROUP_NAMES = ["month", "product", "customer"] as const;

// ---------------------------------------------------------------------------
// create_order. The order number is the company's next SO-number. Two
// orders created at the same moment would pick the same one, so the
// transaction first takes the company's lock (db.lockCompany), which makes
// them wait their turn. The UNIQUE (org_id, order_no) key is the backstop.

// Step 11: $4 is the draft the order came from (submit_draft), or null.
const INSERT_ORDER = `
  INSERT INTO orders (org_id, order_no, customer_id, ordered_on, draft_id)
  VALUES (
    $1,
    'SO-' || (SELECT coalesce(max(substring(order_no FROM '^SO-([0-9]+)$')::int), 1000) + 1
              FROM orders WHERE org_id = $1),
    $2,
    coalesce($3::date, current_date),
    $4::uuid)
  RETURNING order_id, order_no, ordered_on`;

// Step 11: the order already saved for a draft, if any, with its lines.
const ORDER_FOR_DRAFT = `
  SELECT o.order_id, o.order_no, o.ordered_on, o.customer_id, cu.name AS customer
  FROM orders AS o
  JOIN customers AS cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
  WHERE o.org_id = $1 AND o.draft_id = $2::uuid`;

const ORDER_LINES = `
  SELECT p.sku, p.name, i.quantity, i.unit_price::float8 AS unit_price
  FROM order_items AS i
  JOIN products AS p ON p.org_id = i.org_id AND p.product_id = i.product_id
  WHERE i.org_id = $1 AND i.order_id = $2
  ORDER BY p.sku`;

// Copies today's list price into unit_price: the line keeps the price it
// sold at, even when the catalog price changes later (the step 5 design).
const INSERT_LINES = `
  INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
  SELECT $1, $2, p.product_id, x.quantity, p.list_price
  FROM unnest($3::text[], $4::int[]) AS x(sku, quantity)
  JOIN products AS p ON p.org_id = $1 AND p.sku = x.sku
  RETURNING product_id`;

// Every query these tools run, so a test can check each one filters on the company.
export const ORDER_SQL = { ORDER_PAGE, ORDER_COUNT, INSERT_ORDER, INSERT_LINES, ORDER_FOR_DRAFT, ORDER_LINES };

const UNIQUE_VIOLATION = "23505";

export class OrderInputError extends Error {}

export interface OrderInput {
  customer_id: number;
  items: { sku: string; quantity: number }[];
  ordered_on?: string;
}

export interface RecordedOrder {
  order_id: number;
  order_no: string;
  ordered_on: string;
  customer_id: number;
  customer: string;
  lines: { sku: string; name: string; quantity: number; unit_price: number; line_total: number }[];
  total: number;
  // True when submit_draft found this draft's order already saved.
  already_saved: boolean;
}

const money = (n: number) => Math.round(n * 100) / 100;

// Saves one order inside a write transaction the caller already holds:
// checks first, then the company lock, then the inserts. Every check runs
// before any write, so an OrderInputError leaves the transaction usable
// (the step 12 import consumer records the row as failed and carries on).
// With a draftId, an order already saved for that draft is returned instead
// of a second one being created.
export async function saveOrder(db: SalesDb, input: OrderInput, draftId: string | null = null): Promise<RecordedOrder> {
  const skus = input.items.map((l) => l.sku.toUpperCase());
  const quantities = input.items.map((l) => l.quantity);

  // Under row-level security another company's customer is simply
  // not there, so "not found" reads the same whether the id is
  // missing or belongs to someone else: no hint that it exists.
  const [customer] = await db.query<{ customer_id: number; name: string }>(
    "SELECT customer_id, name FROM customers WHERE org_id = $1 AND customer_id = $2",
    [input.customer_id],
  );
  if (!customer) throw new OrderInputError(`Customer ${input.customer_id} not found. Use list_orders to find the customer's id.`);

  const products = await db.query<{ sku: string; name: string; list_price: string }>(
    "SELECT sku, name, list_price FROM products WHERE org_id = $1 AND sku = ANY($2::text[])",
    [skus],
  );
  const missing = skus.filter((s) => !products.some((p) => p.sku === s));
  if (missing.length > 0) {
    throw new OrderInputError(`Unknown SKU: ${missing.join(", ")}. Use get_sales_summary with group_by product to see this company's SKUs.`);
  }

  await db.lockCompany();
  if (draftId !== null) {
    // Under the company lock, so a second submit of the same draft
    // waits for the first and then finds its order here.
    const [saved] = await db.query<{ order_id: number; order_no: string; ordered_on: string; customer_id: number; customer: string }>(
      ORDER_FOR_DRAFT,
      [draftId],
    );
    if (saved) {
      const lines = (await db.query<{ sku: string; name: string; quantity: number; unit_price: number }>(ORDER_LINES, [saved.order_id])).map(
        (l) => ({ ...l, unit_price: Number(l.unit_price), line_total: money(Number(l.unit_price) * l.quantity) }),
      );
      return { ...saved, lines, total: money(lines.reduce((sum, l) => sum + l.line_total, 0)), already_saved: true };
    }
  }
  const [order] = await db.query<{ order_id: number; order_no: string; ordered_on: string }>(INSERT_ORDER, [
    input.customer_id,
    input.ordered_on ?? null,
    draftId,
  ]);
  const inserted = await db.query(INSERT_LINES, [order.order_id, skus, quantities]);
  // Every SKU was checked above, so this can only fail on a bug; the
  // throw rolls the whole order back rather than save half of it.
  if (inserted.length !== skus.length) throw new Error("order lines did not all insert");

  const lines = input.items.map((line, i) => {
    const product = products.find((p) => p.sku === skus[i])!;
    const unit_price = Number(product.list_price);
    return { sku: skus[i], name: product.name, quantity: line.quantity, unit_price, line_total: money(unit_price * line.quantity) };
  });
  const total = money(lines.reduce((sum, l) => sum + l.line_total, 0));
  // Step 15: the order's events go into the outbox in this same transaction.
  await recordOrderEvents(db, { order_id: order.order_id, order_no: order.order_no, ordered_on: order.ordered_on, customer: customer.name, total });
  return { ...order, customer_id: customer.customer_id, customer: customer.name, lines, total, already_saved: false };
}

// One order in its own transaction: all lines or none. Shared by
// create_order and submit_draft. Throws OrderInputError for anything the
// model can fix (an unknown customer or SKU); any other error is a database
// problem.
export async function recordOrder(sales: ForTenant, input: OrderInput, draftId: string | null = null): Promise<RecordedOrder> {
  const attempt = () => sales((db) => saveOrder(db, input, draftId), { write: true });

  for (let tries = 1; ; tries++) {
    try {
      return await attempt();
    } catch (error) {
      // Another order took the same number at the same moment: try again.
      if ((error as { code?: string }).code === UNIQUE_VIOLATION && tries < 3) continue;
      throw error;
    }
  }
}

// Step 15: afterOrder runs once an order has committed (it asks for the
// order's events to be published).
export function registerOrderTools(server: McpServer, sales: ForTenant, afterOrder: () => Promise<void> = async () => {}): void {
  registerAppTool(
    server,
    "prepare_order",
    {
      title: "Prepare an order for review",
      description:
        "Open an order form in the chat, prefilled with any customer and products the user has named. This only reads the signed-in company's customers and products; it does not create an order. Use it when the user wants to prepare or review an order in a form. The form calls create_order only after the user presses Record.",
      inputSchema: z.strictObject({
        customer_id: z.number().int().positive().max(2_147_483_647).optional().describe("A customer id already known from this company's data."),
        items: z.array(z.object({
          sku: z.string().trim().min(1).max(40),
          quantity: z.number().int().min(1).max(10_000),
        })).max(20).optional(),
      }),
      outputSchema: z.object({
        customers: z.array(z.object({ customer_id: z.number(), name: z.string(), city: z.string() })),
        products: z.array(z.object({ sku: z.string(), name: z.string(), list_price: z.number() })),
        truncated: z.boolean(),
        draft: z.object({ customer_id: z.number().optional(), items: z.array(z.object({ sku: z.string(), quantity: z.number() })) }),
      }),
      annotations: READ_ONLY,
      _meta: { ui: { resourceUri: widget("order-form").uri } },
    },
    async (input) => {
      try {
        const data = await sales(async (db) => {
          const customers = await db.query<{ customer_id: number; name: string; city: string }>(
            "SELECT customer_id, name, city FROM customers WHERE org_id = $1 ORDER BY name, customer_id LIMIT 101",
          );
          const products = await db.query<{ sku: string; name: string; list_price: number }>(
            "SELECT sku, name, list_price::float8 AS list_price FROM products WHERE org_id = $1 ORDER BY name, sku LIMIT 101",
          );
          return { customers, products };
        });
        const truncated = data.customers.length > 100 || data.products.length > 100;
        const customers = data.customers.slice(0, 100);
        const products = data.products.slice(0, 100).map((p) => ({ ...p, list_price: Number(p.list_price) }));
        const draft = {
          ...(input.customer_id && customers.some((c) => c.customer_id === input.customer_id) ? { customer_id: input.customer_id } : {}),
          items: (input.items ?? []).filter((line) => products.some((p) => p.sku === line.sku.toUpperCase()))
            .map((line) => ({ sku: line.sku.toUpperCase(), quantity: line.quantity })),
        };
        return {
          content: [{ type: "text" as const, text: "Order form ready. Nothing has been recorded. Review it and press Record to create the order." }],
          structuredContent: { customers, products, truncated, draft },
        };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  registerAppTool(
    server,
    "list_orders",
    {
      title: "List orders",
      description:
        "List the company's orders, newest first, one page at a time, with each order's customer, number of lines, units and total in PKR. Filter by date range, customer (part of a name or email) and product SKU. When the result has a next_cursor, pass it back as cursor (with the same filters) to get the next page; when next_cursor is null there are no more. Use get_sales_summary for totals instead of paging through everything. The result appears as a sortable table when the chat supports MCP Apps.",
      inputSchema: z
        .strictObject({
          start_date: isoDate.optional().describe("First order date to include, YYYY-MM-DD."),
          end_date: isoDate.optional().describe("Last order date to include, YYYY-MM-DD."),
          customer: z.string().trim().min(1).max(100).optional().describe("Part of the customer's name or email, e.g. 'Karachi'."),
          product_sku: z
            .string()
            .trim()
            .min(1)
            .max(40)
            .optional()
            .describe("Only orders containing this product SKU, e.g. RICE-5."),
          limit: z.number().int().min(1).max(PAGE_MAX).default(20).describe(`Orders per page, 1 to ${PAGE_MAX}. Defaults to 20.`),
          cursor: z.string().max(200).optional().describe("The next_cursor from the previous page. Leave out for the first page."),
        })
        .refine((i) => !i.start_date || !i.end_date || i.start_date <= i.end_date, {
          message: "start_date must be on or before end_date",
        }),
      outputSchema: z.object({
        orders: z.array(
          z.object({
            order_id: z.number(),
            order_no: z.string(),
            ordered_on: z.string(),
            customer_id: z.number(),
            customer: z.string(),
            city: z.string(),
            lines: z.number(),
            units: z.number(),
            total: z.number(),
          }),
        ),
        matching_orders: z.number().describe("How many orders match the filters, across all pages."),
        next_cursor: z.string().nullable(),
      }),
      annotations: READ_ONLY,
      _meta: { ui: { resourceUri: widget("orders-table").uri } },
    },
    async (input) => {
      const cursor = input.cursor === undefined ? null : decodeCursor(input.cursor);
      if (input.cursor !== undefined && !cursor) {
        return toolError("That cursor isn't valid. Call list_orders again without a cursor to start from the first page.");
      }
      const filters = [
        input.start_date ?? null,
        input.end_date ?? null,
        input.customer ? likeText(input.customer) : null,
        input.product_sku?.toUpperCase() ?? null,
      ];
      let page: Row[];
      let matching: number;
      try {
        ({ page, matching } = await sales(async (db) => {
          // One row more than the page, to know whether another page exists.
          const page = await db.query(ORDER_PAGE, [...filters, cursor?.d ?? null, cursor?.id ?? null, input.limit + 1]);
          const [count] = await db.query<{ n: number }>(ORDER_COUNT, filters);
          return { page, matching: count?.n ?? 0 };
        }));
      } catch (error) {
        return databaseError(error);
      }
      const more = page.length > input.limit;
      const orders = page.slice(0, input.limit) as (Row & { order_id: number; ordered_on: string })[];
      const last = orders[orders.length - 1];
      const next_cursor = more && last ? encodeCursor({ d: last.ordered_on, id: last.order_id }) : null;
      const text =
        orders.length === 0
          ? "No orders match those filters."
          : // The rows go in the text too, for clients that show the model
            // only the text. At most 50 short rows.
            `${orders.length} of ${matching} matching order(s), newest first.${next_cursor ? ` More pages: pass cursor "${next_cursor}".` : " This is the last page."}\n${JSON.stringify(orders)}`;
      return { content: [{ type: "text", text }], structuredContent: { orders, matching_orders: matching, next_cursor } };
    },
  );

  registerAppTool(
    server,
    "get_sales_summary",
    {
      title: "Summarize sales",
      description:
        "Total sales for the company, grouped by month, product or customer: order count, total revenue and average order value, plus one row per group (revenue, and units or orders). Revenue is in PKR at the price each line sold at. Use it for totals, trends and rankings; use list_orders to see individual orders. Dates are YYYY-MM-DD; leave them out for all time. The result appears as a chart when the chat supports MCP Apps, so summarize the main pattern instead of reading each bar.",
      inputSchema: z
        .strictObject({
          group_by: z.enum(GROUP_NAMES).describe("month: revenue per calendar month. product: products by revenue. customer: customers by revenue."),
          start_date: isoDate.optional().describe("First day to include, YYYY-MM-DD."),
          end_date: isoDate.optional().describe("Last day to include, YYYY-MM-DD."),
          limit: z
            .number()
            .int()
            .min(1)
            .max(PAGE_MAX)
            .default(10)
            .describe(`For product and customer, how many top rows to return, 1 to ${PAGE_MAX}. Defaults to 10. Months always return every month (up to 36).`),
        })
        .refine((i) => !i.start_date || !i.end_date || i.start_date <= i.end_date, {
          message: "start_date must be on or before end_date",
        }),
      outputSchema: z.object({
        group_by: z.enum(GROUP_NAMES),
        period: z.object({ start_date: z.string().nullable(), end_date: z.string().nullable() }),
        totals: z.object({ orders: z.number(), revenue: z.number(), average_order_value: z.number() }),
        rows: z.array(z.record(z.string(), z.unknown())),
      }),
      annotations: READ_ONLY,
      _meta: { ui: { resourceUri: widget("sales-chart").uri } },
    },
    async (input) => {
      const group = GROUPS[input.group_by];
      const totalsQuery = QUESTIONS.average_order_value;
      let rows: Row[];
      let totals: Row | undefined;
      try {
        ({ rows, totals } = await sales(async (db) => ({
          rows: await db.query(group.sql, group.args(input)),
          totals: (await db.query(totalsQuery.sql, totalsQuery.args(input)))[0],
        })));
      } catch (error) {
        return databaseError(error);
      }
      const period = { start_date: input.start_date ?? null, end_date: input.end_date ?? null };
      const sums = {
        orders: Number(totals?.orders ?? 0),
        revenue: Number(totals?.revenue ?? 0),
        average_order_value: Number(totals?.average_order_value ?? 0),
      };
      const when =
        period.start_date || period.end_date ? `from ${period.start_date ?? "the start"} to ${period.end_date ?? "today"}` : "for all time";
      const text = `Sales ${when}: ${sums.orders} orders, PKR ${sums.revenue} revenue, PKR ${sums.average_order_value} average order. By ${input.group_by}:\n${JSON.stringify(rows)}`;
      return { content: [{ type: "text", text }], structuredContent: { group_by: input.group_by, period, totals: sums, rows } };
    },
  );

  server.registerTool(
    "create_order",
    {
      title: "Create an order",
      description:
        "Record a new sales order for an existing customer. Give the customer_id (from list_orders) and one line per product: its SKU (from list_orders or get_sales_summary by product) and the quantity. Each line is priced at the product's current list price. The order gets the company's next SO- number and today's date unless ordered_on is given. All lines are saved together or none are. Confirm the customer, products and quantities with the user before calling: it creates a real record.",
      inputSchema: z
        .strictObject({
          customer_id: z.number().int().positive().max(2_147_483_647).describe("The customer's id, as list_orders shows it."),
          items: z
            .array(
              z.object({
                sku: z.string().trim().min(1).max(40).describe("Product SKU, e.g. RICE-5."),
                quantity: z.number().int().min(1).max(10_000).describe("Units, 1 to 10,000."),
              }),
            )
            .min(1)
            .max(20)
            .describe("The order lines, 1 to 20, one per product."),
          ordered_on: isoDate.optional().describe("The order date, YYYY-MM-DD. Leave out for today. Can't be in the future."),
        })
        .refine((i) => new Set(i.items.map((l) => l.sku.toUpperCase())).size === i.items.length, {
          message: "Each SKU may appear only once; add the quantities together instead.",
        })
        .refine((i) => !i.ordered_on || i.ordered_on <= new Date().toISOString().slice(0, 10), {
          message: "ordered_on can't be in the future.",
        }),
      outputSchema: z.object({
        order_id: z.number(),
        order_no: z.string(),
        ordered_on: z.string(),
        customer_id: z.number(),
        customer: z.string(),
        lines: z.array(z.object({ sku: z.string(), name: z.string(), quantity: z.number(), unit_price: z.number(), line_total: z.number() })),
        total: z.number(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input) => {
      try {
        const { already_saved: _unused, ...order } = await recordOrder(sales, input);
        await afterOrder();
        const text = `Created order ${order.order_no} for ${order.customer} on ${order.ordered_on}: ${order.lines.length} line(s), total PKR ${order.total}.\n${JSON.stringify(order.lines)}`;
        return { content: [{ type: "text", text }], structuredContent: order };
      } catch (error) {
        if (error instanceof OrderInputError) return toolError(error.message);
        return databaseError(error);
      }
    },
  );
}
