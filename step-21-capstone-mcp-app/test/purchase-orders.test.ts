// Purchasing end to end: suggestions, a draft built over several calls in the
// user's Durable Object, one order per draft (even on a retry), a manager's
// typed approval, and receiving the goods into stock exactly once.
import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runInDurableObject } from "cloudflare:test";
import { type UserState, userStateFor } from "../src/user-state";
import { addMember, type Caller, callApproved, callTool, clearInventory, mintToken, newUser, onHandOf, ownerSql, seedInventory } from "./helpers";

let manager: Caller;
let staff: Caller;

beforeAll(async () => {
  manager = await newUser("po-manager");
  const s = await newUser("po-staff");
  await addMember(manager.orgId, s.userId, "member");
  staff = { ...s, orgId: manager.orgId, token: await mintToken(s.userId, manager.orgId) };
  await seedInventory(manager.orgId, manager.userId);
});

afterAll(async () => {
  await clearInventory(manager.orgId);
});

const countOrders = async (orgId: string) => Number((await ownerSql().query("SELECT count(*)::int AS n FROM purchase_orders WHERE org_id = $1", [orgId]))[0].n);

describe("suggest_reorders", () => {
  it("suggests the reorder quantity plus any shortfall, grouped by supplier, counting what's on order", async () => {
    const result = await callTool(staff, "suggest_reorders", {});
    const groups = result.structuredContent!.suppliers as { supplier: string | null; lines: { sku: string; suggested: number }[] }[];
    const bySku = Object.fromEntries(groups.flatMap((g) => g.lines.map((l) => [l.sku, { ...l, supplier: g.supplier }])));
    // RICE-5: 35 on hand, reorder at 40, reorder qty 100 -> 100 + 5.
    expect(bySku["RICE-5"]).toMatchObject({ suggested: 105, supplier: "Indus Grains" });
    // TEA-950 is low (15) but PO-0002 already brings 48, so it isn't suggested again.
    expect(bySku["TEA-950"]).toBeUndefined();
    // LBL-A4 has no supplier: listed, so a manager can fix it.
    expect(bySku["LBL-A4"]).toMatchObject({ supplier: null });
  });
});

describe("the purchase-order draft", () => {
  it("is built over several calls, one supplier only, and shows costs", async () => {
    await callTool(staff, "add_to_po_draft", { items: [{ sku: "RICE-5", quantity: 100 }] });
    const second = await callTool(staff, "add_to_po_draft", { items: [{ sku: "RICE-5", quantity: 5 }, { sku: "DAAL-1", quantity: 60 }] });
    expect(second.isError, second.content[0].text).toBeFalsy();
    expect(second.structuredContent).toMatchObject({
      supplier: "Indus Grains",
      lines: [
        { sku: "RICE-5", quantity: 105, unit_cost: 1650 },
        { sku: "DAAL-1", quantity: 60, unit_cost: 420 },
      ],
      total: 105 * 1650 + 60 * 420,
    });
    const mixed = await callTool(staff, "add_to_po_draft", { items: [{ sku: "BOX-S", quantity: 500 }] });
    expect(mixed.content[0].text).toMatch(/One purchase order goes to one supplier/);
    expect((await callTool(staff, "add_to_po_draft", { items: [{ sku: "LBL-A4", quantity: 5 }] })).content[0].text).toMatch(/no supplier set/);
    expect((await callTool(staff, "add_to_po_draft", { items: [{ sku: "GHOST-1", quantity: 5 }] })).content[0].text).toMatch(/Not in this company's catalog/);
    const view = await callTool(staff, "view_po_draft", {});
    expect((view.structuredContent!.lines as unknown[]).length).toBe(2);
  });

  it("is kept for this user only: the manager's draft is separate", async () => {
    expect((await callTool(manager, "view_po_draft", {})).structuredContent).toMatchObject({ lines: [] });
  });

  it("becomes one order awaiting approval, and the draft empties", async () => {
    const before = await countOrders(manager.orgId);
    const result = await callTool(staff, "submit_po_draft", { note: "Weekly top-up" });
    expect(result.isError, result.content[0].text).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ po_number: "PO-0003", supplier: "Indus Grains", status: "awaiting_approval", note: "Weekly top-up", currency: "PKR" });
    expect(await countOrders(manager.orgId)).toBe(before + 1);
    expect((await callTool(staff, "view_po_draft", {})).structuredContent).toMatchObject({ lines: [] });
    expect((await callTool(staff, "submit_po_draft", {})).content[0].text).toMatch(/draft is empty/);
  });

  it("is never recorded twice when the draft survives a submit (a retry after a dropped connection)", async () => {
    const stub = userStateFor(env.USER_STATE, staff);
    await callTool(staff, "add_to_po_draft", { items: [{ sku: "BOX-S", quantity: 500 }] });
    const draft = await stub.viewDraft();
    const first = await callTool(staff, "submit_po_draft", {});
    expect(first.structuredContent).toMatchObject({ po_number: "PO-0004", supplier: "Clifton Packaging" });
    // Put the very same draft (same draft_id) back, as if the clear after
    // the commit never happened, then submit again.
    await runInDurableObject(stub, async (_instance: UserState, state) => {
      state.storage.sql.exec("INSERT INTO draft (id, draft_id, supplier_id, updated_at) VALUES (1, ?, ?, ?)", draft!.draft_id, draft!.supplier_id, Date.now());
      state.storage.sql.exec("INSERT INTO draft_line (sku, quantity, position) VALUES (?, ?, 0)", "BOX-S", 500);
    });
    const before = await countOrders(manager.orgId);
    const again = await callTool(staff, "submit_po_draft", {});
    expect(again.structuredContent).toMatchObject({ po_number: "PO-0004" });
    expect(await countOrders(manager.orgId)).toBe(before);
    expect(await stub.viewDraft()).toBeNull();
  });

  it("asks before clearing, and clears on the typed word", async () => {
    await callTool(staff, "add_to_po_draft", { items: [{ sku: "TAPE-48", quantity: 72 }] });
    const asked = await callTool(staff, "clear_po_draft", {});
    expect(asked.content[0].text).toMatch(/type "clear"/);
    expect((await callApproved(staff, "clear_po_draft", {})).structuredContent).toEqual({ cleared: true });
  });
});

describe("approval and receiving", () => {
  it("lets only a manager decide, and approving needs the order number typed", async () => {
    expect((await callTool(staff, "decide_purchase_order", { po_number: "PO-0003", decision: "approve" })).content[0].text).toMatch(/403/);
    const asked = await callTool(manager, "decide_purchase_order", { po_number: "PO-0003", decision: "approve" });
    expect(asked.content[0].text).toMatch(/approves PO-0003 to Indus Grains for PKR 198,450/);
    expect(asked.content[0].text).toMatch(/type "PO-0003"/);
    const wrong = await callTool(manager, "decide_purchase_order", {
      po_number: "PO-0003",
      decision: "approve",
      confirmation_token: /confirmation_token: (\S+)/.exec(asked.content[0].text)![1],
      confirm_text: "PO-0004",
    });
    expect(wrong.isError).toBe(true);
    const approved = await callApproved(manager, "decide_purchase_order", { po_number: "PO-0003", decision: "approve", note: "OK" });
    expect(approved.structuredContent).toMatchObject({ status: "approved", decision_note: "OK" });
    expect((await callTool(manager, "decide_purchase_order", { po_number: "PO-0003", decision: "reject" })).content[0].text).toMatch(/already approved/);
  });

  it("rejects without a typed word", async () => {
    const result = await callTool(manager, "decide_purchase_order", { po_number: "PO-0004", decision: "reject", note: "Too many boxes" });
    expect(result.structuredContent).toMatchObject({ status: "rejected" });
  });

  it("receives an approved order into stock once, and refuses the rest", async () => {
    const rice = await onHandOf(manager.orgId, "RICE-5");
    expect((await callTool(staff, "record_po_receipt", { po_number: "PO-0002" })).content[0].text).toMatch(/only an approved order can be received/);
    const received = await callTool(staff, "record_po_receipt", { po_number: "PO-0003", note: "DN 5521" });
    expect(received.structuredContent).toMatchObject({ status: "received" });
    expect(await onHandOf(manager.orgId, "RICE-5")).toBe(rice + 105);
    const twice = await callTool(staff, "record_po_receipt", { po_number: "PO-0003" });
    expect(twice.content[0].text).toMatch(/already received/);
    expect(await onHandOf(manager.orgId, "RICE-5")).toBe(rice + 105);
  });

  it("lists orders by status and shows one as a card", async () => {
    const waiting = (await callTool(manager, "list_purchase_orders", { status: "awaiting_approval" })).structuredContent!.orders as { po_number: string }[];
    expect(waiting.map((o) => o.po_number)).toEqual(["PO-0002"]);
    const card = await callTool(manager, "get_purchase_order", { po_number: "po-0002" });
    expect(card.structuredContent).toMatchObject({ po_number: "PO-0002", supplier: "Margalla Tea Co", status: "awaiting_approval" });
    expect((card.structuredContent!.lines as unknown[]).length).toBe(2);
  });
});
