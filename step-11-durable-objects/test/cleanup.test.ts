// Step 11: the alarm a UserState sets to tidy itself up. runDurableObjectAlarm
// fires that alarm right away, the way Cloudflare would when its time came.
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { callTool, refillWrites } from "./helpers";
import { seedCompany } from "./sales-db";
import { newUser, type TestUser } from "./users";
import { DRAFT_TTL_MS, userState, type Bucket, type Draft } from "../src/user-state";

const DAY = DRAFT_TTL_MS;
const storageOf = (who: TestUser) =>
  runInDurableObject(userState(who), async (_i, state) => ({ keys: [...(await state.storage.list()).keys()], alarm: await state.storage.getAlarm() }));
// Move the draft's last change into the past, as if the rep walked away.
const ageDraft = (who: TestUser, ms: number) =>
  runInDurableObject(userState(who), async (_i, state) => {
    const d = (await state.storage.get<Draft>("draft"))!;
    await state.storage.put("draft", { ...d, updatedAt: d.updatedAt - ms });
  });
const ageBucket = (who: TestUser, ms: number) =>
  runInDurableObject(userState(who), async (_i, state) => {
    const b = (await state.storage.get<Bucket>("writes"))!;
    await state.storage.put("writes", { ...b, at: b.at - ms });
  });

let rep: TestUser;
beforeAll(async () => {
  rep = await newUser("cleanup-rep");
  await seedCompany(rep.orgId);
});

describe("the clean-up alarm", () => {
  it("moves 24 hours out on every change to the draft", async () => {
    await refillWrites(rep);
    const before = Date.now();
    await callTool("add_to_order_draft", { items: [{ sku: "OIL-CAN-5", quantity: 1 }] }, rep);
    const { alarm } = await storageOf(rep);
    expect(alarm).toBeGreaterThanOrEqual(before + DAY);
    expect(alarm).toBeLessThanOrEqual(Date.now() + DAY);
  });

  it("keeps a draft touched within the day, and points the alarm at its own 24 hours", async () => {
    await ageDraft(rep, DAY - 60_000);
    expect(await runDurableObjectAlarm(userState(rep))).toBe(true);
    const lines = (await callTool("view_order_draft", {}, rep)).result!.structuredContent?.lines as unknown[];
    expect(lines).toHaveLength(1);
    expect((await storageOf(rep)).alarm).toBeGreaterThan(Date.now());
  });

  it("drops a draft left for a day, and the empty object goes away", async () => {
    await ageDraft(rep, DAY);
    await ageBucket(rep, DAY);
    expect(await runDurableObjectAlarm(userState(rep))).toBe(true);
    expect(await storageOf(rep)).toEqual({ keys: [], alarm: null });
    expect((await callTool("view_order_draft", {}, rep)).result!.structuredContent?.lines).toEqual([]);
  });

  it("holds on to a bucket that is still refilling, so the limit stays exact", async () => {
    const writer = await newUser("cleanup-writer");
    await userState(writer).spendWriteToken();
    // No draft, so only the bucket keeps the object; a stale draft is not the case here.
    expect(await runDurableObjectAlarm(userState(writer))).toBe(true);
    expect((await storageOf(writer)).keys).toEqual(["writes"]);
    // A minute later it is full again, so the next alarm empties the object.
    await ageBucket(writer, 60_000);
    expect(await runDurableObjectAlarm(userState(writer))).toBe(true);
    expect(await storageOf(writer)).toEqual({ keys: [], alarm: null });
  });

  it("sets an alarm even for someone who only writes, so no bucket is left behind", async () => {
    const writer = await newUser("cleanup-writer-2");
    await userState(writer).spendWriteToken();
    expect((await storageOf(writer)).alarm).not.toBeNull();
  });

  it("drops the stale draft and keeps the bucket in use", async () => {
    const both = await newUser("cleanup-both");
    await seedCompany(both.orgId);
    await callTool("add_to_order_draft", { items: [{ sku: "OIL-CAN-5", quantity: 1 }] }, both);
    await ageDraft(both, DAY);
    expect(await runDurableObjectAlarm(userState(both))).toBe(true);
    expect((await storageOf(both)).keys).toEqual(["writes"]);
  });
});
