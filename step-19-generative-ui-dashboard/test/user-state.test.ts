// Step 11: the UserState Durable Object. A draft order built over several
// calls, submitted once, an exact per-user write limit, and an alarm that
// clears stale drafts. Every object is named from the verified company and
// user, so these tests also check that two companies never share one.
import { env } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tenantObjectName } from "../src/tenant";
import { type UserState, userStateFor, WRITE_LIMIT } from "../src/user-state";
import { addMember, type Caller, callTool, deleteSales, mintToken, newUser, ownerSql, seedSales } from "./helpers";

// Two seeded users, so the draft tests' write calls never use up the
// naming tests' rate limit (they would share one object otherwise).
let rep: Caller;
let namer: Caller;
let customerId = 0;
let namerCustomerId = 0;

async function karachiFoods(orgId: string): Promise<number> {
  const [row] = await ownerSql().query("SELECT customer_id FROM customers WHERE org_id = $1 AND name = 'Karachi Foods'", [orgId]);
  return Number(row.customer_id);
}

beforeAll(async () => {
  rep = await newUser("rep");
  namer = await newUser("namer");
  await seedSales(rep.orgId);
  await seedSales(namer.orgId);
  customerId = await karachiFoods(rep.orgId);
  namerCustomerId = await karachiFoods(namer.orgId);
});

afterAll(async () => {
  await deleteSales(rep.orgId);
  await deleteSales(namer.orgId);
});

interface DraftShape {
  draft_id: string;
  customer_id: number | null;
  lines: { sku: string; quantity: number }[];
}

async function draftOf(caller: Caller): Promise<DraftShape | null> {
  const result = await callTool(caller, "view_draft", {});
  expect(result.isError, result.content[0]?.text).toBeFalsy();
  return (result.structuredContent as { draft: DraftShape | null }).draft;
}

async function countOrders(orgId: string): Promise<number> {
  const [row] = await ownerSql().query("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [orgId]);
  return Number(row.n);
}

describe("object names", () => {
  it("come from the company and the user, so one user in two companies gets two objects", () => {
    expect(tenantObjectName({ orgId: "org-a", userId: "u1" })).toBe("org:org-a:user:u1");
    expect(tenantObjectName({ orgId: "org-a", userId: "u1" })).not.toBe(tenantObjectName({ orgId: "org-b", userId: "u1" }));
  });

  it("never lets two companies share a draft, even for the same user id", async () => {
    const inA = userStateFor(env.USER_STATE, { orgId: "same-user-org-a", userId: "same-user" });
    const inB = userStateFor(env.USER_STATE, { orgId: "same-user-org-b", userId: "same-user" });
    const change = await inA.addToDraft({ customer_id: 7, items: [{ sku: "RICE-5", quantity: 2 }] });
    expect(change.ok).toBe(true);
    expect(await inB.viewDraft()).toBeNull();
    expect((await inA.viewDraft())?.lines).toEqual([{ sku: "RICE-5", quantity: 2 }]);
  });

  it("keeps a real user's draft in the company they connected with", async () => {
    // One person, member of two companies, with a token for each.
    const other = await newUser("other-company");
    await addMember(other.orgId, namer.userId, "member");
    const namerInOther: Caller = { ...namer, orgId: other.orgId, token: await mintToken(namer.userId, other.orgId) };

    const added = await callTool(namer, "add_to_draft", { customer_id: namerCustomerId, items: [{ sku: "TEA-950", quantity: 1 }] });
    expect(added.isError, added.content[0]?.text).toBeFalsy();
    expect(await draftOf(namerInOther)).toBeNull();
    await callTool(namer, "clear_draft", {});
  });

  it("can't be chosen through tool input", async () => {
    const result = await callTool(namer, "view_draft", { org_id: "someone-else", user_id: "someone" });
    expect(result.isError).toBe(true);
    for (const tool of ["add_to_draft", "submit_draft", "clear_draft"]) {
      const sneaky = await callTool(namer, tool, { user_id: "someone-else", items: [{ sku: "RICE-5", quantity: 1 }] });
      expect(sneaky.isError, tool).toBe(true);
    }
  });
});

describe("the draft order", () => {
  it("is built over several calls, adding to lines already there", async () => {
    await callTool(rep, "clear_draft", {});
    expect((await callTool(rep, "add_to_draft", { items: [{ sku: "rice-5", quantity: 3 }] })).isError).toBeFalsy();
    expect((await callTool(rep, "add_to_draft", { customer_id: customerId, items: [{ sku: "MASALA-50", quantity: 4 }] })).isError).toBeFalsy();
    expect((await callTool(rep, "add_to_draft", { items: [{ sku: "RICE-5", quantity: 2 }] })).isError).toBeFalsy();

    const draft = await draftOf(rep);
    expect(draft?.customer_id).toBe(customerId);
    expect(draft?.lines).toEqual([
      { sku: "RICE-5", quantity: 5 },
      { sku: "MASALA-50", quantity: 4 },
    ]);
  });

  it("can set or remove a line with replace", async () => {
    await callTool(rep, "add_to_draft", { items: [{ sku: "RICE-5", quantity: 1 }], replace: true });
    await callTool(rep, "add_to_draft", { items: [{ sku: "MASALA-50", quantity: 0 }], replace: true });
    expect((await draftOf(rep))?.lines).toEqual([{ sku: "RICE-5", quantity: 1 }]);
  });

  it("refuses SKUs and customers this company doesn't have, and keeps the draft as it was", async () => {
    const before = await draftOf(rep);
    const badSku = await callTool(rep, "add_to_draft", { items: [{ sku: "NOT-A-SKU", quantity: 1 }] });
    expect(badSku.isError, "unknown SKU").toBe(true);
    expect(badSku.content[0].text).toMatch(/Unknown SKU: NOT-A-SKU/);
    const badCustomer = await callTool(rep, "add_to_draft", { customer_id: 999_999_999 });
    expect(badCustomer.isError, "unknown customer").toBe(true);
    expect(await draftOf(rep)).toEqual(before);
  });

  it("is submitted as one order in Neon, then cleared", async () => {
    const before = await countOrders(rep.orgId);
    const draft = await draftOf(rep);
    const result = await callTool(rep, "submit_draft", {});
    expect(result.isError, result.content[0]?.text).toBeFalsy();
    const order = result.structuredContent as { order_no: string; already_saved: boolean; lines: { sku: string; quantity: number }[]; total: number };
    expect(order.already_saved).toBe(false);
    expect(order.order_no).toMatch(/^SO-\d+$/);
    expect(order.lines.map((l) => [l.sku, l.quantity])).toEqual([["RICE-5", 1]]);
    expect(await countOrders(rep.orgId)).toBe(before + 1);
    const [saved] = await ownerSql().query("SELECT draft_id::text AS draft_id FROM orders WHERE org_id = $1 AND order_no = $2", [rep.orgId, order.order_no]);
    expect(saved.draft_id).toBe(draft?.draft_id);
    expect(await draftOf(rep)).toBeNull();
  });

  // These two use the second user, to stay well under the write limit.
  it("is never recorded twice when the draft survives a submit (a retry after a dropped connection)", async () => {
    await callTool(namer, "add_to_draft", { customer_id: namerCustomerId, items: [{ sku: "TEA-950", quantity: 2 }] });
    const draft = (await draftOf(namer))!;
    const first = await callTool(namer, "submit_draft", {});
    expect(first.isError, first.content[0]?.text).toBeFalsy();
    const count = await countOrders(namer.orgId);

    // Put the same draft back, as if the order saved but the clear never ran.
    const stub = userStateFor(env.USER_STATE, namer);
    await runInDurableObject(stub, async (_instance: UserState, state) => {
      state.storage.sql.exec("INSERT INTO draft (id, draft_id, customer_id, updated_at) VALUES (1, ?, ?, ?)", draft.draft_id, namerCustomerId, Date.now());
      state.storage.sql.exec("INSERT INTO draft_line (sku, quantity, position) VALUES ('TEA-950', 2, 0)");
    });

    const retry = await callTool(namer, "submit_draft", {});
    expect(retry.isError, retry.content[0]?.text).toBeFalsy();
    const again = retry.structuredContent as { order_no: string; already_saved: boolean };
    expect(again.already_saved).toBe(true);
    expect(again.order_no).toBe((first.structuredContent as { order_no: string }).order_no);
    expect(await countOrders(namer.orgId)).toBe(count);
    expect(await draftOf(namer)).toBeNull();
  });

  it("explains what's missing before it submits", async () => {
    expect((await callTool(namer, "submit_draft", {})).content[0].text).toMatch(/draft is empty/);
    const stub = userStateFor(env.USER_STATE, namer);
    await stub.addToDraft({ items: [{ sku: "RICE-5", quantity: 1 }] });
    expect((await callTool(namer, "submit_draft", {})).content[0].text).toMatch(/no customer/);
    await callTool(namer, "clear_draft", {});
  });
});

describe("the per-user write limit", () => {
  it(`lets exactly ${WRITE_LIMIT} of many truly simultaneous calls through`, async () => {
    const stub = userStateFor(env.USER_STATE, { orgId: "limit-org", userId: "limit-user" });
    const verdicts = await Promise.all(Array.from({ length: WRITE_LIMIT + 15 }, () => stub.checkWrite()));
    expect(verdicts.filter((v) => v.allowed)).toHaveLength(WRITE_LIMIT);
    const refused = verdicts.find((v) => !v.allowed);
    expect(refused).toMatchObject({ allowed: false, limit: WRITE_LIMIT });
  });

  it("counts each user separately", async () => {
    const one = userStateFor(env.USER_STATE, { orgId: "limit-org", userId: "first" });
    const two = userStateFor(env.USER_STATE, { orgId: "limit-org", userId: "second" });
    await Promise.all(Array.from({ length: WRITE_LIMIT }, () => one.checkWrite()));
    expect((await one.checkWrite()).allowed).toBe(false);
    expect((await two.checkWrite()).allowed).toBe(true);
  });

  it("opens again once the oldest call leaves the window", async () => {
    const stub = userStateFor(env.USER_STATE, { orgId: "limit-org", userId: "window" });
    for (let i = 0; i < 3; i++) expect((await stub.checkWrite(3, 200)).allowed).toBe(true);
    expect((await stub.checkWrite(3, 200)).allowed).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect((await stub.checkWrite(3, 200)).allowed).toBe(true);
  });

  it("returns a clear, recoverable error from write tools and leaves read tools alone", async () => {
    const busy = await newUser("busy");
    const results = await Promise.all(Array.from({ length: WRITE_LIMIT + 3 }, () => callTool(busy, "clear_draft", {})));
    const refused = results.filter((r) => r.isError);
    expect(refused).toHaveLength(3);
    expect(refused[0].content[0].text).toMatch(/Rate limit reached: at most 20 changes per minute/);
    expect(refused[0].content[0].text).toMatch(/Wait \d+ second\(s\), then try this call again/);
    // Read-only tools are never counted.
    const read = await callTool(busy, "view_draft", {});
    expect(read.isError).toBeFalsy();
  });
});

describe("the alarm that clears stale drafts", () => {
  it("clears a draft untouched for a day", async () => {
    const stub = userStateFor(env.USER_STATE, { orgId: "alarm-org", userId: "idle" });
    await stub.addToDraft({ customer_id: 1, items: [{ sku: "RICE-5", quantity: 1 }] });
    await runInDurableObject(stub, async (_instance: UserState, state) => {
      state.storage.sql.exec("UPDATE draft SET updated_at = ?", Date.now() - 25 * 60 * 60 * 1000);
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await stub.viewDraft()).toBeNull();
  });

  it("keeps a recent draft and sets a new alarm for it", async () => {
    const stub = userStateFor(env.USER_STATE, { orgId: "alarm-org", userId: "busy" });
    await stub.addToDraft({ customer_id: 1, items: [{ sku: "RICE-5", quantity: 1 }] });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect((await stub.viewDraft())?.lines).toEqual([{ sku: "RICE-5", quantity: 1 }]);
    const next = await runInDurableObject(stub, (_instance: UserState, state) => state.storage.getAlarm());
    expect(next).toBeGreaterThan(Date.now());
  });
});
