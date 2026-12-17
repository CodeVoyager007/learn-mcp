// Company tools: settings (in Neon), people (invite, remove, roles) and
// list_my_companies. Managers change things; staff get a clear 403.
import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getAuth } from "../src/auth";
import { addMember, type Caller, callApproved, callTool, mcpFetch, mintToken, newUser, ownerSql } from "./helpers";

let admin: Caller;
let member: Caller;

beforeAll(async () => {
  admin = await newUser("co-manager");
  const m = await newUser("co-staff");
  await addMember(admin.orgId, m.userId, "member");
  member = { ...m, orgId: admin.orgId, token: await mintToken(m.userId, admin.orgId) };
});

afterAll(async () => {
  await ownerSql().query("DELETE FROM company_settings WHERE org_id = $1", [admin.orgId]);
});

describe("company settings", () => {
  it("starts from the defaults", async () => {
    const fresh = await newUser("co-fresh");
    const result = await callTool(fresh, "get_company_settings", {});
    expect(result.structuredContent).toEqual({ currency: "PKR", low_stock_buffer: 0 });
  });

  it("refuses staff's update with a 403-style error, and changes nothing", async () => {
    const result = await callTool(member, "update_company_settings", { currency: "USD" });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/403.*managers/);
    expect(await ownerSql().query("SELECT 1 FROM company_settings WHERE org_id = $1", [admin.orgId])).toHaveLength(0);
  });

  it("saves a manager's update in Neon and returns the saved values", async () => {
    const result = await callTool(admin, "update_company_settings", { currency: "USD", low_stock_buffer: 5 });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({ currency: "USD", low_stock_buffer: 5 });
    const [row] = await ownerSql().query("SELECT currency, updated_by FROM company_settings WHERE org_id = $1", [admin.orgId]);
    expect(row).toEqual({ currency: "USD", updated_by: admin.userId });
    // Another company still has its own (default) settings.
    const other = await newUser("co-other");
    expect((await callTool(other, "get_company_settings", {})).structuredContent).toEqual({ currency: "PKR", low_stock_buffer: 0 });
  });

  it("refuses bad values", async () => {
    for (const bad of [{ currency: "usd" }, { low_stock_buffer: -1 }, { low_stock_buffer: 5000 }, {}]) {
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
    expect(companies.find((c) => c.current)!.role).toBe("staff");
    expect(result.content[0].text).toMatch(/reconnect/);
  });

  it("refuses invite_member and remove_member for staff", async () => {
    expect((await callTool(member, "invite_member", { email: "x@example.com" })).content[0].text).toMatch(/403/);
    expect((await callTool(member, "remove_member", { email: admin.email })).content[0].text).toMatch(/403/);
  });

  it("invites by link, and only the invited email can accept it", async () => {
    const email = `invitee-${crypto.randomUUID().slice(0, 8)}@example.com`;
    const result = await callTool(admin, "invite_member", { email });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent!.role).toBe("staff");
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

  it("removes a person, who is locked out on their very next call", async () => {
    const gone = await newUser("co-gone");
    await addMember(admin.orgId, gone.userId, "member");
    const token = await mintToken(gone.userId, admin.orgId);
    expect((await mcpFetch(token, "tools/list", {})).status).toBe(200);
    const result = await callApproved(admin, "remove_member", { email: gone.email });
    expect(result.isError).toBeFalsy();
    expect((await mcpFetch(token, "tools/list", {})).status).toBe(403);
  });

  it("won't remove yourself, the last manager, or someone from another company", async () => {
    expect((await callTool(admin, "remove_member", { email: admin.email })).isError).toBe(true);
    const outsider = await newUser("co-outsider");
    const result = await callTool(admin, "remove_member", { email: outsider.email });
    expect(result.content[0].text).toMatch(/not in this company/);
    expect(await env.AUTH_DB.prepare("SELECT 1 FROM member WHERE userId = ?").bind(outsider.userId).first()).not.toBeNull();
  });
});

describe("roles", () => {
  it("invites a manager as Better Auth's admin role, shown as manager", async () => {
    const email = `mgr-${crypto.randomUUID().slice(0, 8)}@example.com`;
    const result = await callTool(admin, "invite_member", { email, role: "manager" });
    expect(result.structuredContent!.role).toBe("manager");
    const row = await env.AUTH_DB.prepare("SELECT role FROM invitation WHERE email = ? AND organizationId = ?").bind(email, admin.orgId).first<{ role: string }>();
    expect(row?.role).toBe("admin");
    const people = await callTool(admin, "list_company_members", {});
    const roles = (people.structuredContent!.members as { email: string; role: string }[]).map((m) => m.role).sort();
    expect([...new Set(roles)].sort()).toEqual(["manager", "staff"]);
  });
});
