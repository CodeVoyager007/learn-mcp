// `npm run embed`: loads the sales policies (one passage per rule) and the
// product descriptions, with their bge-m3 embeddings, for EVERY company in
// the tenants registry, into that company's own tenant database.
//
// - Shared-tier companies get the "standard" policies, enterprise ones the
//   "wholesale" policies (src/policy-data.ts).
// - It runs as the owner role, like the seed scripts, and writes the company
//   into every row itself. Each company's documents are replaced in one
//   transaction, so running it again gives the same result.
// - Targets the branches in .dev.vars. To load another branch, set
//   OWNER_DATABASE_URL and ENTERPRISE_OWNER_DATABASE_URL in the environment.
// - EMBEDDER=test loads test-embedder vectors instead (no network).
import { Client } from "@neondatabase/serverless";
import { it } from "vitest";
import { type Embedder, testEmbedder, toVectorLiteral } from "../src/embeddings";
import { POLICY_SETS, PRODUCT_DESCRIPTIONS, passagesFor, policySetForTier } from "../src/policy-data";
import { host, requireVar, restEmbedder, TENANT_DATABASES } from "./node-ai";

async function loadCompany(client: Client, orgId: string, tier: string, embedder: Embedder): Promise<string> {
  const set = policySetForTier(tier);
  const passages = passagesFor(set);
  const vectors = await embedder.embed(passages.map((p) => p.content));

  const { rows: products } = await client.query("SELECT sku FROM products WHERE org_id = $1 ORDER BY sku", [orgId]);
  const skus = products.map((r) => String(r.sku)).filter((sku) => PRODUCT_DESCRIPTIONS[sku]);
  const productVectors = await embedder.embed(skus.map((sku) => PRODUCT_DESCRIPTIONS[sku]));

  await client.query("BEGIN");
  try {
    for (const doc of POLICY_SETS[set]) {
      await client.query("DELETE FROM policy_documents WHERE org_id = $1 AND document_id = $2", [orgId, doc.id]);
      await client.query("INSERT INTO policy_documents (org_id, document_id, title, embedding_model) VALUES ($1, $2, $3, $4)", [
        orgId,
        doc.id,
        doc.title,
        embedder.model,
      ]);
    }
    for (const [i, p] of passages.entries()) {
      await client.query("INSERT INTO policy_passages (org_id, document_id, line, content, embedding) VALUES ($1, $2, $3, $4, $5::vector)", [
        orgId,
        p.documentId,
        p.line,
        p.content,
        toVectorLiteral(vectors[i]),
      ]);
    }
    for (const [i, sku] of skus.entries()) {
      await client.query(
        "UPDATE products SET description = $3, description_model = $4, description_embedding = $5::vector WHERE org_id = $1 AND sku = $2",
        [orgId, sku, PRODUCT_DESCRIPTIONS[sku], embedder.model, toVectorLiteral(productVectors[i])],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
  return `${passages.length} passages (${set}), ${skus.length} products`;
}

it("embeds and loads the policies and product descriptions", { timeout: 600_000 }, async () => {
  const embedder = String(process.env.EMBEDDER) === "test" ? testEmbedder : restEmbedder();
  const clients = new Map<string, Client>();
  for (const db of TENANT_DATABASES) {
    const url = requireVar(`${db.prefix}OWNER_DATABASE_URL`);
    const client = new Client(url);
    await client.connect();
    console.log(`${db.name}: ${host(url)}`);
    clients.set(db.name, client);
  }
  try {
    // The registry lives in the shared database (migration 0007).
    const { rows: tenants } = await clients.get("shared")!.query("SELECT org_id, tier FROM tenants ORDER BY org_id");
    for (const t of tenants) {
      const tier = String(t.tier);
      const client = clients.get(tier === "enterprise" ? "enterprise" : "shared")!;
      const summary = await loadCompany(client, String(t.org_id), tier, embedder);
      // Only the start of the id, so the log isn't a list of company ids.
      console.log(`  ${String(t.org_id).slice(0, 6)}... ${tier}: ${summary} with ${embedder.model}`);
    }
  } finally {
    for (const client of clients.values()) await client.end();
  }
});
