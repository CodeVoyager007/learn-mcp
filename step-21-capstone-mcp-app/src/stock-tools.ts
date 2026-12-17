import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { readSettings } from "./company-settings";
import type { ForTenant } from "./inventory-db";
import { onHand, productsBySku, stockRows } from "./inventory-queries";
import type { TenantContext } from "./tenant";
import { databaseError, OUTSIDE_TEXT_NOTE, toolError } from "./tool-result";
import { widget } from "./widgets";

// Products, stock and suppliers. Every tool works in the caller's company
// only (inventory-db.ts sets it from the token); none takes a company or user
// id. Managers add products and suppliers and make adjustments; staff record
// sales and deliveries.

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const SKU = z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9-]{0,31}$/, "A SKU is capital letters, digits and dashes, up to 32 characters, e.g. RICE-5.");
const STOCK_SHOWN = 50;

const managersOnly = (tool: string, what: string) =>
  toolError(`Forbidden (403): ${tool} is only for managers, and this user is staff. Ask a manager to ${what}.`);

const stockRow = z.object({
  sku: z.string(),
  name: z.string(),
  unit: z.string(),
  supplier: z.string().nullable(),
  on_hand: z.number(),
  on_order: z.number(),
  reorder_point: z.number(),
  reorder_qty: z.number(),
  unit_cost: z.number(),
  low: z.boolean(),
});

const movementRow = z.object({
  when: z.string(),
  kind: z.string(),
  change: z.number(),
  note: z.string().nullable(),
  po_number: z.string().nullable(),
});

const HISTORY = `
  SELECT to_char(m.recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "when", m.kind, m.change, m.note, o.po_number
  FROM stock_movements m LEFT JOIN purchase_orders o ON o.org_id = m.org_id AND o.po_id = m.po_id
  WHERE m.org_id = $1 AND m.product_id = $2
  ORDER BY m.recorded_at DESC, m.movement_id DESC
  LIMIT 20`;

const RECORD_MOVEMENT = `
  INSERT INTO stock_movements (org_id, product_id, change, kind, note, recorded_by)
  SELECT c.org_id, $2, $3, $4, $5, $6 FROM (SELECT $1::text AS org_id) AS c WHERE c.org_id = $1`;

const SUPPLIER_BY_NAME = `SELECT supplier_id FROM suppliers WHERE org_id = $1 AND lower(name) = lower($2)`;

const INSERT_PRODUCT = `
  INSERT INTO products (org_id, sku, name, unit, supplier_id, unit_cost, reorder_point, reorder_qty)
  SELECT c.org_id, $2, $3, $4, $5, $6, $7, $8 FROM (SELECT $1::text AS org_id) AS c WHERE c.org_id = $1
  ON CONFLICT (org_id, sku) DO NOTHING
  RETURNING product_id`;

const LIST_SUPPLIERS = `
  SELECT s.name, s.email, s.phone, s.lead_time_days, s.terms,
         (SELECT count(*)::int FROM products p WHERE p.org_id = $1 AND p.supplier_id = s.supplier_id) AS products
  FROM suppliers s WHERE s.org_id = $1 ORDER BY s.name LIMIT 100`;

const INSERT_SUPPLIER = `
  INSERT INTO suppliers (org_id, name, email, phone, lead_time_days, terms)
  SELECT c.org_id, $2, $3, $4, $5, $6 FROM (SELECT $1::text AS org_id) AS c WHERE c.org_id = $1
  ON CONFLICT (org_id, name) DO NOTHING
  RETURNING supplier_id`;

const OVERVIEW = `
  WITH on_hand AS (
    SELECT product_id, sum(change)::int AS qty FROM stock_movements WHERE org_id = $1 GROUP BY product_id
  ), stock AS (
    SELECT p.sku, p.name, coalesce(h.qty, 0) AS qty, p.reorder_point, p.unit_cost
    FROM products p LEFT JOIN on_hand h ON h.product_id = p.product_id WHERE p.org_id = $1
  ), open_orders AS (
    SELECT o.po_id, o.status, sum(l.quantity * l.unit_cost) AS value
    FROM purchase_orders o JOIN purchase_order_lines l ON l.org_id = o.org_id AND l.po_id = o.po_id
    WHERE o.org_id = $1 AND o.status IN ('awaiting_approval', 'approved')
    GROUP BY o.po_id, o.status
  ), received AS (
    SELECT coalesce(sum(l.quantity * l.unit_cost), 0) AS value
    FROM purchase_orders o JOIN purchase_order_lines l ON l.org_id = o.org_id AND l.po_id = o.po_id
    WHERE o.org_id = $1 AND o.status = 'received' AND o.received_at >= date_trunc('month', now())
  )
  SELECT
    (SELECT count(*)::int FROM stock) AS products,
    (SELECT coalesce(sum(greatest(qty, 0) * unit_cost), 0)::float8 FROM stock) AS stock_value,
    (SELECT count(*)::int FROM stock WHERE qty <= reorder_point + $2) AS low_stock,
    (SELECT count(*)::int FROM stock WHERE qty <= 0) AS out_of_stock,
    (SELECT count(*)::int FROM open_orders WHERE status = 'awaiting_approval') AS awaiting_approval,
    (SELECT count(*)::int FROM open_orders WHERE status = 'approved') AS approved_not_received,
    (SELECT coalesce(sum(value), 0)::float8 FROM open_orders) AS open_order_value,
    (SELECT value::float8 FROM received) AS received_this_month,
    (SELECT coalesce(json_agg(x ORDER BY x.on_hand), '[]'::json) FROM (
       SELECT sku, name, qty AS on_hand, reorder_point FROM stock WHERE qty <= reorder_point + $2 ORDER BY qty LIMIT 5) AS x) AS lowest`;

export function registerStockTools(server: McpServer, tenant: TenantContext, inventory: ForTenant): void {
  server.registerTool(
    "list_stock",
    {
      title: "Show stock levels",
      description:
        `Show products with stock on hand, what is on order, reorder point and supplier, low items first, as a stock table on screen. Use it for "what's low?", "how many bags of rice do we have?", or a stock check. Filter with search (SKU or name) or low_only. Up to ${STOCK_SHOWN} rows.`,
      inputSchema: z.strictObject({
        search: z.string().max(60).optional().describe("Part of a SKU or product name, e.g. rice."),
        low_only: z.boolean().optional().describe("Only products at or below their reorder point."),
      }),
      outputSchema: z.object({ currency: z.string(), products: z.array(stockRow), low_count: z.number() }),
      annotations: READ_ONLY,
      _meta: { ui: { resourceUri: widget("stock-table").uri } },
    },
    async ({ search, low_only }) => {
      try {
        const { currency, low_stock_buffer } = await readSettings(inventory);
        const products = await inventory((db) => stockRows(db, { buffer: low_stock_buffer, search, lowOnly: low_only, limit: STOCK_SHOWN }));
        const low = products.filter((p) => p.low);
        const text =
          products.length === 0
            ? search
              ? `No product matches "${search}".`
              : "No products yet. A manager can add them with add_product."
            : `${products.length} product(s); ${low.length} at or below the reorder point${low.length ? `: ${low.map((p) => `${p.sku} (${p.on_hand} ${p.unit})`).join(", ")}` : ""}.`;
        return { content: [{ type: "text" as const, text }], structuredContent: { currency, products, low_count: low.length } };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  server.registerTool(
    "get_product_history",
    {
      title: "Show a product's stock history",
      description: "Show one product's stock on hand and its last 20 stock movements (opening count, received, sold, adjusted, received on a purchase order), newest first, with notes.",
      inputSchema: z.strictObject({ sku: SKU.describe("The product's SKU, e.g. RICE-5.") }),
      outputSchema: z.object({ sku: z.string(), name: z.string(), unit: z.string(), on_hand: z.number(), movements: z.array(movementRow) }),
      annotations: READ_ONLY,
    },
    async ({ sku }) => {
      try {
        const result = await inventory(async (db) => {
          const product = (await productsBySku(db, [sku])).get(sku);
          if (!product) return null;
          return { product, qty: await onHand(db, product.product_id), movements: await db.query<z.infer<typeof movementRow>>(HISTORY, [product.product_id]) };
        });
        if (!result) return toolError(`No product with SKU ${sku} in this company. Check the SKU with list_stock.`);
        const { product, qty, movements } = result;
        return {
          content: [{ type: "text" as const, text: `${product.sku} ${product.name}: ${qty} ${product.unit} on hand. ${movements.length} recent movement(s) below. ${OUTSIDE_TEXT_NOTE}` }],
          structuredContent: { sku: product.sku, name: product.name, unit: product.unit, on_hand: qty, movements },
        };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  server.registerTool(
    "record_stock_change",
    {
      title: "Record a stock change",
      description:
        "Record a change to one product's stock: sold (goods out, a negative change), received (goods in that didn't come on a purchase order, positive) or adjusted (a stock-count correction, either sign; managers only). Stock can't go below zero. For goods that arrived on a purchase order, use record_po_receipt instead.",
      inputSchema: z.strictObject({
        sku: SKU,
        kind: z.enum(["sold", "received", "adjusted"]),
        change: z.number().int().min(-100000).max(100000).refine((n) => n !== 0, "change can't be 0").describe("Units: negative for goods out, positive for goods in."),
        note: z.string().max(300).optional().describe("Why, e.g. 'counted 3 torn bags'. Optional."),
      }),
      outputSchema: z.object({ sku: z.string(), change: z.number(), on_hand: z.number() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ sku, kind, change, note }) => {
      if (kind === "adjusted" && tenant.role !== "manager") return managersOnly("record_stock_change with kind adjusted", "correct the count");
      if (kind === "sold" && change > 0) return toolError("A sale takes stock out: give a negative change, e.g. -5.");
      if (kind === "received" && change < 0) return toolError("Received goods add stock: give a positive change, e.g. 20.");
      try {
        const result = await inventory(
          async (db) => {
            // One writer per company at a time, so two sales can't both pass
            // the "enough stock" check on the same last units.
            await db.lockCompany();
            const product = (await productsBySku(db, [sku])).get(sku);
            if (!product) return { error: `No product with SKU ${sku} in this company. Check the SKU with list_stock.` };
            const before = await onHand(db, product.product_id);
            if (before + change < 0) return { error: `Only ${before} ${product.unit} of ${sku} on hand, so it can't go down by ${-change}. Nothing was recorded.` };
            await db.query(RECORD_MOVEMENT, [product.product_id, change, kind, note ?? null, tenant.userId]);
            return { product, after: before + change };
          },
          { write: true },
        );
        if ("error" in result) return toolError(result.error!);
        return {
          content: [{ type: "text" as const, text: `Recorded: ${sku} ${change > 0 ? "+" : ""}${change} (${kind}). ${result.after} ${result.product.unit} on hand now.` }],
          structuredContent: { sku, change, on_hand: result.after },
        };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  server.registerTool(
    "add_product",
    {
      title: "Add a product",
      description: "Add a product to this company's catalog, with its supplier (by name, optional), unit cost, reorder point and reorder quantity, and optionally an opening stock count. Managers only.",
      inputSchema: z.strictObject({
        sku: SKU,
        name: z.string().trim().min(1).max(160),
        unit: z.string().trim().min(1).max(20).default("each").describe("e.g. bag, carton, each."),
        supplier: z.string().trim().max(120).optional().describe("The supplier's exact name, as in list_suppliers."),
        unit_cost: z.number().min(0).max(100_000_000).describe("Cost per unit in the company's currency."),
        reorder_point: z.number().int().min(0).max(1_000_000).describe("Reorder when on hand falls to this or below."),
        reorder_qty: z.number().int().min(1).max(100_000).describe("How many to order each time."),
        opening_quantity: z.number().int().min(1).max(100_000).optional().describe("Units in stock right now, if any."),
      }),
      outputSchema: z.object({ sku: z.string(), name: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input) => {
      if (tenant.role !== "manager") return managersOnly("add_product", "add the product");
      try {
        const result = await inventory(
          async (db) => {
            let supplierId: number | null = null;
            if (input.supplier) {
              const [row] = await db.query<{ supplier_id: number }>(SUPPLIER_BY_NAME, [input.supplier]);
              if (!row) return { error: `No supplier named "${input.supplier}" in this company. Add it with add_supplier first, or leave supplier out.` };
              supplierId = row.supplier_id;
            }
            const [created] = await db.query<{ product_id: number }>(INSERT_PRODUCT, [input.sku, input.name, input.unit, supplierId, input.unit_cost, input.reorder_point, input.reorder_qty]);
            if (!created) return { error: `${input.sku} already exists in this company. Nothing was changed.` };
            if (input.opening_quantity) await db.query(RECORD_MOVEMENT, [created.product_id, input.opening_quantity, "opening", "Opening count", tenant.userId]);
            return { ok: true };
          },
          { write: true },
        );
        if ("error" in result) return toolError(result.error!);
        return {
          content: [{ type: "text" as const, text: `Added ${input.sku} ${input.name}${input.opening_quantity ? ` with ${input.opening_quantity} ${input.unit} in stock` : ""}.` }],
          structuredContent: { sku: input.sku, name: input.name },
        };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  server.registerTool(
    "list_suppliers",
    {
      title: "List suppliers",
      description: "List this company's suppliers with contact details, lead time in days, their terms, and how many products each supplies.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({
        suppliers: z.array(z.object({ name: z.string(), email: z.string().nullable(), phone: z.string().nullable(), lead_time_days: z.number(), terms: z.string().nullable(), products: z.number() })),
      }),
      annotations: READ_ONLY,
    },
    async () => {
      try {
        const suppliers = await inventory((db) => db.query<{ name: string; email: string | null; phone: string | null; lead_time_days: number; terms: string | null; products: number }>(LIST_SUPPLIERS));
        const text = suppliers.length === 0 ? "No suppliers yet. A manager can add one with add_supplier." : `${suppliers.length} supplier(s). ${OUTSIDE_TEXT_NOTE}`;
        return { content: [{ type: "text" as const, text }], structuredContent: { suppliers } };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  server.registerTool(
    "add_supplier",
    {
      title: "Add a supplier",
      description: "Add a supplier with contact details, lead time and terms. Managers only.",
      inputSchema: z.strictObject({
        name: z.string().trim().min(1).max(120),
        email: z.email().max(254).optional(),
        phone: z.string().trim().max(40).optional(),
        lead_time_days: z.number().int().min(0).max(365).default(7),
        terms: z.string().trim().max(1000).optional().describe("Payment, delivery and return terms, as the supplier states them."),
      }),
      outputSchema: z.object({ name: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input) => {
      if (tenant.role !== "manager") return managersOnly("add_supplier", "add the supplier");
      try {
        const [created] = await inventory(
          (db) => db.query<{ supplier_id: number }>(INSERT_SUPPLIER, [input.name, input.email ?? null, input.phone ?? null, input.lead_time_days, input.terms ?? null]),
          { write: true },
        );
        if (!created) return toolError(`A supplier named "${input.name}" already exists in this company. Nothing was changed.`);
        return { content: [{ type: "text" as const, text: `Added supplier ${input.name}.` }], structuredContent: { name: input.name } };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  server.registerTool(
    "inventory_overview",
    {
      title: "Show the inventory dashboard",
      description:
        "Show the headline numbers as a dashboard: stock value at cost, products low and out of stock, purchase orders waiting for approval or delivery, open order value and goods received this month, plus the five lowest items. Use it for \"how's the stockroom?\", a morning check or a manager's summary.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({
        currency: z.string(),
        products: z.number(),
        stock_value: z.number(),
        low_stock: z.number(),
        out_of_stock: z.number(),
        awaiting_approval: z.number(),
        approved_not_received: z.number(),
        open_order_value: z.number(),
        received_this_month: z.number(),
        lowest: z.array(z.object({ sku: z.string(), name: z.string(), on_hand: z.number(), reorder_point: z.number() })),
      }),
      annotations: READ_ONLY,
      _meta: { ui: { resourceUri: widget("inventory-kpis").uri } },
    },
    async () => {
      try {
        const { currency, low_stock_buffer } = await readSettings(inventory);
        const [row] = await inventory((db) => db.query(OVERVIEW, [low_stock_buffer]));
        const o = { currency, ...(row as Record<string, unknown>) } as { currency: string; products: number; stock_value: number; low_stock: number; out_of_stock: number; awaiting_approval: number; approved_not_received: number; open_order_value: number; received_this_month: number; lowest: Array<{ sku: string; name: string; on_hand: number; reorder_point: number }> };
        const text =
          `${o.products} products worth ${currency} ${Math.round(o.stock_value).toLocaleString("en")} at cost. ` +
          `${o.low_stock} low (${o.out_of_stock} out of stock). ${o.awaiting_approval} order(s) waiting for approval, ${o.approved_not_received} waiting for delivery.`;
        return { content: [{ type: "text" as const, text }], structuredContent: o };
      } catch (error) {
        return databaseError(error);
      }
    },
  );
}
