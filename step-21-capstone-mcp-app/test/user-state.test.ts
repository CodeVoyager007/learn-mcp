// The UserState Durable Object: named from the verified company and user,
// an exact per-user write limit, and an alarm that clears a purchase-order
// draft left unused for three days. The draft's purchasing flow itself is in
// test/purchase-orders.test.ts.
import { env } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { tenantObjectName } from "../src/tenant";
import { DRAFT_IDLE_MS, type UserState, userStateFor, WRITE_LIMIT } from "../src/user-state";
import { callTool, newUser } from "./helpers";

describe("object names", () => {
  it("come from the company and the user, so one user in two companies gets two objects", () => {
    expect(tenantObjectName({ orgId: "org-a", userId: "u1" })).toBe("org:org-a:user:u1");
    expect(tenantObjectName({ orgId: "org-a", userId: "u1" })).not.toBe(tenantObjectName({ orgId: "org-b", userId: "u1" }));
  });

  it("never lets two companies share a draft, even for the same user id", async () => {
    const inA = userStateFor(env.USER_STATE, { orgId: "draft-a", userId: "same-user" });
    const inB = userStateFor(env.USER_STATE, { orgId: "draft-b", userId: "same-user" });
    const change = await inA.addToDraft({ supplier_id: 7, items: [{ sku: "RICE-5", quantity: 2 }] });
    expect(change.ok).toBe(true);
    expect(await inB.viewDraft()).toBeNull();
  });
});

describe("the per-user write limit", () => {
  it(`lets exactly ${WRITE_LIMIT} of many truly simultaneous calls through`, async () => {
    const stub = userStateFor(env.USER_STATE, { orgId: "limit-org", userId: "limit-user" });
    const verdicts = await Promise.all(Array.from({ length: WRITE_LIMIT + 15 }, () => stub.checkWrite()));
    expect(verdicts.filter((v) => v.allowed)).toHaveLength(WRITE_LIMIT);
    expect(verdicts.find((v) => !v.allowed)).toMatchObject({ allowed: false, limit: WRITE_LIMIT });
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
    const results = await Promise.all(Array.from({ length: WRITE_LIMIT + 3 }, () => callTool(busy, "clear_po_draft", {})));
    const refused = results.filter((r) => r.isError);
    expect(refused).toHaveLength(3);
    expect(refused[0].content[0].text).toMatch(/Rate limit reached: at most 20 changes per minute/);
    expect((await callTool(busy, "view_po_draft", {})).isError).toBeFalsy();
  });
});

describe("the alarm that clears stale drafts", () => {
  it("clears a draft untouched for three days", async () => {
    const stub = userStateFor(env.USER_STATE, { orgId: "alarm-org", userId: "idle" });
    await stub.addToDraft({ supplier_id: 1, items: [{ sku: "RICE-5", quantity: 1 }] });
    await runInDurableObject(stub, async (_instance: UserState, state) => {
      state.storage.sql.exec("UPDATE draft SET updated_at = ?", Date.now() - DRAFT_IDLE_MS - 60_000);
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await stub.viewDraft()).toBeNull();
  });

  it("keeps a recent draft and sets a new alarm for it", async () => {
    const stub = userStateFor(env.USER_STATE, { orgId: "alarm-org", userId: "recent" });
    await stub.addToDraft({ supplier_id: 1, items: [{ sku: "RICE-5", quantity: 1 }] });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect((await stub.viewDraft())?.lines).toEqual([{ sku: "RICE-5", quantity: 1 }]);
    const next = await runInDurableObject(stub, (_instance: UserState, state) => state.storage.getAlarm());
    expect(next).toBeGreaterThan(Date.now());
  });
});
