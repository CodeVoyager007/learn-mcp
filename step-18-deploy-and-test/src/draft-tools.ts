import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { type Approve, approvalFields } from "./approvals";
import { OrderInputError, recordOrder } from "./order-tools";
import type { ForTenant } from "./sales-db";
import { databaseError, toolError } from "./tool-result";
import { type Draft, DRAFT_MAX_LINES, LINE_MAX_QUANTITY, type UserState } from "./user-state";

// Step 11: a draft order built over several messages. The draft lives in the
// caller's own UserState Durable Object (the stub passed in was named from
// the verified company and user), so it survives between messages and no
// tool input can point at anyone else's draft.
//
// Only submit_draft writes to Neon, through the same recordOrder() that
// create_order uses.

const DraftLineSchema = z.object({ sku: z.string(), quantity: z.number() });
const DraftSchema = z.object({
  draft_id: z.string(),
  customer_id: z.number().nullable(),
  lines: z.array(DraftLineSchema),
  updated_at: z.string(),
});
const DraftResult = z.object({ draft: DraftSchema.nullable() });

const WRITE_LOCAL = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;

function describeDraft(draft: Draft | null): string {
  if (!draft || draft.lines.length === 0) return "The draft is empty.";
  const customer = draft.customer_id === null ? "no customer yet" : `customer ${draft.customer_id}`;
  const lines = draft.lines.map((l) => `${l.sku} x ${l.quantity}`).join(", ");
  return `Draft for ${customer}: ${draft.lines.length} line(s): ${lines}.`;
}

export function registerDraftTools(
  server: McpServer,
  sales: ForTenant,
  state: DurableObjectStub<UserState>,
  afterOrder: () => Promise<void> = async () => {},
  approve?: Approve,
): void {
  server.registerTool(
    "add_to_draft",
    {
      title: "Add to the draft order",
      description:
        "Add products to the user's draft order, which is kept between messages until it is submitted or cleared. Nothing is recorded yet. Give customer_id to set or change the draft's customer, and one line per product with its SKU and quantity. A SKU already in the draft gets the quantity added; set replace to true to set the quantity instead (0 removes the line). Use view_draft to show the draft and submit_draft to record it as an order.",
      inputSchema: z
        .strictObject({
          customer_id: z.number().int().positive().max(2_147_483_647).optional().describe("The customer's id, as list_orders shows it. Leave out to keep the draft's customer."),
          items: z
            .array(
              z.object({
                sku: z.string().trim().min(1).max(40).describe("Product SKU, e.g. RICE-5."),
                quantity: z.number().int().min(0).max(LINE_MAX_QUANTITY).describe(`Units to add, up to ${LINE_MAX_QUANTITY}. 0 only with replace, to remove the line.`),
              }),
            )
            .max(DRAFT_MAX_LINES)
            .default([])
            .describe(`Lines to add, up to ${DRAFT_MAX_LINES}.`),
          replace: z.boolean().default(false).describe("true sets each given SKU's quantity instead of adding to it."),
        })
        .refine((i) => i.customer_id !== undefined || i.items.length > 0, { message: "Give a customer_id, at least one item, or both." })
        .refine((i) => i.replace || i.items.every((l) => l.quantity > 0), { message: "Quantity 0 only removes a line with replace set to true." })
        .refine((i) => new Set(i.items.map((l) => l.sku.toUpperCase())).size === i.items.length, {
          message: "Each SKU may appear only once per call; add the quantities together instead.",
        }),
      outputSchema: DraftResult,
      annotations: WRITE_LOCAL,
    },
    async (input) => {
      const items = input.items.map((l) => ({ sku: l.sku.toUpperCase(), quantity: l.quantity }));
      // Check the customer and SKUs against this company's data now, so the
      // draft only ever holds things that exist. submit_draft checks again,
      // because the catalog can change while a draft waits.
      try {
        const problem = await sales(async (db) => {
          if (input.customer_id !== undefined) {
            const [customer] = await db.query("SELECT 1 FROM customers WHERE org_id = $1 AND customer_id = $2", [input.customer_id]);
            if (!customer) return `Customer ${input.customer_id} not found. Use list_orders to find the customer's id.`;
          }
          const wanted = items.filter((l) => l.quantity > 0).map((l) => l.sku);
          if (wanted.length === 0) return null;
          const found = await db.query<{ sku: string }>("SELECT sku FROM products WHERE org_id = $1 AND sku = ANY($2::text[])", [wanted]);
          const missing = wanted.filter((s) => !found.some((f) => f.sku === s));
          return missing.length > 0 ? `Unknown SKU: ${missing.join(", ")}. Use find_products or get_sales_summary with group_by product to see this company's SKUs.` : null;
        });
        if (problem) return toolError(problem);
      } catch (error) {
        return databaseError(error);
      }
      const change = await state.addToDraft({ customer_id: input.customer_id, items, replace: input.replace });
      if (!change.ok) return toolError(change.error);
      return {
        content: [{ type: "text" as const, text: `${describeDraft(change.draft)} Nothing is recorded until submit_draft.` }],
        structuredContent: { draft: change.draft },
      };
    },
  );

  server.registerTool(
    "view_draft",
    {
      title: "View the draft order",
      description: "Show the user's current draft order: its customer and lines. Read only. Returns draft null when there is no draft.",
      inputSchema: z.strictObject({}),
      outputSchema: DraftResult,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      const draft = await state.viewDraft();
      return { content: [{ type: "text" as const, text: describeDraft(draft) }], structuredContent: { draft } };
    },
  );

  server.registerTool(
    "clear_draft",
    {
      title: "Clear the draft order",
      description: "Throw away the user's draft order. Nothing recorded in the database changes. The server asks the user to type clear first, because the draft can't be brought back.",
      inputSchema: z.strictObject({ ...approvalFields }),
      outputSchema: z.object({ cleared: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (input, ctx) => {
      const draft = await state.viewDraft();
      if (!draft) return { content: [{ type: "text" as const, text: "There was no draft to clear." }], structuredContent: { cleared: false } };
      if (approve) {
        const lines = draft.lines.length;
        const approval = await approve(ctx, {
          tool: "clear_draft",
          args: input,
          word: "clear",
          summary: `This throws away the draft order with ${lines} line(s). It can't be brought back.`,
        });
        if (!approval.approved) return approval.result;
      }
      const cleared = await state.clearDraft(draft.draft_id);
      return {
        content: [{ type: "text" as const, text: cleared ? "Draft cleared." : "There was no draft to clear." }],
        structuredContent: { cleared },
      };
    },
  );

  server.registerTool(
    "submit_draft",
    {
      title: "Submit the draft as an order",
      description:
        "Record the user's draft order as a real sales order, priced at today's list prices, then clear the draft. The draft needs a customer and at least one line. Confirm the customer, products and quantities with the user before calling. Safe to call again after an error: a draft is never recorded twice.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({
        order_id: z.number(),
        order_no: z.string(),
        ordered_on: z.string(),
        customer_id: z.number(),
        customer: z.string(),
        lines: z.array(z.object({ sku: z.string(), name: z.string(), quantity: z.number(), unit_price: z.number(), line_total: z.number() })),
        total: z.number(),
        already_saved: z.boolean(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      const draft = await state.viewDraft();
      if (!draft || draft.lines.length === 0) return toolError("The draft is empty. Use add_to_draft to add products first.");
      if (draft.customer_id === null) return toolError("The draft has no customer. Call add_to_draft with a customer_id first.");
      let order;
      try {
        // The draft id makes this safe to retry: a second submit of the same
        // draft finds the order already saved and returns it.
        order = await recordOrder(sales, { customer_id: draft.customer_id, items: draft.lines }, draft.draft_id);
      } catch (error) {
        if (error instanceof OrderInputError) return toolError(`${error.message} Fix the draft with add_to_draft, then submit again.`);
        return databaseError(error);
      }
      // Only now, with the order saved, and only if it is still this draft.
      await state.clearDraft(draft.draft_id);
      if (!order.already_saved) await afterOrder();
      const lead = order.already_saved ? `This draft was already recorded as order ${order.order_no}; nothing new was created.` : `Created order ${order.order_no}`;
      const text = `${lead} for ${order.customer} on ${order.ordered_on}: ${order.lines.length} line(s), total PKR ${order.total}. The draft is cleared.\n${JSON.stringify(order.lines)}`;
      return { content: [{ type: "text" as const, text }], structuredContent: order };
    },
  );
}
