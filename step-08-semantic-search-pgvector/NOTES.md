Live MCP URL: https://learn-mcp-step-08.ayeshamughal2162.workers.dev/mcp

# Step 08 notes: search by meaning with pgvector

Project defence video: https://drive.google.com/file/d/1_yPo5eB6o2rYl1YE3v772XmMbsKNJEdT/view?usp=sharing

## Screenshots and which build they came from

"Shared" is the shared company (the main account, the standard policy set, first-order limit 5%). "Enterprise" is the second account (the wholesale policy set, first-order limit 7%). All files are in this folder, and all are cropped to remove the browser chrome, URL, avatar, taskbar and clock.

| File | App and account | What it shows | Taken |
| --- | --- | --- | --- |
| `claude.png` | Claude Desktop, shared | Cited answer to "can I give a brand new shop 8% off the first order": 5% cap from discounts line 6, 10% ceiling from line 5 | 2 Dec 2026, 10:36 AM, on the 0.45 build |
| `claude-abstain.png` | claude.ai, shared | The wifi question: the tool's own result begins `ABSTAINED`, and Claude says the policies don't cover it | 3 Dec 2026, 5:25 PM, on the 0.50 build |
| `chatgpt.png` | ChatGPT, enterprise | Same question: 7% limit from discounts line 6, plus line 5 (15% ceiling) and line 3 | 3 Dec 2026, 4:59 PM |
| `chatgpt-abstain.png` | ChatGPT, enterprise | The wifi question: ChatGPT says the policy doesn't cover it | 3 Dec 2026, 5:00 PM |
| `chatgpt-shared-company.png` | ChatGPT, shared | Same question: 5% limit from discounts line 6 | 3 Dec 2026, 5:05 PM |
| `chatgpt-shared-company-abstain.png` | ChatGPT, shared | The wifi question: "The connector returned no matching policy passages" | 3 Dec 2026, 5:06 PM |

What these do and don't show:

- The same question gets a different answer in each company (5% for shared, 7% for enterprise). Each company is only given its own policy set.
- The cited-answer screenshot in `claude.png` was taken on the 0.45 build. A cited answer does not depend on the threshold, and the 0.50 build was deployed later that day, but it was not retaken.
- ChatGPT does not show the tool's raw result, so the ChatGPT screenshots show the model's answer only. `claude-abstain.png` shows the tool's own `ABSTAINED` result. At 0.45 this same question scored 0.454 and did **not** abstain, so this result is evidence that the 0.50 build is the one deployed.
- The wifi question was seen before the threshold was changed to 0.50, so it confirms the fix and does not count as a fresh test. The fresh questions are in `evals/holdout.json` and `evals/holdout2.json`.
- The earlier wifi screenshots from the 0.45 build (`abstained: No`, similarity 0.454 against credit-terms line 6, Threshold 0.45) are kept out of the submission on purpose. They are why the threshold was raised to 0.50.

## Test status

`npm test` passed **182 of 182** on 5 December 2026, with `--retry=2` because the WSL network to the enterprise Neon database drops connections.

The first run after I raised the threshold from 0.45 to 0.50 had 8 failures, all in `test/data-matrix.test.ts` and `tests/tenancy/cross-tenant.test.ts`. Every one was a network error (`EAI_AGAIN` or `Connection terminated unexpectedly`) from my WSL reaching the enterprise Neon database, not an assertion about data or isolation. A WSL probe showed the enterprise dev host failing 40 of 40 lookups. The same files passed when the network was stable, and the final run above was green. The threshold change only touches the search tools' threshold value, and the policy-search tests cover it.

## What was built

- Migration `0009_policy_passages_pgvector.sql`: enables `vector`, adds `policy_documents` and `policy_passages` (org_id, document_id, line, content, `embedding vector(1024)`, the company in every key and in the foreign key), and adds `description`, `description_model` and `description_embedding vector(1024)` to `products`. Forced row-level security with USING and WITH CHECK on both new tables, the same as step 6. The connector role gets SELECT only.
- Migration `0010_vector_indexes.sql`: HNSW indexes (`vector_cosine_ops`) on the passage and product embeddings.
- `src/embeddings.ts`: `bge-m3` through the `AI` binding. It throws unless every vector has 1,024 finite numbers. `EMBEDDER=test` selects a deterministic hashed test embedder. There is one threshold per model.
- `src/policy-data.ts`: two policy sets, each with 3 documents (discounts, returns, credit terms) written as numbered rules. The shared company (standard set) may give at most 10% off. The enterprise company (wholesale set) may give at most 15%. Product descriptions for the 12 SKUs are here too.
- `src/policy-tools.ts`: `search_sales_policy` and `find_products`. Both are read-only, and both cite document and line (or SKU). They return `abstained: true` below the threshold.
- `npm run embed`: loads one passage per rule, plus the product descriptions, for every company in the tenants registry, into that company's own database.
- `evals/retrieval.json` (12 questions) and `evals/holdout.json` (3 fresh ones). `npm run eval:retrieval` runs them with the real model. `npm run eval:retrieval:ci` runs them with the test embedder, and the GitHub Actions workflow `.github/workflows/step-08-retrieval.yml` runs that on every push.
- `tests/tenancy/policy-search.test.ts`: 20 tests for search isolation on both tiers.

## Decisions

- **One database, same rules.** Passages and embeddings live in the same Neon tables as the sales data, under the same forced RLS. The enterprise company's passages live in its own database. No separate vector database.
- **The question is embedded before the transaction opens.** A slow Workers AI call never holds a database connection. The search then runs inside `forTenant()`, with the company taken from the verified token.
- **Two walls, each tested on its own.** The search SQL filters on `org_id = $1`, and RLS filters every row. Each is tested separately: the SQL is run as the owner (who bypasses RLS), and the tables are read as the connector with no WHERE clause.
- **Vectors carry their model.** Each document and product records which model embedded it, and the search only compares vectors from the same model. A question embedded by bge-m3 compared with a passage from the test embedder would give a confident, random answer. Each model places meaning in its own space, so the question and the passages must use the same model.
- **Passages are written only by the owner** (`npm run embed`). The connector can only read them. Prompt 6 (`add_policy_document`) was skipped to save usage.
- **The policy set is picked by tier**: shared companies get standard, enterprise companies get wholesale. So `npm run embed` needs no list of company ids.
- **D1** is a fresh `learn-mcp-step-08-auth` database. Only the users, accounts, companies and members were copied from step 7, so the org ids match the Neon rows the branches inherited. Sessions, tokens and signing keys were not copied.
- **No hybrid search.** We kept to vector search only, as decided.
- **Workers AI from Node.** The scripts use the token from `wrangler login` (`wrangler auth token`). It is held in memory only and is never printed or written to a file.

## Threshold choice: 0.50 (changed after the live wifi result)

**History, in order, so the numbers stay honest:**

1. I first tried 0.5 on the 12-question set, then moved it to **0.45**. That was between the best off-topic match (0.389) and the weakest correct hit (0.542), and it changed none of the 12 results.
2. After the first deploy, the live wifi prompt ("what does our sales policy say about the wifi password at the Lahore warehouse?") scored **0.454** against credit-terms line 6. That is above 0.45, so the tool returned `abstained: false` with an unrelated passage. Claude and ChatGPT both ignored it, but the tool should have abstained itself. This was real evidence that 0.45 was too low.
3. At ayesha's decision I raised the threshold to **0.50**. This was changed **after** seeing that live result, so the wifi question can no longer count as a fresh test. I made no further tuning after this point.

Real-model results at **0.50** from `npm run eval:retrieval` (bge-m3, step-08-dev branches, as the connector role under RLS):

| Measure | Result |
| --- | --- |
| Found in the top three | 9 of 10 |
| Correct abstentions | 2 of 2 |
| False abstentions | 0 |
| Best off-topic match (main set) | 0.389 |
| Weakest correct hit (main set) | 0.542 |

**The miss (std-5).** The question was "Can I mark down the sunflower oil for a loyal client?", and the expected passage was discounts line 7 ("Cooking oil and ghee are never discounted..."). The top three were discounts lines 5 and 6 and a credit-terms line, all between 0.50 and 0.52, and line 7 was not among them. My reading is that the question's words "mark down", "sunflower oil" and "loyal client" don't map closely enough onto the rule's words "cooking oil", "ghee", "never discounted" and "supplier fixes their price". The model leans on the overall "discount for a customer" meaning, which the general discount rules match better. Those passages score above 0.50, so the tool does not abstain here: it returns general discount rules instead of the right one. Rewording the rule to name the products ("sunflower oil and banaspati ghee") would likely fix it. I left the miss in place so the number stays honest.

**Fresh questions, round 1** (`evals/holdout.json`, run once at 0.45, before the change):

| Question | Expected | Result |
| --- | --- | --- |
| "My customer bought 60 bags of atta in one go. Do they get anything extra off?" | discounts line 8 | PASS, ranked 2nd (0.548) |
| "Can a sales rep raise a client's credit ceiling on their own?" (enterprise) | credit-terms line 6 | PASS, ranked 1st (0.759) |
| "What time does the Karachi office close on Fridays?" | abstain | PASS, best match 0.428 |

**Fresh questions, round 2** (`evals/holdout2.json`: 6 questions written after the wifi result, not used to choose 0.50, run once at 0.50, with no tuning afterwards):

| Question | Expected | Result |
| --- | --- | --- |
| "The rice we delivered was past its expiry date. How quickly must the shop tell us?" | returns line 5 | PASS, ranked 1st (0.703) |
| "How many times does a new buyer have to pay on the doorstep before we let them buy on account?" | credit-terms line 3 | PASS, ranked 1st (0.657) |
| "What extra do we charge a client who is more than two months behind on paying us?" (enterprise) | credit-terms line 7 | PASS, ranked 1st (0.752) |
| "Where can I find the Karachi branch manager's phone number?" | abstain | PASS, best match 0.453 |
| "What is the weather forecast for Lahore this weekend?" (enterprise) | abstain | PASS, best match 0.347 |
| "How do I reset the password on my work laptop?" | abstain | PASS, best match 0.434 |

All 3 on-topic questions stayed above 0.50 (lowest 0.657), and all 3 off-topic ones fell below it. The off-topic side is the close call: the branch-manager question scored 0.453, the wifi question 0.454 and the laptop-password question 0.434, all against credit or returns rules that share loosely related words. So the margin below 0.50 is only about 0.05, and the margin above it (the weakest correct hit in the main set, 0.542) is about 0.04. 0.50 looks sensible for this small set, but it isn't a proven value. A client with more documents should re-measure it with their own question set.

## What the CI run with the test embedder can and can't prove

The CI run (`npm run eval:retrieval:ci`) uses the hashed test embedder: each word, cut to its first five letters, is hashed into one of 1,024 slots. Two texts score as close only when they **share words**. It knows nothing about meaning.

- **It can prove:** the question set is well formed (12 questions, valid expectations); the passage splitter still puts each rule on the same line (a moved line fails the expected citation); the top-three-then-threshold rule still abstains on the off-topic questions; and the embedder still returns 1,024-number vectors. All of this runs with no network, no account and no secrets.
- **It can't prove:** that a question in the user's own words finds the right rule. With the test embedder only 2 of 10 answerable questions are found, and 7 are false abstentions, because the questions deliberately avoid the policy's exact words. That is expected, and it is why the CI baseline is 2/10 and 2/2, not the real numbers. Only `npm run eval:retrieval` with bge-m3 measures retrieval quality, and only those numbers set the threshold (the live wifi result then moved it from 0.45 to 0.50, see above).
- The unit and tenancy tests use the same test embedder. There, it is enough to prove isolation: a canary searched in its exact words scores 1.0 for its owner, so if it were visible to another company, it would rank first.

## Planted bugs

Each bug was planted on its own, the policy search test file was run, and the bug was reverted. The scratch script is outside the repo. `grep -rn PLANTED src` is empty, and RLS was confirmed forced again on the dev branch afterwards.

| # | Planted bug | Caught? | Caught by |
| --- | --- | --- | --- |
| 1 | Search SQL without the company filter: `WHERE (p.org_id = $1 OR true)`, which still passes the `org_id = $1` text check in `forTenant` | Yes | The policy search test file failed. This plant is aimed at the "wall 1" tests, which run the search SQL as the owner (no RLS) and expect only the given company's rows. The end-to-end tool tests alone would still pass, because RLS holds. I did not capture the exact failing test names for this run. |
| 2 | `policy_passages` without row-level security (`NO FORCE` and `DISABLE` on the shared dev branch) | Yes | The policy search test file failed. This plant is aimed at the "wall 2" tests: the connector reading with no WHERE clause, reading with no company set, and the check that RLS is enabled and forced. I did not capture the exact failing test names for this run either. |
| 3 | No similarity threshold (the filter replaced by `() => true`), so the tool never abstains | Yes | "abstains on a question the policies don't cover, with no passages" |

## Indexes and EXPLAIN

At today's size (16 passages per company), the plan is the same with or without the HNSW index: a **sequential scan** filtered on the company, then a sort by `<=>`. Even with `enable_seqscan = off`, Postgres picks the primary key index for `org_id`, not the HNSW index. Reading 16 rows is cheaper than walking a graph.

The index starts to matter at roughly tens of thousands of passages in one database, where comparing the question with every vector becomes the slow part. On a shared table there is one catch: HNSW finds the nearest vectors across all companies first, and the company filter (and RLS) is applied after. With many companies, a small company could get fewer than three results unless `hnsw.ef_search` is raised. The question set would show this.

## Cost (per 1,000 passages)

- **Storage:** about 4 KB per vector (1,024 numbers of 4 bytes each), plus the row text and roughly as much again for the HNSW index. That is about 8 to 10 MB per 1,000 passages, against Neon's free 0.5 GB per project. Measured: 16 passages took 200 kB, and 336 kB with the index, mostly page overhead at this tiny size.
- **Workers AI:** bge-m3 costs about 1,075 neurons per million input tokens (a 4-token call measured 0.0043 neurons). At about 30 tokens per rule, 1,000 passages cost about 32 neurons. That is well inside the free 10,000 neurons per day, and about $0.0004 beyond it. Each search embeds one short question, so it costs almost nothing.

## Prompts to try (for screenshots)

Connect `https://learn-mcp-step-08.ayeshamughal2162.workers.dev/mcp` as a custom connector. Sign in as the main account (shared company) for Claude, and as the second account (enterprise company) for the second run.

**Cited policy answer (Claude and ChatGPT):**

```text
Using the Stockroom connector, can I give a brand new shop 8% off the first order they place with us? Quote the rule and cite the document and line.
```

Expected: the shared company answers no, the limit is 5% (discounts, line 6). The enterprise company answers no, the limit is 7% (discounts, line 6).

**Abstention (Claude and ChatGPT):**

```text
Using the Stockroom connector, what does our sales policy say about the wifi password at the Lahore warehouse?
```

Expected: `search_sales_policy` returns `abstained: true` (the best match scores 0.454, under the 0.50 threshold), and the model says the policies don't cover it. At the old 0.45 threshold this prompt did NOT abstain in the tool, which is why the threshold was raised.

Optional extras:

```text
Using the Stockroom connector, what's the biggest discount we are ever allowed to give? Cite the rule.
```

```text
Using the Stockroom connector, find me something in our catalog for washing clothes by hand.
```

Crop out emails and company ids before saving `claude.png` and `chatgpt.png`.

## Resources (step 08)

| Kind | Name | Used for |
| --- | --- | --- |
| Neon branch (shared project) | step-08, step-08-dev | Live, and local or tests |
| Neon branch (enterprise project) | step-08, step-08-dev | Live, and local or tests |
| D1 | learn-mcp-step-08-auth | Auth data |
| Hyperdrive | learn-mcp-step-08, learn-mcp-step-08-enterprise (caching off) | `HYPERDRIVE`, `HYPERDRIVE_ENTERPRISE` |
| KV | TENANT_KV (step 08) | Company settings cache |
| Workers AI | `@cf/baai/bge-m3` | `AI` binding |

## Reflection

- What I learned: search by meaning turns the question and every policy rule into numbers (vectors), and the closest ones win, so it finds the right rule even when my words are different. The question and the rules must come from the same model, and the tool must abstain when nothing is close enough, so it says "I don't know" and doesn't guess.
- What was hard, and how I got past it: the threshold. At 0.45 the wifi question still brought back a credit rule (0.454), so after seeing it live I moved it to 0.50 and wrote down that this question can't count as a fresh test. The first run after that change had 8 failures, but every one was a network error from my WSL reaching the enterprise Neon database, not an assertion, and the final run passed 182 of 182 with retries because the network kept dropping.
- What I will learn next on my own: build the admin tool `add_policy_document` that I skipped, then step 9 with the widgets. I also want to understand hybrid search properly, since I left it out.
