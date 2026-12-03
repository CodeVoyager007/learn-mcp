// Cross-tenant tests: the proof that one user, or one company, can never
// reach another's data, and that roles are checked on every call.
import { env, exports } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addMember, type Caller, callTool, deleteSales, mcpFetch, mintToken, newUser, ownerSql, seedSales } from "./helpers";

let alice: Caller; // admin of her personal company
let bob: Caller; // admin of his personal company, a different tenant

let empty: Caller; // a company with no sales at all

beforeAll(async () => {
  alice = await newUser("alice");
  bob = await newUser("bob");
  empty = await newUser("empty");
  // Alice and Bob start from the same demo data. Bob then gets one customer
  // and order of his own, so any leak would show up in Alice's answers.
  await seedSales(alice.orgId);
  await seedSales(bob.orgId);
  const sql = ownerSql();
  await sql.query(
    "INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Bob Only Traders', 'bob-only@example.com', 'Gilgit')",
    [bob.orgId],
  );
  await sql.query(
    `INSERT INTO orders (org_id, order_no, customer_id, ordered_on)
     SELECT $1, 'BOB-1', customer_id, '2026-11-20' FROM customers WHERE org_id = $1 AND email = 'bob-only@example.com'`,
    [bob.orgId],
  );
  await sql.query(
    `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
     SELECT $1, o.order_id, p.product_id, 500, 3000
     FROM orders o, products p WHERE o.org_id = $1 AND p.org_id = $1 AND o.order_no = 'BOB-1' AND p.sku = 'OIL-5'`,
    [bob.orgId],
  );
});

afterAll(async () => {
  await deleteSales(alice.orgId);
  await deleteSales(bob.orgId);
});

async function topCustomers(caller: Caller): Promise<string[]> {
  const result = await callTool(caller, "answer_business_question", { question: "top_customers", limit: 50 });
  expect(result.isError).toBeFalsy();
  return (result.structuredContent!.rows as { customer: string }[]).map((r) => r.customer);
}

async function rowCounts(caller: Caller): Promise<Record<string, number>> {
  const result = await callTool(caller, "describe_schema", {});
  return Object.fromEntries((result.structuredContent!.tables as { name: string; rows: number }[]).map((t) => [t.name, t.rows]));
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

describe("sales data is per company", () => {
  it("never shows Bob's customer or order in Alice's answers", async () => {
    expect(await topCustomers(bob)).toContain("Bob Only Traders");
    expect(await topCustomers(alice)).not.toContain("Bob Only Traders");

    const a = await rowCounts(alice);
    const b = await rowCounts(bob);
    expect(b.customers).toBe(a.customers + 1);
    expect(b.orders).toBe(a.orders + 1);
  });

  it("gives a company with no sales empty answers, not someone else's", async () => {
    expect(await topCustomers(empty)).toEqual([]);
    expect(Object.values(await rowCounts(empty)).every((n) => n === 0)).toBe(true);
    const cities = await callTool(empty, "compare_designs", { comparison: "customer_cities" });
    expect(cities.structuredContent).toMatchObject({ flat: [], normalized: [], anomalies: [] });
  });

  it("follows the company in the token when one person belongs to two", async () => {
    const carol = await newUser("carol");
    await addMember(alice.orgId, carol.userId, "member");
    const carolAtAlice = await inCompany(carol, alice.orgId);
    // Sales data belongs to the company: as a member of Alice's company Carol
    // sees its customers; in her own empty company she sees none.
    expect(await topCustomers(carolAtAlice)).toContain("Karachi Foods");
    expect(await topCustomers(carol)).toEqual([]);
  });

  it("refuses, in the database itself, a row that points at another company's row", async () => {
    // Composite keys: an order line in Bob's company can't reference an order
    // id that belongs to Alice, even if the number exists.
    const sql = ownerSql();
    const [aliceOrder] = await sql.query("SELECT order_id FROM orders WHERE org_id = $1 LIMIT 1", [alice.orgId]);
    const [bobProduct] = await sql.query("SELECT product_id FROM products WHERE org_id = $1 LIMIT 1", [bob.orgId]);
    await expect(
      sql.query("INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, 1, 1)", [
        bob.orgId,
        aliceOrder.order_id,
        bobProduct.product_id,
      ]),
    ).rejects.toThrow(/foreign key/);
  });

  it("has no tool input that names a company or user", async () => {
    const tools = (await (await mcpFetch(alice.token, "tools/list", {})).json()) as {
      result: { tools: { inputSchema: { properties?: Record<string, unknown> } }[] };
    };
    for (const tool of tools.result.tools) {
      const keys = Object.keys(tool.inputSchema.properties ?? {});
      expect(keys.filter((k) => /org|company|tenant|user/i.test(k))).toEqual([]);
    }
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
