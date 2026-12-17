import type { TenantDb } from "./inventory-db";

// The inventory queries every tool shares. Each one names org_id = $1 (the
// caller's company, set by inventory-db.ts from the token, never from tool
// input); row-level security filters to the same company underneath.
//
// Stock on hand is the sum of a product's movements. "On order" is what open
// purchase orders (awaiting approval or approved) will add. A product is low
// when on hand is at or below its reorder point plus the company's buffer.

export interface StockRow {
  sku: string;
  name: string;
  unit: string;
  supplier: string | null;
  on_hand: number;
  on_order: number;
  reorder_point: number;
  reorder_qty: number;
  unit_cost: number;
  low: boolean;
}

const STOCK = `
  WITH on_hand AS (
    SELECT product_id, sum(change)::int AS qty FROM stock_movements WHERE org_id = $1 GROUP BY product_id
  ), on_order AS (
    SELECT l.product_id, sum(l.quantity)::int AS qty
    FROM purchase_order_lines l JOIN purchase_orders o ON o.org_id = l.org_id AND o.po_id = l.po_id
    WHERE l.org_id = $1 AND o.status IN ('awaiting_approval', 'approved')
    GROUP BY l.product_id
  )
  SELECT p.sku, p.name, p.unit, s.name AS supplier,
         coalesce(h.qty, 0) AS on_hand, coalesce(i.qty, 0) AS on_order,
         p.reorder_point, p.reorder_qty, p.unit_cost::float8 AS unit_cost,
         coalesce(h.qty, 0) <= p.reorder_point + $2 AS low
  FROM products p
  LEFT JOIN suppliers s ON s.org_id = p.org_id AND s.supplier_id = p.supplier_id
  LEFT JOIN on_hand h ON h.product_id = p.product_id
  LEFT JOIN on_order i ON i.product_id = p.product_id
  WHERE p.org_id = $1
    AND ($3::text IS NULL OR p.sku ILIKE '%' || $3 || '%' OR p.name ILIKE '%' || $3 || '%')
    AND (NOT $4::boolean OR coalesce(h.qty, 0) <= p.reorder_point + $2)
  ORDER BY (coalesce(h.qty, 0) <= p.reorder_point + $2) DESC, p.sku
  LIMIT $5`;

export async function stockRows(db: TenantDb, options: { buffer: number; search?: string; lowOnly?: boolean; limit: number }): Promise<StockRow[]> {
  return db.query<StockRow & Record<string, unknown>>(STOCK, [options.buffer, options.search?.trim() || null, options.lowOnly === true, options.limit]);
}

export interface ProductRef {
  product_id: number;
  sku: string;
  name: string;
  unit: string;
  supplier_id: number | null;
  supplier: string | null;
  unit_cost: number;
}

const PRODUCTS_BY_SKU = `
  SELECT p.product_id, p.sku, p.name, p.unit, p.supplier_id, s.name AS supplier, p.unit_cost::float8 AS unit_cost
  FROM products p LEFT JOIN suppliers s ON s.org_id = p.org_id AND s.supplier_id = p.supplier_id
  WHERE p.org_id = $1 AND p.sku = ANY($2::text[])`;

// Looks SKUs up in the caller's company only: another company's SKU reads
// exactly like one that doesn't exist.
export async function productsBySku(db: TenantDb, skus: string[]): Promise<Map<string, ProductRef>> {
  const rows = await db.query<ProductRef & Record<string, unknown>>(PRODUCTS_BY_SKU, [skus]);
  return new Map(rows.map((r) => [r.sku, r]));
}

const ON_HAND_ONE = `SELECT coalesce(sum(change), 0)::int AS qty FROM stock_movements WHERE org_id = $1 AND product_id = $2`;

export async function onHand(db: TenantDb, productId: number): Promise<number> {
  const [row] = await db.query<{ qty: number }>(ON_HAND_ONE, [productId]);
  return row?.qty ?? 0;
}

export interface OrderLine {
  sku: string;
  name: string;
  unit: string;
  quantity: number;
  unit_cost: number;
  line_total: number;
}

export interface OrderView {
  po_number: string;
  supplier: string;
  supplier_email: string | null;
  status: "awaiting_approval" | "approved" | "rejected" | "received" | "cancelled";
  note: string | null;
  decision_note: string | null;
  created_at: string;
  decided_at: string | null;
  received_at: string | null;
  total: number;
  lines: OrderLine[];
}

const ORDER_HEAD = `
  SELECT o.po_id, o.po_number, s.name AS supplier, s.email AS supplier_email, o.status, o.note, o.decision_note,
         to_char(o.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
         to_char(o.decided_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS decided_at,
         to_char(o.received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS received_at,
         o.created_by
  FROM purchase_orders o JOIN suppliers s ON s.org_id = o.org_id AND s.supplier_id = o.supplier_id
  WHERE o.org_id = $1 AND o.po_number = $2`;

const ORDER_LINES = `
  SELECT p.sku, p.name, p.unit, l.quantity, l.unit_cost::float8 AS unit_cost, (l.quantity * l.unit_cost)::float8 AS line_total
  FROM purchase_order_lines l JOIN products p ON p.org_id = l.org_id AND p.product_id = l.product_id
  WHERE l.org_id = $1 AND l.po_id = $2
  ORDER BY p.sku`;

export async function orderByNumber(db: TenantDb, poNumber: string): Promise<(OrderView & { po_id: number; created_by: string }) | null> {
  const [head] = await db.query<OrderView & { po_id: number; created_by: string } & Record<string, unknown>>(ORDER_HEAD, [poNumber]);
  if (!head) return null;
  const lines = await db.query<OrderLine & Record<string, unknown>>(ORDER_LINES, [head.po_id]);
  return { ...head, lines, total: Math.round(lines.reduce((sum, l) => sum + l.line_total, 0) * 100) / 100 };
}

export function publicOrder(order: OrderView & { po_id?: number; created_by?: string }): OrderView {
  const { po_id: _id, created_by: _by, ...rest } = order;
  return rest;
}
