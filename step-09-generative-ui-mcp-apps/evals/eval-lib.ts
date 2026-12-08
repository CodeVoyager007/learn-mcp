// Scoring for the retrieval question set (book lesson 19.16). Shared by the
// real-model run (retrieval-live.ts) and the CI run (retrieval-ci.ts).
import { readFileSync } from "node:fs";
import type { PolicySetName } from "../src/policy-data";

export interface Question {
  id: string;
  set: PolicySetName;
  question: string;
  expect: { document: string; line: number } | "abstain";
}

// What a search returned for one question: the top three passages, BEFORE
// the threshold, so the report can show where a threshold would cut.
export interface Hit {
  document: string;
  line: number;
  similarity: number;
}

export interface Report {
  answerable: number;
  foundInTop3: number;
  offTopic: number;
  abstainedCorrectly: number;
  // Answerable questions the threshold wrongly turned into an abstention.
  falseAbstentions: number;
}

// EVAL_QUESTIONS picks another file, e.g. evals/holdout.json.
export function questionFile(): string {
  return process.env.EVAL_QUESTIONS ?? "evals/retrieval.json";
}

export function loadQuestions(): Question[] {
  return (JSON.parse(readFileSync(questionFile(), "utf8")) as { questions: Question[] }).questions;
}

export function loadBaseline(model: string): Report {
  const all = JSON.parse(readFileSync("evals/baseline.json", "utf8")) as Record<string, Report>;
  const baseline = all[model];
  if (!baseline) throw new Error(`No baseline for ${model} in evals/baseline.json`);
  return baseline;
}

// The same rule the tool uses: passages below the threshold don't count;
// no passage left means the search abstains.
export function score(questions: Question[], results: Map<string, Hit[]>, threshold: number): { report: Report; lines: string[] } {
  const report: Report = { answerable: 0, foundInTop3: 0, offTopic: 0, abstainedCorrectly: 0, falseAbstentions: 0 };
  const lines: string[] = [];
  for (const q of questions) {
    const hits = results.get(q.id) ?? [];
    const kept = hits.filter((h) => h.similarity >= threshold);
    const top = hits.map((h) => `${h.document}:${h.line}@${h.similarity.toFixed(3)}`).join("  ");
    if (q.expect === "abstain") {
      report.offTopic++;
      const ok = kept.length === 0;
      if (ok) report.abstainedCorrectly++;
      lines.push(`${ok ? "PASS" : "FAIL"} ${q.id} expect abstain | ${top}`);
    } else {
      report.answerable++;
      const want = q.expect;
      const found = kept.some((h) => h.document === want.document && h.line === want.line);
      if (found) report.foundInTop3++;
      if (kept.length === 0) report.falseAbstentions++;
      lines.push(`${found ? "PASS" : "FAIL"} ${q.id} expect ${want.document}:${want.line} | ${top}`);
    }
  }
  return { report, lines };
}

// The thresholds that would separate this run perfectly, if any: above every
// off-topic question's best match, and at or below every expected passage.
export function thresholdWindow(questions: Question[], results: Map<string, Hit[]>): string {
  let highestOffTopic = 0;
  let lowestExpected = 1;
  for (const q of questions) {
    const hits = results.get(q.id) ?? [];
    if (q.expect === "abstain") highestOffTopic = Math.max(highestOffTopic, hits[0]?.similarity ?? 0);
    else {
      const want = q.expect;
      const hit = hits.find((h) => h.document === want.document && h.line === want.line);
      lowestExpected = Math.min(lowestExpected, hit?.similarity ?? 0);
    }
  }
  return `best off-topic match ${highestOffTopic.toFixed(3)}, weakest expected passage ${lowestExpected.toFixed(3)}`;
}
