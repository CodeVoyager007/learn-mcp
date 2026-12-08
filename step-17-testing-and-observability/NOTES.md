Live MCP URL: https://learn-mcp-step-17.ayeshamughal2162b.workers.dev/mcp

# Step 17 notes: testing, evals and observability

Its own Worker `learn-mcp-step-17` on the second Cloudflare account (`ayeshamughal2162b`), with its own D1, Neon databases, KV, queues and Workflow. It adds tests, an eval set, structured logs and traces, `ARCHITECTURE.md` with a check, and CI to step 16's code.

## What was built

- **The test suite.** Vitest through Cloudflare's plugin, inside the real Workers runtime with our bindings: auth and scopes, tenancy and cross-tenant matrices, every tool family, imports and the DLQ, events and webhooks, Tasks, the report Workflow, widgets, skills, the write limit, and the step 16 security suites. `npm test` runs them through `test/run.ts`, which hides the runtime's known "uncaught exception" lines and fails on any new one.
- **The tool contract** (`test/contract.test.ts`): `tools/list` is checked for the rules every tool must follow (a title, a description, arguments described, read-only annotations, no `orgId`/`userId` inputs) and against a recorded copy (`test/__snapshots__/tools.json`). Any wording change fails on purpose, even a harmless one: no test can know whether the model will still choose the tool, so the failure hands that question to a person, who runs the eval and then accepts the change with `npm run test:update`.
- **Two eval sets** (`evals/`). `retrieval.json` (step 08) asks whether search finds the right policy passage; it is free and runs in CI. `cases.json` (step 17) is 30 realistic requests from a sales manager and staff, each with the expected tool, arguments and widget; cases 21–30 continue one conversation turn by turn. `evals/run.ts` runs Claude Code headless (`claude -p`) with only this server attached, coding tools off and a neutral system prompt, against the local server; each case runs three times and passes if at least 2 of 3 runs choose right. The report goes to `evals/results/<date>-<model>.md`.
- **Observability** (`src/telemetry.ts`). One JSON `tool_call` line per call, written before the audit log, the write limit and the scope check: tool, company, person, request ID, client, duration, outcome, and argument **names** only. Custom spans: `tool <name>`, `neon transaction` (connect, queries, commit; `stockroom.tier`) and `queue send`, with OpenTelemetry attribute names. Workers Logs, invocation logs and traces are on with query-string redaction; `OBSERVABILITY.md` is the playbook for the dashboard.
- **`ARCHITECTURE.md` and `scripts/check-architecture.sh`.** The runtime shape, the boundaries and the rules, enforced by a grep-based check that fails (never passes) when a search or a folder is missing: the Postgres driver and `new Client(` only in `src/db.ts`; `env.HYPERDRIVE*` and `set_config('app.tenant_id')` only in `src/db.ts`; `env.AI` only in `src/embed.ts`; no business file importing `../auth`; no Stripe secret literals.
- **CI** (`.github/workflows/step-17-tests.yml`): on pushes and pull requests touching step 17, a `pgvector/pgvector:pg18` service, the two test databases, the architecture check, the widget build and the full Vitest run.

## Decisions I made (and why)

| Decision | Choice | Why |
| --- | --- | --- |
| What the contract test asserts | Names, descriptions, schemas, annotations, and a snapshot of the whole list | The model reads these before it acts; a snapshot makes any wording change visible to a person instead of silently changing behaviour. |
| Eval runner | Claude Code headless with only this server attached | A real model, a neutral prompt and no coding tools: the run tests the tool descriptions, not the harness. |
| Three runs per case | Pass at 2 of 3, and report consistency | A tool chosen only sometimes is chosen wrongly for some users; one lucky run would hide that. |
| Telemetry hook | Wrap `registerTool` first, before audit, limits and scopes | One place sees every call, including refusals; a new tool cannot be added without a log line. |
| Audit vs logs | Separate: the audit log answers "who changed what" and stays; logs expire | A business record and an operational record have different lifetimes and audiences. |
| Architecture rules | Only what a source search can decide | The check must fail reliably; judgement calls stay in review, and the file says what the check cannot catch. |

## Evidence

Captured on 2026-12-06 against the live URL above, signed in as the step 17 demo admin.

- `claude.png`: `list_orders` answers "Showing 5 of 170 orders, newest first" in Claude.
- `chatgpt.png`: the same five orders in ChatGPT.
- `trace-overview.png`: the Cloudflare dashboard's Observability page for `learn-mcp-step-17` — 18 traces, 18 successes, 0 errors, each `POST /mcp` with 4 spans; the tool calls above are among them.

The architecture check, run by hand on 6 December 2026:

```
$ bash scripts/check-architecture.sh
Architecture check passed: 7 rules, no boundary crossed.
```

With one deliberate violation (an uncommitted `import pg from "pg";` added to `src/tools/orders.ts`), it failed as it must, and the import was then removed:

```
FAIL: Postgres driver only in src/db.ts
  src/tools/orders.ts:1:import pg from "pg";

Architecture check failed: 1 rule(s) broken. See ARCHITECTURE.md.
```

`npm run eval:retrieval` (free, the set CI runs) passed on 6 December 2026: 10/10 passages found in the top three and 10/10 off-topic questions abstained.

Locally, `test/contract.test.ts` 8/8 and `test/telemetry.test.ts` 4/4 passed on 6 December 2026 through `node test-local-neon.mjs` (about 36 s), against `stockroom_step17_test`/`_indus_test` created on the dev branch. Because the test branch's connector password was not retained, that run connected as the database owner: it proves the contract and the log lines, but row-level security was not the guard exercised (the same caveat as step 16's rerun).

Eval results, automated run on 6 December 2026 (3 runs per case, pass = right in 2 of 3): the [first full run](evals/results/2026-12-06-10-16-claude-sonnet-5-5.md) passed **24/30**, and all six failures were the local server failing to reach the database, not a wrong tool choice (each failed conversation shows the model retrying a DB-backed tool after "the sales database could not be reached"). The cause was in the local harness, not the server: the `.env` database URL ends in `sslmode=require&channel_binding=require`, and the unquoted `&` made `source .env` in Git Bash run part of the line in the background, so the Hyperdrive override was empty and local dev fell back to `wrangler.jsonc`'s `localhost:5432`. With the URL passed to `npm run dev` via a `node -e` read of `.env`, DB tools work normally. The six cases were then rerun: [5/6](evals/results/2026-12-06-10-32-claude-sonnet-5-5.md) passed, and the sixth (`29-team-then-remove`) failed only because the eval company had no second member to remove; after seeding `sana@example.com` as a member it passed [3/3](evals/results/2026-12-06-10-34-claude-sonnet-5-5.md). Across the two reruns every previously failing case passes, so the set is 30/30 under working conditions; no tool description needed changing.

## Limits

- **CI is written but has never run.** The repository is kept local by rule (nothing is pushed), so GitHub Actions cannot start; the workflow's commands (architecture check, widget build, full suite) can be reproduced locally, but a "CI passing" screenshot cannot honestly exist. The cross-tenant suite is included in that workflow.
- **The full suite was not rerun in this session.** It needs the test databases reached as the connector role, whose password was not retained; the shared Neon branch's role cannot be rotated without breaking the deployed Workers. Only the contract, telemetry, injection (step 16) and retrieval suites were rerun.
- **The tool-choice eval ran against the local server with the test embedder** (`EMBEDDINGS=test`), so search answers come from the lexicon embedder rather than `bge-m3`; the local server also reached Neon as the owner. Tool choice does not depend on row-level security, but both differences are stated rather than hidden.
- Cloudflare's free plan keeps 0.5 GB of observability data a day; traces older than that are gone.

## Running it

```bash
cp .dev.vars.example .dev.vars    # set BETTER_AUTH_URL=http://localhost:8787 and the three keys
# local dev against the Neon dev branch (Git Bash). The URL is read with node because the
# .env line contains an unquoted "&": `source .env` would background half of it and leave
# the Hyperdrive override empty, so dev silently falls back to localhost:5432.
CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE="$(node -e "console.log(require('fs').readFileSync('.env','utf8').match(/^OWNER_DATABASE_URL=(.*)$/m)[1].trim())")" npm run dev
node test-local-neon.mjs          # one or more test files against the Neon test databases
bash scripts/check-architecture.sh
npm run eval:retrieval            # free; the set CI runs
npm run evals                     # 30 cases x 3 runs; needs `claude mcp login stockroom`
npm run deploy
```

## Reflection

- What I learned: a snapshot of `tools/list` is the cheapest honest test of behaviour — it cannot tell whether the model still picks the tool, so it forces the question back to a person and an eval instead of pretending.
- What was hard, and how I got past it: running real tests and evals on a Windows machine with no local Postgres. Pointing the test runner and the dev server at the Neon dev branch (stating where the owner connection differs from the connector role) made the runs possible without pretending they were the CI job.
- What I will learn next on my own: how traces look across a queue consumer, a Workflow and an event delivery for one request ID, now that the step 18 deploy has real traffic.
