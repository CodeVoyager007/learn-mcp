import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { type Embedder, EmbeddingError, thresholdFor, toVectorLiteral } from "./embeddings";
import type { ForTenant, Row } from "./sales-db";
import { databaseError, toolError } from "./tool-result";

// Search by meaning (book lessons 19.13 to 19.15). Two read-only tools:
// - search_sales_policy: the company's policy passages closest in meaning to
//   a question, each with its document and line, or an honest abstention.
// - find_products: the company's products whose descriptions are closest in
//   meaning to what the user describes.
//
// The question is embedded BEFORE the transaction opens, so a slow model call
// never holds a database connection. The search itself runs inside
// forTenant(): the company comes from the verified token (set for this
// transaction only), row-level security filters every row, and our own
// `org_id = $1` filter is the second wall. No input names a company.

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

// The three passages nearest the question, for this company and this model.
// `<=>` is cosine distance (0 = same direction); similarity = 1 - distance.
export const POLICY_SEARCH_SQL = `
  SELECT p.document_id, d.title, p.line, p.content,
         1 - (p.embedding <=> $2::vector) AS similarity
  FROM policy_passages AS p
  JOIN policy_documents AS d ON d.org_id = p.org_id AND d.document_id = p.document_id
  WHERE p.org_id = $1 AND d.embedding_model = $3
  ORDER BY p.embedding <=> $2::vector
  LIMIT 3`;

export const PRODUCT_SEARCH_SQL = `
  SELECT p.sku, p.name, c.name AS category, p.list_price::float8 AS list_price, p.description,
         1 - (p.description_embedding <=> $2::vector) AS similarity
  FROM products AS p
  JOIN categories AS c ON c.org_id = p.org_id AND c.category_id = p.category_id
  WHERE p.org_id = $1 AND p.description_model = $3 AND p.description_embedding IS NOT NULL
  ORDER BY p.description_embedding <=> $2::vector
  LIMIT $4`;

const round = (n: number) => Math.round(n * 1000) / 1000;

// What the model is told when nothing is close enough. It must not fill the
// gap from general knowledge: a made-up discount rule costs the client money.
export const ABSTAIN_MESSAGE =
  "The company's sales policies don't cover this question. Tell the user plainly that the policies don't answer it and suggest they ask their manager. Don't answer from general knowledge or guess a rule.";

const passageSchema = z.object({
  document: z.string().describe("Document id, e.g. discounts. Cite it."),
  title: z.string(),
  line: z.number().describe("Line in the document. Cite it."),
  text: z.string(),
  similarity: z.number().describe("1 = same meaning; higher is closer."),
});

async function embedQuestion(embedder: Embedder, text: string): Promise<string> {
  const [vector] = await embedder.embed([text]);
  return toVectorLiteral(vector);
}

function searchError(error: unknown) {
  if (error instanceof EmbeddingError) {
    console.error("embedding failed", { message: error.message });
    return toolError("The search couldn't read the question just now. Try the same call again in a moment.");
  }
  // The Workers AI call itself failed (network, limit): same advice.
  if (!(error as { code?: string })?.code) {
    console.error("embedding call failed", { message: (error as Error)?.message });
    return toolError("The search couldn't read the question just now. Try the same call again in a moment.");
  }
  return databaseError(error);
}

export function registerPolicyTools(server: McpServer, sales: ForTenant, embedder: Embedder): void {
  const threshold = thresholdFor(embedder.model);

  server.registerTool(
    "search_sales_policy",
    {
      title: "Search the sales policies",
      description:
        "Search the company's own sales policies (discounts, returns, credit terms) by meaning, for questions like 'can I give a new customer 15% off?' or 'can a customer return an opened pack?'. Pass the user's question in their own words. Returns up to three passages, each with its document and line: answer ONLY from those passages and cite each one you use as (document, line N). If abstained is true, the policies don't cover the question: say so plainly and don't answer from general knowledge.",
      inputSchema: z.strictObject({
        question: z.string().trim().min(3).max(500).describe("The user's policy question, in their own words."),
      }),
      outputSchema: z.object({
        abstained: z.boolean(),
        threshold: z.number(),
        passages: z.array(passageSchema),
        message: z.string(),
      }),
      annotations: READ_ONLY,
    },
    async ({ question }) => {
      let rows: Row[];
      try {
        const vector = await embedQuestion(embedder, question);
        rows = await sales((db) => db.query(POLICY_SEARCH_SQL, [vector, embedder.model]));
      } catch (error) {
        return searchError(error);
      }
      const passages = rows
        .map((r) => ({
          document: String(r.document_id),
          title: String(r.title),
          line: Number(r.line),
          text: String(r.content),
          similarity: round(Number(r.similarity)),
        }))
        // Below the threshold, a passage is the closest WRONG answer.
        .filter((p) => p.similarity >= threshold);
      if (passages.length === 0) {
        const out = { abstained: true, threshold, passages: [], message: ABSTAIN_MESSAGE };
        return { content: [{ type: "text" as const, text: `ABSTAINED. ${ABSTAIN_MESSAGE}` }], structuredContent: out };
      }
      const message = "Answer only from these passages, and cite each one you use as (document, line N).";
      const lines = passages.map((p) => `- (${p.document}, line ${p.line}) ${p.text} [similarity ${p.similarity}]`);
      const out = { abstained: false, threshold, passages, message };
      return { content: [{ type: "text" as const, text: `${message}\n${lines.join("\n")}` }], structuredContent: out };
    },
  );

  server.registerTool(
    "find_products",
    {
      title: "Find products by meaning",
      description:
        "Find the company's products by what they are for, from their descriptions, e.g. 'something for washing clothes' or 'a fat for frying'. Use it when the user describes a need rather than a product name or SKU. Returns up to `limit` products with SKU, name, category, list price, description and similarity; cite the SKU of each product you mention. If abstained is true, no product matches: say so rather than suggesting an unrelated one.",
      inputSchema: z.strictObject({
        description: z.string().trim().min(3).max(300).describe("What the user is looking for, in their own words."),
        limit: z.number().int().min(1).max(10).default(5).describe("How many products, at most. Default 5."),
      }),
      outputSchema: z.object({
        abstained: z.boolean(),
        threshold: z.number(),
        products: z.array(
          z.object({
            sku: z.string(),
            name: z.string(),
            category: z.string(),
            list_price: z.number(),
            description: z.string(),
            similarity: z.number(),
          }),
        ),
      }),
      annotations: READ_ONLY,
    },
    async ({ description, limit }) => {
      let rows: Row[];
      try {
        const vector = await embedQuestion(embedder, description);
        rows = await sales((db) => db.query(PRODUCT_SEARCH_SQL, [vector, embedder.model, limit]));
      } catch (error) {
        return searchError(error);
      }
      const products = rows
        .map((r) => ({
          sku: String(r.sku),
          name: String(r.name),
          category: String(r.category),
          list_price: Number(r.list_price),
          description: String(r.description),
          similarity: round(Number(r.similarity)),
        }))
        .filter((p) => p.similarity >= threshold);
      const out = { abstained: products.length === 0, threshold, products };
      const text =
        products.length === 0
          ? "ABSTAINED. No product in the catalog matches that description closely enough. Say so; don't suggest an unrelated product."
          : `Cite each product by SKU.\n${products.map((p) => `- ${p.sku} ${p.name} (${p.category}, ${p.list_price}): ${p.description} [similarity ${p.similarity}]`).join("\n")}`;
      return { content: [{ type: "text" as const, text }], structuredContent: out };
    },
  );
}
