// `npm run eval:retrieval`: the question set against the REAL model and the
// REAL search, the numbers that count (NOTES.md).
//
// Each question is embedded with bge-m3 (Workers AI REST API, your wrangler
// login) and searched with the tool's own SQL (POLICY_SEARCH_SQL), as the
// stockroom_app connector inside forTenant(), so row-level security applies
// exactly as in the Worker. Targets the step-10-dev branches in .dev.vars,
// after `npm run embed`. Fails if found-in-top-three or correct abstentions
// drop below evals/baseline.json.
import { Client } from "@neondatabase/serverless";
import { expect, it } from "vitest";
import { EMBEDDING_MODEL, thresholdFor, toVectorLiteral } from "../src/embeddings";
import { POLICY_SEARCH_SQL } from "../src/policy-tools";
import { forTenant } from "../src/sales-db";
import type { TenantContext } from "../src/tenant";
import { requireVar, restEmbedder } from "../scripts/node-ai";
import { type Hit, loadBaseline, loadQuestions, questionFile, score, thresholdWindow } from "./eval-lib";

it("retrieval with bge-m3 meets the baseline", async () => {
  const questions = loadQuestions();
  const embedder = restEmbedder();

  // The demo companies: the first shared and the first enterprise tenant.
  const owner = new Client(requireVar("OWNER_DATABASE_URL"));
  await owner.connect();
  const { rows } = await owner.query("SELECT org_id, tier FROM tenants ORDER BY created_at, org_id");
  await owner.end();
  const company = {
    standard: rows.find((r) => r.tier === "shared"),
    wholesale: rows.find((r) => r.tier === "enterprise"),
  };
  if (!company.standard || !company.wholesale) throw new Error("Need one shared and one enterprise company (npm run embed first).");

  const vectors = await embedder.embed(questions.map((q) => q.question));
  const results = new Map<string, Hit[]>();
  for (const [i, q] of questions.entries()) {
    const row = company[q.set]!;
    const tier = String(row.tier) as TenantContext["tier"];
    const tenant = {
      orgId: String(row.org_id),
      userId: "eval",
      role: "member",
      tier,
      dbBinding: tier === "enterprise" ? "HYPERDRIVE_ENTERPRISE" : null,
      requestId: `eval-${q.id}`,
    } as TenantContext;
    const url = requireVar(tier === "enterprise" ? "ENTERPRISE_APP_DATABASE_URL" : "APP_DATABASE_URL");
    const found = await forTenant(url, tenant, (db) => db.query(POLICY_SEARCH_SQL, [toVectorLiteral(vectors[i]), EMBEDDING_MODEL]));
    results.set(
      q.id,
      found.map((r) => ({ document: String(r.document_id), line: Number(r.line), similarity: Number(r.similarity) })),
    );
  }

  const threshold = thresholdFor(EMBEDDING_MODEL);
  const { report, lines } = score(questions, results, threshold);
  console.log([`model ${EMBEDDING_MODEL}, threshold ${threshold}`, ...lines, thresholdWindow(questions, results), JSON.stringify(report)].join("\n"));

  // The baseline belongs to the main question set; a held-out set is only reported.
  if (questionFile() !== "evals/retrieval.json") return;
  const baseline = loadBaseline(EMBEDDING_MODEL);
  expect(report.foundInTop3).toBeGreaterThanOrEqual(baseline.foundInTop3);
  expect(report.abstainedCorrectly).toBeGreaterThanOrEqual(baseline.abstainedCorrectly);
});
