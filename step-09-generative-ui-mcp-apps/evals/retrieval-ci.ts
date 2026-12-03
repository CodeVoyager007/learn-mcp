// `npm run eval:retrieval:ci`: the question set in CI, with no network, no
// account and no database. It ranks the policy passages in memory with the
// deterministic TEST embedder and the same top-three-then-threshold rule as
// the tool, and fails if either number drops below evals/baseline.json.
//
// What this can and can't prove (see NOTES.md): the test embedder matches
// shared WORDS, not meaning, so its scores are low on questions phrased in
// the user's own words. It catches a broken question set, a broken passage
// splitter (lines move), a broken threshold rule or a broken embedder. It
// can't show that the real model finds the right rule; only
// `npm run eval:retrieval` with bge-m3 can, and those numbers set the
// threshold.
import { expect, it } from "vitest";
import { TEST_EMBEDDING_MODEL, testEmbed, thresholdFor } from "../src/embeddings";
import { passagesFor, type PolicySetName } from "../src/policy-data";
import { type Hit, loadBaseline, loadQuestions, score } from "./eval-lib";

// Both vectors are unit length, so the dot product is the cosine similarity.
const cosine = (a: number[], b: number[]) => a.reduce((sum, x, i) => sum + x * b[i], 0);

it("retrieval with the test embedder meets the baseline", () => {
  const questions = loadQuestions();
  const passages = Object.fromEntries(
    (["standard", "wholesale"] as PolicySetName[]).map((set) => [set, passagesFor(set).map((p) => ({ ...p, vector: testEmbed(p.content) }))]),
  );
  const results = new Map<string, Hit[]>();
  for (const q of questions) {
    const v = testEmbed(q.question);
    const ranked = passages[q.set]
      .map((p) => ({ document: p.documentId, line: p.line, similarity: cosine(v, p.vector) }))
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, 3);
    results.set(q.id, ranked);
  }
  const threshold = thresholdFor(TEST_EMBEDDING_MODEL);
  const { report, lines } = score(questions, results, threshold);
  console.log([`model ${TEST_EMBEDDING_MODEL}, threshold ${threshold}`, ...lines, JSON.stringify(report)].join("\n"));

  expect(questions).toHaveLength(12);
  const baseline = loadBaseline(TEST_EMBEDDING_MODEL);
  expect(report.foundInTop3).toBeGreaterThanOrEqual(baseline.foundInTop3);
  expect(report.abstainedCorrectly).toBeGreaterThanOrEqual(baseline.abstainedCorrectly);
});
