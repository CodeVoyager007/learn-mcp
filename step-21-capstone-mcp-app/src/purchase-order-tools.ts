import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { type Approve, approvalFields } from "./approvals";
import { readSettings } from "./company-settings";
import type { ForTenant } from "./inventory-db";
import { type OrderView, orderByNumber, productsBySku, publicOrder, stockRows } from "./inventory-queries";
import type { TenantContext } from "./tenant";
import { databaseError, OUTSIDE_TEXT_NOTE, toolError } from "./tool-result";
import { type Draft, DRAFT_MAX_LINES, LINE_MAX_QUANTITY, type UserState } from "./user-state";
import { widget } from "./widgets";

// Purchasing, from a low-stock list to goods on the shelf:
//
//   suggest_reorders -> add_to_po_draft (over several messages, kept in the
//   user's Durable Object) -> submit_po_draft (an order awaiting approval)
//   -> decide_purchase_order (a manager approves, typing the order number)
//   -> record_po_receipt (the goods arrive; stock goes up)
//
// The draft lives in the user's own UserState object (org:<orgId>:user:<userId>):
// small, per-user and exact, which is what a Durable Object is for. Orders,
// lines and stock live in Neon. One draft is for one supplier, because one
// purchase order goes to one supplier.

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const SKU = z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9-]{0,31}$/, "A SKU is capital letters, digits and dashes, e.g. RICE-5.");
const PO_NUMBER = z.string().trim().toUpperCase().regex(/^PO-[0-9]{4,8}$/, "An order number looks like PO-0003.");

const orderLine = z.object({ sku: z.string(), name: z.string(), unit: z.string(), quantity: z.number(), unit_cost: z.number(), line_total: z.number() });
const OrderShape = z.object({
  currency: z.string(),
  po_number: z.string(),
  supplier: z.string(),
  supplier_email: z.string().nullable(),
  status: z.enum(["awaiting_approval", "approved", "rejected", "received", "cancelled"]),
  note: z.string().nullable(),
  decision_note: z.string().nullable(),
  created_at: z.string(),
  decided_at: z.string().nullable(),
  received_at: z.string().nullable(),
  total: z.number(),
  lines: z.array(orderLine),
});
const DraftView = z.object({
  supplier: z.string().nullable(),
  lines: z.array(z.object({ sku: z.string(), name: z.string(), quantity: z.number(), unit_cost: z.number(), line_total: z.number() })),
  total: z.number(),
  updated_at: z.string().nullable(),
});

const SUPPLIER_NAME = `SELECT name FROM suppliers WHERE org_id = $1 AND supplier_id = $2`;
const ORDER_FOR_DRAFT = `SELECT po_number FROM purchase_orders WHERE org_id = $1 AND draft_id = $2::uuid`;
const NEXT_NUMBER = `
  SELECT 'PO-' || lpad((coalesce(max(substring(po_number FROM 4)::int), 0) + 1)::text, 4, '0') AS po_number
  FROM purchase_orders WHERE org_id = $1`;
const INSERT_ORDER = `
  INSERT INTO purchase_orders (org_id, po_number, supplier_id, note, draft_id, created_by)
  SELECT c.org_id, $2, $3, $4, $5::uuid, $6 FROM (SELECT $1::text AS org_id) AS c WHERE c.org_id = $1
  RETURNING po_id`;
const INSERT_LINE = `
  INSERT INTO purchase_order_lines (org_id, po_id, product_id, quantity, unit_cost)
  SELECT c.org_id, $2, $3, $4, $5 FROM (SELECT $1::text AS org_id) AS c WHERE c.org_id = $1`;
const LIST_ORDERS = `
  SELECT o.po_number, s.name AS supplier, o.status,
         to_char(o.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS created_on,
         count(l.product_id)::int AS lines, coalesce(sum(l.quantity * l.unit_cost), 0)::float8 AS total
  FROM purchase_orders o
  JOIN suppliers s ON s.org_id = o.org_id AND s.supplier_id = o.supplier_id
  LEFT JOIN purchase_order_lines l ON l.org_id = o.org_id AND l.po_id = o.po_id
  WHERE o.org_id = $1 AND ($2::text IS NULL OR o.status = $2)
  GROUP BY o.org_id, o.po_id, s.name
  ORDER BY o.created_at DESC
  LIMIT 25`;
const DECIDE = `
  UPDATE purchase_orders SET status = $3, decided_by = $4, decided_at = now(), decision_note = $5
  WHERE org_id = $1 AND po_id = $2 AND status = 'awaiting_approval'
  RETURNING po_id`;
const RECEIVE = `
  UPDATE purchase_orders SET status = 'received', received_by = $3, received_at = now()
  WHERE org_id = $1 AND po_id = $2 AND status = 'approved'
  RETURNING po_id`;
const RECEIVE_LINES = `
  INSERT INTO stock_movements (org_id, product_id, change, kind, po_id, note, recorded_by)
  SELECT l.org_id, l.product_id, l.quantity, 'po_received', l.po_id, $3, $4
  FROM purchase_order_lines l WHERE l.org_id = $1 AND l.po_id = $2`;

const money = (currency: string, n: number) => `${currency} ${Math.round(n).toLocaleString("en")}`;

export interface PurchaseDeps {
  inventory: ForTenant;
  state: DurableObjectStub<UserState>;
  approve: Approve;
}

export function registerPurchaseOrderTools(server: McpServer, tenant: TenantContext, deps: PurchaseDeps): void {
  const { inventory, state, approve } = deps;

  // The draft with names, costs and the supplier's name, for showing.
  async function describeDraft(draft: Draft | null): Promise<z.infer<typeof DraftView>> {
    if (!draft || draft.lines.length === 0) return { supplier: null, lines: [], total: 0, updated_at: draft?.updated_at ?? null };
    return inventory(async (db) => {
      const products = await productsBySku(db, draft.lines.map((l) => l.sku));
      const [supplier] = draft.supplier_id === null ? [] : await db.query<{ name: string }>(SUPPLIER_NAME, [draft.supplier_id]);
      const lines = draft.lines.map((l) => {
        const p = products.get(l.sku);
        const unitCost = p?.unit_cost ?? 0;
        return { sku: l.sku, name: p?.name ?? "(no longer in the catalog)", quantity: l.quantity, unit_cost: unitCost, line_total: Math.round(unitCost * l.quantity * 100) / 100 };
      });
      return { supplier: supplier?.name ?? null, lines, total: Math.round(lines.reduce((s, l) => s + l.line_total, 0) * 100) / 100, updated_at: draft.updated_at };
    });
  }

  function draftText(view: z.infer<typeof DraftView>, currency: string): string {
    if (view.lines.length === 0) return "The purchase-order draft is empty.";
    return `Draft for ${view.supplier}: ${view.lines.map((l) => `${l.sku} x ${l.quantity}`).join(", ")}; total ${money(currency, view.total)}. Submit it with submit_po_draft when it's right.`;
  }

  server.registerTool(
    "suggest_reorders",
    {
      title: "Suggest what to reorder",
      description:
        "Work out what to reorder: every product at or below its reorder point (counting what's already on order), with a suggested quantity, grouped by supplier, as a reorder form on screen where the user can change quantities and add them to the purchase-order draft. Use it for \"what should we order?\" or a weekly reorder check.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({
        currency: z.string(),
        suppliers: z.array(
          z.object({
            supplier: z.string().nullable(),
            lines: z.array(z.object({ sku: z.string(), name: z.string(), unit: z.string(), on_hand: z.number(), on_order: z.number(), reorder_point: z.number(), suggested: z.number(), unit_cost: z.number() })),
          }),
        ),
      }),
      annotations: READ_ONLY,
      _meta: { ui: { resourceUri: widget("reorder-form").uri } },
    },
    async () => {
      try {
        const { currency, low_stock_buffer } = await readSettings(inventory);
        const rows = await inventory((db) => stockRows(db, { buffer: low_stock_buffer, limit: 200 }));
        // Reorder when what's on hand plus what's coming is still at or under
        // the reorder point; order the usual quantity plus any shortfall.
        const due = rows.filter((r) => r.on_hand + r.on_order <= r.reorder_point + low_stock_buffer);
        const groups = new Map<string | null, ReturnType<typeof toLine>[]>();
        function toLine(r: (typeof rows)[number]) {
          const shortfall = Math.max(0, r.reorder_point + low_stock_buffer - r.on_hand - r.on_order);
          return { sku: r.sku, name: r.name, unit: r.unit, on_hand: r.on_hand, on_order: r.on_order, reorder_point: r.reorder_point, suggested: r.reorder_qty + shortfall, unit_cost: r.unit_cost };
        }
        for (const r of due) groups.set(r.supplier, [...(groups.get(r.supplier) ?? []), toLine(r)]);
        const suppliers = [...groups.entries()].map(([supplier, lines]) => ({ supplier, lines }));
        const text =
          due.length === 0
            ? "Nothing needs reordering: every product is above its reorder point, counting what's on order."
            : `${due.length} product(s) to reorder from ${suppliers.length} supplier(s): ${suppliers.map((s) => `${s.supplier ?? "no supplier set"} (${s.lines.map((l) => `${l.sku} x ${l.suggested}`).join(", ")})`).join("; ")}.`;
        return { content: [{ type: "text" as const, text }], structuredContent: { currency, suppliers } };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  server.registerTool(
    "add_to_po_draft",
    {
      title: "Add to the purchase-order draft",
      description:
        `Add products to this user's purchase-order draft, which is kept between messages until submitted or cleared (or 3 days unused). One draft is for one supplier: every product must come from the same supplier. Adding a SKU already in the draft adds to its quantity, unless replace is true (then quantity is set, and 0 removes the line). Up to ${DRAFT_MAX_LINES} lines.`,
      inputSchema: z.strictObject({
        items: z.array(z.object({ sku: SKU, quantity: z.number().int().min(0).max(LINE_MAX_QUANTITY) })).min(1).max(DRAFT_MAX_LINES),
        replace: z.boolean().optional().describe("Set each quantity instead of adding to it."),
      }),
      outputSchema: DraftView,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ items, replace }) => {
      try {
        const current = await state.viewDraft();
        const products = await inventory((db) => productsBySku(db, items.map((i) => i.sku)));
        const unknown = items.filter((i) => !products.has(i.sku)).map((i) => i.sku);
        if (unknown.length) return toolError(`Not in this company's catalog: ${unknown.join(", ")}. Check the SKUs with list_stock. The draft is unchanged.`);
        const suppliers = new Set(items.map((i) => products.get(i.sku)!.supplier_id));
        if (suppliers.has(null)) return toolError(`These products have no supplier set: ${items.filter((i) => products.get(i.sku)!.supplier_id === null).map((i) => i.sku).join(", ")}. A purchase order needs a supplier. The draft is unchanged.`);
        if (current && current.lines.length > 0) suppliers.add(current.supplier_id);
        if (suppliers.size > 1) {
          return toolError("One purchase order goes to one supplier, and these products come from different suppliers. Submit or clear the current draft first, then start one for the other supplier. The draft is unchanged.");
        }
        const supplierId = products.get(items[0].sku)!.supplier_id!;
        const change = await state.addToDraft({ supplier_id: supplierId, items, replace });
        if (!change.ok) return toolError(`${change.error} The draft is unchanged.`);
        const { currency } = await readSettings(inventory);
        const view = await describeDraft(change.draft);
        return { content: [{ type: "text" as const, text: draftText(view, currency) }], structuredContent: view };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  server.registerTool(
    "view_po_draft",
    {
      title: "Show the purchase-order draft",
      description: "Show this user's current purchase-order draft: supplier, lines, cost and total.",
      inputSchema: z.strictObject({}),
      outputSchema: DraftView,
      annotations: READ_ONLY,
    },
    async () => {
      try {
        const { currency } = await readSettings(inventory);
        const view = await describeDraft(await state.viewDraft());
        return { content: [{ type: "text" as const, text: draftText(view, currency) }], structuredContent: view };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  server.registerTool(
    "clear_po_draft",
    {
      title: "Clear the purchase-order draft",
      description: "Throw away this user's purchase-order draft. The server asks the user to type \"clear\" first.",
      inputSchema: z.strictObject({ ...approvalFields }),
      outputSchema: z.object({ cleared: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (input, ctx) => {
      const draft = await state.viewDraft();
      if (!draft || draft.lines.length === 0) return { content: [{ type: "text" as const, text: "There's no draft to clear." }], structuredContent: { cleared: false } };
      const approval = await approve(ctx, { tool: "clear_po_draft", args: input, word: "clear", summary: `This throws away the draft with ${draft.lines.length} line(s).` });
      if (!approval.approved) return approval.result;
      await state.clearDraft(draft.draft_id);
      return { content: [{ type: "text" as const, text: "The draft is cleared." }], structuredContent: { cleared: true } };
    },
  );

  server.registerTool(
    "submit_po_draft",
    {
      title: "Submit the purchase order",
      description:
        "Turn this user's purchase-order draft into a purchase order awaiting a manager's approval, at today's unit costs, and empty the draft. Submitting the same draft twice gives back the same order. Staff and managers may submit; only a manager can approve.",
      inputSchema: z.strictObject({ note: z.string().trim().max(500).optional().describe("A note for the supplier or the approver, optional.") }),
      outputSchema: OrderShape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: widget("po-card").uri } },
    },
    async ({ note }) => {
      const draft = await state.viewDraft();
      if (!draft || draft.lines.length === 0 || draft.supplier_id === null) return toolError("The purchase-order draft is empty. Add products with add_to_po_draft first.");
      try {
        const order = await inventory(
          async (db) => {
            await db.lockCompany();
            const [existing] = await db.query<{ po_number: string }>(ORDER_FOR_DRAFT, [draft.draft_id]);
            if (existing) return orderByNumber(db, existing.po_number);
            const products = await productsBySku(db, draft.lines.map((l) => l.sku));
            const missing = draft.lines.filter((l) => products.get(l.sku)?.supplier_id !== draft.supplier_id).map((l) => l.sku);
            if (missing.length) return { error: `These lines no longer match the draft's supplier or catalog: ${missing.join(", ")}. Fix them with add_to_po_draft (quantity 0 removes a line).` };
            const [{ po_number }] = await db.query<{ po_number: string }>(NEXT_NUMBER);
            const [{ po_id }] = await db.query<{ po_id: number }>(INSERT_ORDER, [po_number, draft.supplier_id, note ?? null, draft.draft_id, tenant.userId]);
            for (const line of draft.lines) {
              const p = products.get(line.sku)!;
              await db.query(INSERT_LINE, [po_id, p.product_id, line.quantity, p.unit_cost]);
            }
            return orderByNumber(db, po_number);
          },
          { write: true },
        );
        if (!order) return toolError("The order couldn't be read back. Check list_purchase_orders before submitting again.");
        if ("error" in order) return toolError(order.error!);
        // Only after the order is committed, and only if it is still this draft.
        await state.clearDraft(draft.draft_id);
        const { currency } = await readSettings(inventory);
        return {
          content: [{ type: "text" as const, text: `${order.po_number} for ${order.supplier} is awaiting a manager's approval: ${order.lines.length} line(s), ${money(currency, order.total)}.` }],
          structuredContent: { currency, ...publicOrder(order as OrderView) },
        };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  server.registerTool(
    "list_purchase_orders",
    {
      title: "List purchase orders",
      description: "List this company's latest purchase orders (up to 25), newest first, with supplier, status, number of lines and total. Filter by status, e.g. awaiting_approval for a manager's queue.",
      inputSchema: z.strictObject({ status: z.enum(["awaiting_approval", "approved", "rejected", "received", "cancelled"]).optional() }),
      outputSchema: z.object({
        orders: z.array(z.object({ po_number: z.string(), supplier: z.string(), status: z.string(), created_on: z.string(), lines: z.number(), total: z.number() })),
      }),
      annotations: READ_ONLY,
    },
    async ({ status }) => {
      try {
        const orders = await inventory((db) => db.query<{ po_number: string; supplier: string; status: string; created_on: string; lines: number; total: number }>(LIST_ORDERS, [status ?? null]));
        const text = orders.length === 0 ? `No purchase orders${status ? ` with status ${status}` : ""}.` : orders.map((o) => `${o.po_number} ${o.supplier} ${o.status.replace("_", " ")}`).join("; ");
        return { content: [{ type: "text" as const, text }], structuredContent: { orders } };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  server.registerTool(
    "get_purchase_order",
    {
      title: "Show a purchase order",
      description: "Show one purchase order as a card: supplier, status, lines, total, notes and dates. Use it for \"show me PO-0002\" or \"where's the tea order?\" after list_purchase_orders.",
      inputSchema: z.strictObject({ po_number: PO_NUMBER }),
      outputSchema: OrderShape,
      annotations: READ_ONLY,
      _meta: { ui: { resourceUri: widget("po-card").uri } },
    },
    async ({ po_number }) => {
      try {
        const order = await inventory((db) => orderByNumber(db, po_number));
        if (!order) return toolError(`No purchase order ${po_number} in this company. Check the number with list_purchase_orders.`);
        const { currency } = await readSettings(inventory);
        return {
          content: [{ type: "text" as const, text: `${order.po_number} for ${order.supplier}: ${order.status.replace("_", " ")}, ${order.lines.length} line(s), ${money(currency, order.total)}. ${OUTSIDE_TEXT_NOTE}` }],
          structuredContent: { currency, ...publicOrder(order) },
        };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  server.registerTool(
    "decide_purchase_order",
    {
      title: "Approve or reject a purchase order",
      description:
        "Approve or reject a purchase order that is awaiting approval. Managers only. Approving commits the company to the spend, so the server asks the user to type the order number first. Rejecting needs no confirmation. Either way the decision is final.",
      inputSchema: z.strictObject({
        po_number: PO_NUMBER,
        decision: z.enum(["approve", "reject"]),
        note: z.string().trim().max(300).optional().describe("Why, optional (shown on the order)."),
        ...approvalFields,
      }),
      outputSchema: OrderShape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: widget("po-card").uri } },
    },
    async (input, ctx) => {
      if (tenant.role !== "manager") return toolError("Forbidden (403): only a manager can approve or reject purchase orders. Ask a manager to decide on it.");
      try {
        const order = await inventory((db) => orderByNumber(db, input.po_number));
        if (!order) return toolError(`No purchase order ${input.po_number} in this company. Check the number with list_purchase_orders.`);
        if (order.status !== "awaiting_approval") return toolError(`${order.po_number} is already ${order.status.replace("_", " ")}, so it can't be decided again. Nothing was changed.`);
        const { currency } = await readSettings(inventory);
        if (input.decision === "approve") {
          const approval = await approve(ctx, {
            tool: "decide_purchase_order",
            args: input,
            word: order.po_number,
            summary: `This approves ${order.po_number} to ${order.supplier} for ${money(currency, order.total)} (${order.lines.length} line(s)).`,
          });
          if (!approval.approved) return approval.result;
        }
        const decided = await inventory(
          async (db) => {
            const [row] = await db.query(DECIDE, [order.po_id, input.decision === "approve" ? "approved" : "rejected", tenant.userId, input.note ?? null]);
            return row ? orderByNumber(db, order.po_number) : null;
          },
          { write: true },
        );
        if (!decided) return toolError(`${order.po_number} was decided by someone else a moment ago. Check it with get_purchase_order. Nothing was changed by this call.`);
        return {
          content: [{ type: "text" as const, text: `${decided.po_number} is ${decided.status}.${decided.status === "approved" ? ` Send it to ${decided.supplier}${decided.supplier_email ? ` (${decided.supplier_email})` : ""}, then record the delivery with record_po_receipt when the goods arrive.` : ""}` }],
          structuredContent: { currency, ...publicOrder(decided) },
        };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  server.registerTool(
    "record_po_receipt",
    {
      title: "Record a purchase order's delivery",
      description: "Record that an approved purchase order's goods have arrived in full: adds every line to stock and marks the order received. Staff and managers. Recording the same delivery twice changes nothing.",
      inputSchema: z.strictObject({
        po_number: PO_NUMBER,
        note: z.string().trim().max(300).optional().describe("e.g. delivery note number or condition, optional."),
      }),
      outputSchema: OrderShape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: widget("po-card").uri } },
    },
    async ({ po_number, note }) => {
      try {
        const result = await inventory(
          async (db) => {
            const order = await orderByNumber(db, po_number);
            if (!order) return { error: `No purchase order ${po_number} in this company. Check the number with list_purchase_orders.` };
            if (order.status === "received") return { error: `${po_number} was already received on ${order.received_at?.slice(0, 10)}. Nothing was changed.` };
            if (order.status !== "approved") return { error: `${po_number} is ${order.status.replace("_", " ")}; only an approved order can be received. Nothing was changed.` };
            const [row] = await db.query(RECEIVE, [order.po_id, tenant.userId]);
            if (!row) return { error: `${po_number} changed a moment ago. Check it with get_purchase_order.` };
            await db.query(RECEIVE_LINES, [order.po_id, note ?? null, tenant.userId]);
            return orderByNumber(db, po_number);
          },
          { write: true },
        );
        if (!result) return toolError("The order couldn't be read back. Check it with get_purchase_order.");
        if ("error" in result) return toolError(result.error!);
        const { currency } = await readSettings(inventory);
        return {
          content: [{ type: "text" as const, text: `${result.po_number} received: ${result.lines.map((l) => `${l.sku} +${l.quantity}`).join(", ")} added to stock.` }],
          structuredContent: { currency, ...publicOrder(result) },
        };
      } catch (error) {
        return databaseError(error);
      }
    },
  );
}
