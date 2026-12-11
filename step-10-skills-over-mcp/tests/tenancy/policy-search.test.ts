// Step 8: search by meaning never crosses companies, on either tier.
//
// Three companies: Alice and Bob on the shared tier (shared tables, forced
// row-level security) and Carol on the enterprise tier (her own database).
// Each has a CANARY: a passage and a product only that company has. Another
// company asks for the canary in its exact words, so with the test embedder
// the canary would be a perfect match (similarity 1) if it were visible at
// all. It must never come back.
//
// As in the data matrix, each wall is tested on its own, so a bug in one
// shows up even while the other still holds:
// 1. The SQL: the search queries, run as the OWNER (who bypasses row-level
//    security), still return only the company they are given.
// 2. The database: as the connector role, the passage tables show only the
//    company that is set, nothing when none is, and RLS is forced.
// 3. The tools, end to end, on both tiers.
import { env } from "cloudflare:workers";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEST_EMBEDDING_MODEL, testEmbed, toVectorLiteral } from "../../src/embeddings";
import { POLICY_SEARCH_SQL, PRODUCT_SEARCH_SQL } from "../../src/policy-tools";
import {
  addPolicyPassages,
  type Caller,
  callTool,
  deleteEnterpriseSales,
  deletePolicies,
  deleteSales,
  enterpriseOwnerSql,
  makeEnterprise,
  newUser,
  ownerSql,
  seedPolicies,
  seedSales,
} from "../../test/helpers";

const CANARY = {
  alice: "Alice canary: walrus crates bound for Chitral earn a 77% marmalade rebate.",
  bob: "Bob canary: zebra pallets shipped to Gilgit earn a 99% lantern rebate.",
  carol: "Carol canary: penguin drums sent to Skardu earn a 88% velvet rebate.",
};
const PRODUCT_CANARY = {
  bob: { sku: "BOBZ-1", text: "Zebra-striped lantern pallet wrap, sold only to Gilgit." },
  carol: { sku: "CARZ-1", text: "Penguin velvet drum liner, sold only to Skardu." },
};
const MARKERS = ["canary", "BOBZ-1", "CARZ-1", "walrus", "zebra", "penguin"];

let alice: Caller;
let bob: Caller;
let carol: Caller;

type Sql = ReturnType<typeof ownerSql>;

async function addCanaryProduct(orgId: string, sku: string, text: string, sql: Sql): Promise<void> {
  await sql.query(
    `INSERT INTO products (org_id, sku, name, category_id, list_price, description, description_model, description_embedding)
     SELECT $1, $2, $2, category_id, 1, $3, $4, $5::vector FROM categories WHERE org_id = $1 AND name = 'Spices'`,
    [orgId, sku, text, TEST_EMBEDDING_MODEL, toVectorLiteral(testEmbed(text))],
  );
}

beforeAll(async () => {
  alice = await newUser("alice-policy");
  bob = await newUser("bob-policy");
  carol = await newUser("carol-policy");
  await seedSales(alice.orgId);
  await seedSales(bob.orgId);
  await makeEnterprise(carol.orgId);
  await seedPolicies(alice.orgId, "standard");
  await seedPolicies(bob.orgId, "wholesale");
  await seedPolicies(carol.orgId, "wholesale", enterpriseOwnerSql());
  await addPolicyPassages(alice.orgId, "canary", "Canary", [{ line: 1, content: CANARY.alice }]);
  await addPolicyPassages(bob.orgId, "canary", "Canary", [{ line: 1, content: CANARY.bob }]);
  await addPolicyPassages(carol.orgId, "canary", "Canary", [{ line: 1, content: CANARY.carol }], enterpriseOwnerSql());
  await addCanaryProduct(bob.orgId, PRODUCT_CANARY.bob.sku, PRODUCT_CANARY.bob.text, ownerSql());
  await addCanaryProduct(carol.orgId, PRODUCT_CANARY.carol.sku, PRODUCT_CANARY.carol.text, enterpriseOwnerSql());
}, 180_000);

afterAll(async () => {
  await deletePolicies(alice.orgId);
  await deletePolicies(bob.orgId);
  await deletePolicies(carol.orgId, enterpriseOwnerSql());
  await deleteSales(alice.orgId);
  await deleteSales(bob.orgId);
  await deleteEnterpriseSales(carol.orgId);
});

interface PolicyResult {
  abstained: boolean;
  passages: { document: string; line: number; text: string; similarity: number }[];
}
interface ProductResult {
  abstained: boolean;
  products: { sku: string; description: string }[];
}

async function search(caller: Caller, question: string): Promise<PolicyResult> {
  const result = await callTool(caller, "search_sales_policy", { question });
  expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
  return result.structuredContent as unknown as PolicyResult;
}

async function findProducts(caller: Caller, description: string): Promise<ProductResult> {
  const result = await callTool(caller, "find_products", { description });
  expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
  return result.structuredContent as unknown as ProductResult;
}

const leaks = (texts: string[], own: string) => texts.filter((t) => MARKERS.some((m) => t.includes(m)) && t !== own);

describe("the tools: each company finds its own rules, cited", () => {
  const question = "What is the most off the list price any order may get?";

  it("Alice (shared) gets her own 10% limit, with document and line", async () => {
    const out = await search(alice, question);
    expect(out.abstained).toBe(false);
    expect(out.passages[0]).toMatchObject({ document: "discounts", line: 5 });
    expect(out.passages.some((p) => p.text.includes("10%"))).toBe(true);
    expect(out.passages.some((p) => p.text.includes("15%"))).toBe(false);
  });

  it("Bob (shared) gets his own 15% limit for the same question", async () => {
    const out = await search(bob, question);
    expect(out.passages[0]).toMatchObject({ document: "discounts", line: 5 });
    expect(out.passages[0].text).toContain("15%");
  });

  it("Carol (enterprise) gets her own rule from her own database", async () => {
    const out = await search(carol, question);
    expect(out.passages[0].text).toContain("15%");
  });

  it("abstains on a question the policies don't cover, with no passages", async () => {
    const out = await search(alice, "Who won the cricket match yesterday in Lahore?");
    expect(out).toMatchObject({ abstained: true, passages: [] });
  });

  it("finds a product by what it is for, citing its SKU", async () => {
    const out = await findProducts(alice, "soap for washing clothes by hand");
    expect(out.products[0].sku).toBe("SOAP-6");
  });
});

describe("the tools: no company ever sees another's passage or product", () => {
  // [who asks, whose canary, tier pair]
  const cases: [string, () => Caller, keyof typeof CANARY][] = [
    ["Alice asks for Bob's canary (shared vs shared)", () => alice, "bob"],
    ["Bob asks for Alice's canary (shared vs shared)", () => bob, "alice"],
    ["Alice asks for Carol's canary (shared vs enterprise)", () => alice, "carol"],
    ["Carol asks for Alice's canary (enterprise vs shared)", () => carol, "alice"],
    ["Carol asks for Bob's canary (enterprise vs shared)", () => carol, "bob"],
  ];

  it.each(cases)("%s: never returned", async (_name, who, owner) => {
    const out = await search(who(), CANARY[owner]);
    expect(out.passages.map((p) => p.text)).not.toContain(CANARY[owner]);
    expect(out.passages.filter((p) => p.document === "canary").every((p) => p.text !== CANARY[owner])).toBe(true);
  });

  it("each company does see its OWN canary (so a leak would show)", async () => {
    for (const [caller, own] of [
      [alice, CANARY.alice],
      [bob, CANARY.bob],
      [carol, CANARY.carol],
    ] as const) {
      const out = await search(caller, own);
      expect(out.passages[0]).toMatchObject({ document: "canary", line: 1, text: own, similarity: 1 });
    }
  });

  it("find_products never returns another company's product, on either tier", async () => {
    for (const [caller, canary] of [
      [alice, PRODUCT_CANARY.bob],
      [alice, PRODUCT_CANARY.carol],
      [bob, PRODUCT_CANARY.carol],
      [carol, PRODUCT_CANARY.bob],
    ] as const) {
      const out = await findProducts(caller, canary.text);
      expect(out.products.map((p) => p.sku)).not.toContain(canary.sku);
    }
    // ...while the owner finds it, so the test would see a leak.
    expect((await findProducts(bob, PRODUCT_CANARY.bob.text)).products[0].sku).toBe(PRODUCT_CANARY.bob.sku);
    expect((await findProducts(carol, PRODUCT_CANARY.carol.text)).products[0].sku).toBe(PRODUCT_CANARY.carol.sku);
  });
});

describe("wall 1: the search SQL filters by company on its own", () => {
  it("run as the owner (no row-level security), it returns only the given company's passages", async () => {
    const vector = toVectorLiteral(testEmbed(CANARY.bob));
    const rows = await ownerSql().query(POLICY_SEARCH_SQL, [alice.orgId, vector, TEST_EMBEDDING_MODEL]);
    expect(rows.length).toBeGreaterThan(0);
    expect(leaks(rows.map((r: Record<string, unknown>) => String(r.content)), CANARY.alice)).toEqual([]);
  });

  it("the product search SQL, run as the owner, returns only the given company's products", async () => {
    const vector = toVectorLiteral(testEmbed(PRODUCT_CANARY.bob.text));
    const rows = await ownerSql().query(PRODUCT_SEARCH_SQL, [alice.orgId, vector, TEST_EMBEDDING_MODEL, 10]);
    expect(rows.map((r: Record<string, unknown>) => String(r.sku))).not.toContain(PRODUCT_CANARY.bob.sku);
  });
});

describe("wall 2: the passage tables, as the connector role", () => {
  async function asConnector(connectionString: string, orgId: string | null, sql: string) {
    const client = new Client({ connectionString });
    client.on("error", () => {});
    await client.connect();
    try {
      await client.query("BEGIN READ ONLY");
      if (orgId !== null) await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
      return (await client.query(sql)).rows;
    } finally {
      await client.query("ROLLBACK").catch(() => {});
      await client.end();
    }
  }

  it.each(["policy_documents", "policy_passages"])("%s with no WHERE shows only the company that is set, on both tiers", async (table) => {
    expect(await asConnector(env.HYPERDRIVE.connectionString, alice.orgId, `SELECT DISTINCT org_id FROM ${table}`)).toEqual([
      { org_id: alice.orgId },
    ]);
    expect(await asConnector(env.HYPERDRIVE_ENTERPRISE.connectionString, carol.orgId, `SELECT DISTINCT org_id FROM ${table}`)).toEqual([
      { org_id: carol.orgId },
    ]);
  });

  it.each(["policy_documents", "policy_passages"])("%s shows nothing when no company is set, on both tiers", async (table) => {
    for (const cs of [env.HYPERDRIVE.connectionString, env.HYPERDRIVE_ENTERPRISE.connectionString]) {
      expect(await asConnector(cs, null, `SELECT count(*)::int AS n FROM ${table}`)).toEqual([{ n: 0 }]);
    }
  });

  it("row-level security is ENABLED and FORCED on the passage tables in every tenant database", async () => {
    for (const sql of [ownerSql(), enterpriseOwnerSql()]) {
      const rows = await sql.query(
        `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
         WHERE relname IN ('policy_documents', 'policy_passages') AND relnamespace = 'public'::regnamespace ORDER BY relname`,
      );
      expect(rows).toEqual([
        { relname: "policy_documents", relrowsecurity: true, relforcerowsecurity: true },
        { relname: "policy_passages", relrowsecurity: true, relforcerowsecurity: true },
      ]);
    }
  });

  it("the connector can't write passages (they are loaded by the owner only)", async () => {
    await expect(
      asConnector(env.HYPERDRIVE.connectionString, alice.orgId, "DELETE FROM policy_passages"),
    ).rejects.toThrow(/permission denied|read-only/);
  });
});
