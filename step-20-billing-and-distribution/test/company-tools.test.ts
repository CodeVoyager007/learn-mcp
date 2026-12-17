// Step 7, prompt 5: company settings (Neon + KV cache), members and
// list_my_companies, plus the order resource.
import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getAuth } from "../src/auth";
import { addMember, type Caller, callTool, deleteSales, mcpFetch, mintToken, newUser, ownerSql, rpc, seedSales, callApproved } from "./helpers";

let admin: Caller;
let member: Caller;

beforeAll(async () => {
  admin = await newUser("co-admin");
  const m = await newUser("co-member");
  await addMember(admin.orgId, m.userId, "member");
  member = { ...m, orgId: admin.orgId, token: await mintToken(m.userId, admin.orgId) };
  await seedSales(admin.orgId);
});

afterAll(async () => {
  await deleteSales(admin.orgId);
  await ownerSql().query("DELETE FROM company_settings WHERE org_id = $1", [admin.orgId]);
});

describe("company settings", () => {
  it("starts from the defaults", async () => {
    const fresh = await newUser("co-fresh");
    const result = await callTool(fresh, "get_company_settings", {});
    expect(result.structuredContent).toEqual({ currency: "PKR", fiscal_year_start: 7, sales_threshold: 100000 });
  });

  it("refuses a member's update with a 403-style error, and changes nothing", async () => {
    const result = await callTool(member, "update_company_settings", { currency: "USD" });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/403/);
    expect(await ownerSql().query("SELECT 1 FROM company_settings WHERE org_id = $1", [admin.orgId])).toHaveLength(0);
  });

  it("saves an admin's update in Neon and returns the saved values", async () => {
    const result = await callTool(admin, "update_company_settings", { currency: "USD", sales_threshold: 2500 });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({ currency: "USD", fiscal_year_start: 7, sales_threshold: 2500 });
    const [row] = await ownerSql().query("SELECT currency, updated_by FROM company_settings WHERE org_id = $1", [admin.orgId]);
    expect(row).toEqual({ currency: "USD", updated_by: admin.userId });
  });

  it("caches under the company's own key, and one company's cache never answers another", async () => {
    // Plant a value straight in KV. We only assert what this company's key
    // holds, never how fast a delete spreads to other locations.
    const other = await newUser("co-other");
    await env.TENANT_KV.put(`org:${other.orgId}:settings`, JSON.stringify({ currency: "EUR", fiscal_year_start: 1, sales_threshold: 1 }));
    const mine = await callTool(admin, "get_company_settings", {});
    expect(mine.structuredContent!.currency).not.toBe("EUR");
    const theirs = await callTool(other, "get_company_settings", {});
    expect(theirs.structuredContent!.currency).toBe("EUR");
    const keys = (await env.TENANT_KV.list()).keys.map((k) => k.name);
    for (const key of keys) expect(key).toMatch(/^org:[^:]+:settings$/);
  });

  it("refuses bad values", async () => {
    for (const bad of [{ currency: "usd" }, { fiscal_year_start: 13 }, { sales_threshold: -1 }, {}]) {
      expect((await callTool(admin, "update_company_settings", bad)).isError, JSON.stringify(bad)).toBe(true);
    }
  });
});

describe("members", () => {
  it("lists my companies and marks the one this connection works in", async () => {
    const result = await callTool(member, "list_my_companies", {});
    const companies = result.structuredContent!.companies as { name: string; role: string; current: boolean }[];
    expect(companies).toHaveLength(2);
    expect(companies.filter((c) => c.current)).toHaveLength(1);
    expect(companies.find((c) => c.current)!.role).toBe("member");
    expect(result.content[0].text).toMatch(/reconnect/);
  });

  it("refuses invite_member and remove_member for a member", async () => {
    expect((await callTool(member, "invite_member", { email: "x@example.com" })).content[0].text).toMatch(/403/);
    expect((await callTool(member, "remove_member", { email: admin.email })).content[0].text).toMatch(/403/);
  });

  it("invites by link, and only the invited email can accept it", async () => {
    const email = `invitee-${crypto.randomUUID().slice(0, 8)}@example.com`;
    const result = await callTool(admin, "invite_member", { email });
    expect(result.isError).toBeFalsy();
    const id = new URL(result.structuredContent!.accept_url as string).searchParams.get("id")!;

    const auth = getAuth();
    const signUp = async (address: string) => {
      const { headers } = await auth.api.signUpEmail({ body: { email: address, password: "correct-horse-battery", name: "x" }, returnHeaders: true });
      return new Headers({ cookie: headers.getSetCookie().map((c) => c.split(";")[0]).join("; ") });
    };
    // Someone else holding the link can't use it.
    const stranger = await signUp(`stranger-${crypto.randomUUID().slice(0, 8)}@example.com`);
    await expect(auth.api.acceptInvitation({ body: { invitationId: id }, headers: stranger })).rejects.toThrow();
    // The invited person can, once.
    const invitee = await signUp(email);
    await auth.api.acceptInvitation({ body: { invitationId: id }, headers: invitee });
    const row = await env.AUTH_DB.prepare("SELECT m.role FROM member m JOIN user u ON u.id = m.userId WHERE m.organizationId = ? AND u.email = ?")
      .bind(admin.orgId, email)
      .first<{ role: string }>();
    expect(row?.role).toBe("member");
    await expect(auth.api.acceptInvitation({ body: { invitationId: id }, headers: invitee })).rejects.toThrow();
  });

  it("removes a member, who is locked out on their very next call", async () => {
    const gone = await newUser("co-gone");
    await addMember(admin.orgId, gone.userId, "member");
    const token = await mintToken(gone.userId, admin.orgId);
    expect((await mcpFetch(token, "tools/list", {})).status).toBe(200);
    const result = await callApproved(admin, "remove_member", { email: gone.email });
    expect(result.isError).toBeFalsy();
    expect((await mcpFetch(token, "tools/list", {})).status).toBe(403);
  });

  it("won't remove yourself, the last admin, or someone from another company", async () => {
    expect((await callTool(admin, "remove_member", { email: admin.email })).isError).toBe(true);
    const outsider = await newUser("co-outsider");
    const result = await callTool(admin, "remove_member", { email: outsider.email });
    expect(result.content[0].text).toMatch(/not a member of this company/);
    expect(await env.AUTH_DB.prepare("SELECT 1 FROM member WHERE userId = ?").bind(outsider.userId).first()).not.toBeNull();
  });
});

describe("the order resource", () => {
  it("reads one of my orders by number", async () => {
    const body = await rpc(admin, "resources/read", { uri: "stockroom://orders/SO-1001" }, "stockroom://orders/SO-1001");
    const contents = (body.result as { contents: { text: string }[] }).contents;
    const order = JSON.parse(contents[0].text);
    expect(order.order_no).toBe("SO-1001");
    expect(order.lines.length).toBeGreaterThan(0);
  });

  it("answers 'not found' for a junk or missing order number", async () => {
    for (const uri of ["stockroom://orders/SO-999999", "stockroom://orders/'%20OR%201=1"]) {
      const body = await rpc(admin, "resources/read", { uri }, uri);
      expect(body.error, uri).toBeDefined();
    }
  });
});
