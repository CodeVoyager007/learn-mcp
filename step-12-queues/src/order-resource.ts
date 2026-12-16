import { type McpServer, ResourceNotFoundError, ResourceTemplate } from "@modelcontextprotocol/server";
import type { ForTenant } from "./sales-db";
import { databaseError } from "./tool-result";

// One order as a resource: stockroom://orders/SO-1195. The user (or the
// app) attaches it to a chat like a file. It reads through the same tenant
// router as the tools, so the company comes from the token and row-level
// security filters the rows: another company's order number, or a guessed
// one, reads exactly like an order that doesn't exist.

const ORDER_NO = /^[A-Z0-9][A-Z0-9-]{0,39}$/;

const ORDER = `
  SELECT o.order_no, o.ordered_on, cu.name AS customer, cu.city
  FROM orders AS o JOIN customers AS cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
  WHERE o.org_id = $1 AND o.order_no = $2`;

const LINES = `
  SELECT p.sku, p.name, i.quantity::int AS quantity, i.unit_price::float8 AS unit_price,
         round(i.quantity * i.unit_price, 2)::float8 AS line_total
  FROM orders AS o
  JOIN order_items AS i ON i.org_id = o.org_id AND i.order_id = o.order_id
  JOIN products AS p ON p.org_id = i.org_id AND p.product_id = i.product_id
  WHERE o.org_id = $1 AND o.order_no = $2
  ORDER BY p.sku`;

export function orderUri(orderNo: string): string {
  return `stockroom://orders/${orderNo}`;
}

export function registerOrderResource(server: McpServer, sales: ForTenant): void {
  server.registerResource(
    "order",
    // No list callback: a company can have thousands of orders, and
    // list_orders already pages through them. Attach one by its number.
    new ResourceTemplate("stockroom://orders/{order_no}", { list: undefined }),
    {
      title: "Sales order",
      description: "One sales order of this company, by its order number (e.g. SO-1195): customer, date, lines and total, as JSON.",
      mimeType: "application/json",
    },
    async (uri, variables) => {
      const raw = Array.isArray(variables.order_no) ? variables.order_no[0] : variables.order_no;
      const orderNo = decodeURIComponent(raw ?? "").toUpperCase();
      const notFound = () => new ResourceNotFoundError(uri.href, `No order ${orderNo || "(empty)"} in this company. Use list_orders to find order numbers.`);
      // Check the shape first, so junk gets the same answer as a missing order.
      if (!ORDER_NO.test(orderNo)) throw notFound();
      let found;
      try {
        found = await sales(async (db) => {
          const [order] = await db.query(ORDER, [orderNo]);
          return order ? { order, lines: await db.query(LINES, [orderNo]) } : null;
        });
      } catch (error) {
        // A database failure is not "not found": say so, without details.
        const result = databaseError(error);
        throw new Error(result.content[0].text);
      }
      if (!found) throw notFound();
      const total = found.lines.reduce((sum, l) => sum + Number(l.line_total), 0);
      const body = { ...found.order, lines: found.lines, total: Math.round(total * 100) / 100 };
      return { contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(body) }] };
    },
  );
}
