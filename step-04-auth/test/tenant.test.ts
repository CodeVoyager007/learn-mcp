// Cross-tenant tests: the proof that one user, or one company, can never
// reach another's data, and that roles are checked on every call.
import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { addMember, type Caller, callTool, mcpFetch, mintToken, newUser, rpc } from "./helpers";

let alice: Caller; // admin of her personal company
let bob: Caller; // admin of his personal company, a different tenant

beforeAll(async () => {
  alice = await newUser("alice");
  bob = await newUser("bob");
}, 60_000);

async function saveNote(caller: Caller, title: string): Promise<string> {
  const result = await callTool(caller, "create_note", { account: "Shared Account Name", title, body: `${title} body` });
  expect(result.isError).toBeFalsy();
  return result.structuredContent!.id as string;
}

// The same user, connected to a second company they belong to.
async function inCompany(caller: Caller, orgId: string): Promise<Caller> {
  return { ...caller, orgId, token: await mintToken(caller.userId, orgId) };
}

describe("the /mcp door", () => {
  it("refuses a request with no token and points to the discovery metadata", async () => {
    const res = await mcpFetch(null, "tools/list", {});
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain(
      'resource_metadata="http://localhost/.well-known/oauth-protected-resource/mcp"',
    );
  });

  it("serves protected-resource metadata naming our auth server", async () => {
    const res = await exports.default.fetch("http://localhost/.well-known/oauth-protected-resource/mcp", {
      headers: { Host: "localhost" },
    });
    expect(await res.json()).toMatchObject({
      resource: "http://localhost/mcp",
      authorization_servers: ["http://localhost/api/auth"],
    });
  });

  it("refuses a token whose company claim was edited", async () => {
    const [header, payload, signature] = alice.token.split(".");
    const claims = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/")));
    // Switching company by editing the claim breaks the signature.
    const forged = btoa(JSON.stringify({ ...claims, org_id: bob.orgId }))
      .replace(/=+$/, "")
      .replace(/\+/g, "-")
      .replace(/\//g, "_");
    expect((await mcpFetch(`${header}.${forged}.${signature}`, "tools/list", {})).status).toBe(401);
  });

  it("refuses a token minted for a different server (audience)", async () => {
    const token = await mintToken(alice.userId, alice.orgId, { aud: "https://some-other-server.example/mcp" });
    expect((await mcpFetch(token, "tools/list", {})).status).toBe(401);
  });

  it("refuses a token that carries no company", async () => {
    const token = await mintToken(alice.userId, undefined);
    expect((await mcpFetch(token, "tools/list", {})).status).toBe(401);
  });

  it("refuses a validly signed token for a company the user doesn't belong to", async () => {
    const token = await mintToken(alice.userId, bob.orgId);
    expect((await mcpFetch(token, "tools/list", {})).status).toBe(403);
  });
});

describe("notes are per user and per company", () => {
  it("stores notes under org:<orgId>:user:<userId>:note:<id>", async () => {
    const id = await saveNote(alice, "Key layout");
    expect(await env.NOTES.get(`org:${alice.orgId}:user:${alice.userId}:note:${id}`)).not.toBeNull();
  });

  it("never lets Bob list, read, delete or attach Alice's note", async () => {
    const id = await saveNote(alice, "Alice only");

    const listed = await callTool(bob, "list_notes", { limit: 50 });
    expect((listed.structuredContent!.notes as { id: string }[]).map((n) => n.id)).not.toContain(id);
    expect((await callTool(bob, "get_note", { id })).isError).toBe(true);
    expect((await callTool(bob, "delete_note", { id })).isError).toBe(true);

    // The step 3 resource read went straight to KV; now it is scoped too.
    const uri = `note://${id}`;
    expect((await rpc(bob, "resources/read", { uri }, uri)).error).toBeDefined();
    const resources = (await rpc(bob, "resources/list")).result!.resources as { uri: string }[];
    expect(resources.map((r) => r.uri)).not.toContain(uri);

    // Alice still has it: Bob's delete touched nothing.
    expect((await callTool(alice, "get_note", { id })).isError).toBeFalsy();
  });

  it("keeps one person's notes apart across their own two companies", async () => {
    const carol = await newUser("carol");
    await addMember(alice.orgId, carol.userId, "member");
    const carolAtAlice = await inCompany(carol, alice.orgId);

    const personal = await saveNote(carol, "Carol personal note");
    expect((await callTool(carolAtAlice, "get_note", { id: personal })).isError).toBe(true);

    const atAlice = await saveNote(carolAtAlice, "Carol note in Alice's company");
    expect((await callTool(carol, "get_note", { id: atAlice })).isError).toBe(true);
    // Alice shares the company, but notes are per user as well.
    expect((await callTool(alice, "get_note", { id: atAlice })).isError).toBe(true);
  });
});

describe("roles", () => {
  it("makes a new user the admin of their personal company", async () => {
    const row = await env.AUTH_DB.prepare("SELECT role FROM member WHERE userId = ? AND organizationId = ?")
      .bind(alice.userId, alice.orgId)
      .first<{ role: string }>();
    expect(row?.role).toBe("admin");
  });

  it("lets an admin list only their own company's members", async () => {
    const result = await callTool(alice, "list_company_members", {});
    expect(result.isError).toBeFalsy();
    const emails = (result.structuredContent!.members as { email: string }[]).map((m) => m.email);
    expect(emails).toContain(alice.email);
    expect(emails).not.toContain(bob.email);
  });

  it("gives a member a clear 403-style error from the admin tool", async () => {
    const dave = await newUser("dave");
    await addMember(alice.orgId, dave.userId, "member");
    const result = await callTool(await inCompany(dave, alice.orgId), "list_company_members", {});
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/403/);
  });

  it("applies a demotion on the very next call, with the same token", async () => {
    const erin = await newUser("erin");
    await addMember(alice.orgId, erin.userId, "admin");
    const erinAtAlice = await inCompany(erin, alice.orgId);
    expect((await callTool(erinAtAlice, "list_company_members", {})).isError).toBeFalsy();

    await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?")
      .bind(erin.userId, alice.orgId)
      .run();
    expect((await callTool(erinAtAlice, "list_company_members", {})).isError).toBe(true);
  });

  it("locks out a removed member on the very next call, with the same token", async () => {
    const frank = await newUser("frank");
    await addMember(alice.orgId, frank.userId, "member");
    const token = await mintToken(frank.userId, alice.orgId);
    expect((await mcpFetch(token, "tools/list", {})).status).toBe(200);

    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ? AND organizationId = ?").bind(frank.userId, alice.orgId).run();
    expect((await mcpFetch(token, "tools/list", {})).status).toBe(403);
  });
});
