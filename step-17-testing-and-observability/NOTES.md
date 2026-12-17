Live server: https://learn-mcp-step-17.ayeshamughal2162b.workers.dev/mcp

# Step 17: Testing, evals and observability

## Test plan: what each kind of test catches

- **Unit tests** (`test/unit.test.ts`): one function at a time, no request or database: the approval binding, outcome and error names for logs, tenant key and object names, CSV parsing, report periods, webhook URL and signature checks. They point straight at the broken function, and they caught a wrong idea of mine while writing them: a report's end date is exclusive.
- **Integration tests over MCP** (the other files in `test/`): real `/mcp` requests through the Worker's own fetch handler, signed in as test users, with the real D1, Durable Objects, queues, Workflows and Postgres. They catch wiring: auth, scopes, approvals, tool results, background jobs.
- **Isolation tests** (`tests/tenancy/cross-tenant.test.ts`, plus parts of `test/events.test.ts`, `test/report-tasks.test.ts`, `test/security.test.ts`): two companies, and every way one could reach the other's data. Run in CI on every push.
- **Evals** (`evals/`): whether a real model picks the right tool, arguments and widget for real prompts. Tests can't catch a confusing description; evals can.

## Evals

- `evals/tool-choice.json`: 30 prompts from a sales manager and staff, each with the expected tool, arguments and widget.
- `npm run evals` (`scripts/evals.mjs`): part 1 sends each prompt with the tools from the staging server's `tools/list` to the Claude API and records the chosen tool and arguments (nothing runs); part 2 runs 8 read-only prompts with the server attached through the MCP connector. Results go to `evals/results/api-<date>.md`. Needs `EVAL_MCP_URL`, `EVAL_MCP_TOKEN` and Claude API credentials in `.dev.vars` (see `.dev.vars.example`).
- `evals/manual-pass.md`: the same 30 prompts for claude.ai and ChatGPT, first pass and final pass.
- Automated run: Not run. There is no Claude API key set up (`ANTHROPIC_API_KEY`), so `npm run evals` could not run.
- Manual pass (`evals/manual-pass.md`): ChatGPT first pass on 13 December 2026, 24 of 30 passed. Failed: s01, s02, s03 (picked `answer_business_question`, no chart), s14 (the prompt uses a customer id that is not in the demo data), s17 (draft had no customer, so it did not submit), s22 (asked first, did not update). claude.ai on 14 December 2026: the 22 read-only prompts, 17 of 22 passed first time (one shared chat); s07 and s10 passed when run again in new chats, s06, s08 and s09 still failed (Claude used the sales summary instead of `answer_business_question`). The 8 prompts that change data were not run in claude.ai. ChatGPT final run on 14 December: s01 passed, s02 and s03 failed again; s14, s17 and s22 change data and were not run again.

### Tool set review (to decide after the first results)

Candidates where the model may confuse tools, to check against the results before changing anything:

- `get_sales_summary` and `answer_business_question` both answer "top products" and "top customers". Option: keep `get_sales_summary` for the chart (month, product, customer) and drop those two questions from `answer_business_question`.
- `start_sales_report` and `generate_sales_report` build the same report (step 13 and step 14). Option: keep `generate_sales_report` only.
- `create_order` and the draft tools (`add_to_draft`, `submit_draft`) both create orders. Option: keep both, but say in `create_order`'s description "for a complete order in one go; use the draft tools to build one over several messages".
- `list_recent_events` and `list_audit_log` could both answer "what happened recently?". The audit log is admin-only and about tool calls; the descriptions say so.

## Observability

Every tool call logs one structured line (`event: "tool_call"`) and has an `mcp.tool` trace span; database transactions, queue sends and Workflow calls have their own spans (`src/observability.ts`). Workers Logs and traces are on in `wrangler.jsonc`. Where to look: [OBSERVABILITY.md](OBSERVABILITY.md).

## Architecture check

Rules: [ARCHITECTURE.md](ARCHITECTURE.md). The first run failed on code I hadn't changed: rule A5 ("owner database URLs never appear in `src/`") matched the type declarations in `src/env.d.ts`, which only declare the names for the tests. The rule was too broad, not the code: it now matches reading them (`env.OWNER_DATABASE_URL`).

The deliberate break: I added `import { Client } from "pg";` to `src/draft-tools.ts` (not committed) and ran the check. It printed:

```text
RULE A2: src/draft-tools.ts:3:import { Client } from "pg";
Architecture check failed. See ARCHITECTURE.md for each rule.
```

and exited 1. After undoing the edit it printed `Architecture check passed: rules A1 to A6 hold.` With the `src/` folder moved away it printed `CHECK ERROR: folder src is missing` and exited 2, so a broken setup can't pass.

## CI

`ci/step-17-ci.yml`, copied to `.github/workflows/step-17-ci.yml` at the repository root: on every push that touches this step it runs the architecture check, a typecheck and the whole test suite (cross-tenant suite included) against a pgvector Postgres service. No Neon and no secrets: `test/ci/prepare-db.sh` builds the two test databases the way Neon has them, and `test/ci/neon-http-standin.mjs` answers the test helpers' Neon HTTP queries from that Postgres.

CI passing on GitHub Actions: screenshots/ci-pass.png

## Tests

`npm test`: 288 of 288 passed in 21 files locally. The same suite through the CI path (`test/ci/prepare-db.sh`, the stand-in, `npm run test:ci`) also passed 277 of 277 before the unit and architecture tests were added. Against the step 17 Neon databases (remote), the suite was run once: 253 passed, 35 failed across 11 files, every failure Neon connectivity (30 second timeouts, `Connection terminated unexpectedly`, or 500 `fetch failed`), with no assertion failures and no rerun.

## Screenshots

- `claude.png`: top products for 2026 in the sales chart widget.
- `chatgpt.png` and `screenshots/`: the same question in ChatGPT.
- `screenshots/ci-pass.png`: the passing CI run on GitHub Actions.
- Not captured yet: eval results and a trace.
- In the ChatGPT pictures I blacked out my sidebar and any email addresses.

## Defence video

Not needed for this step. Defences are for the milestone steps (15, 18 and 21 here).

## Problems I hit

- **A regex leaked into my tool schema.** A Zod `.regex` with `\p{Cc}` in `src/playbook.ts` was published in the tool's JSON Schema, which some clients can reject. I replaced it with `.refine`, which runs only on my server. I learned that the schema a client sees has to stay simple.

## Reflection

- What I learned: Tests and evals catch different things. Tests passed, but in ChatGPT 6 of 30 eval prompts still picked the wrong tool or did not finish.
- What was hard and how I got past it: Remote test runs were full of Neon connection errors. Running the same suite against a local Postgres showed none of them were real bugs.
- What I will learn next on my own: Merge the tools that overlap and run the evals again in both clients.
