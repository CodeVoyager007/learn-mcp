# Test plan

Three layers, from cheapest to closest to a real user. Each release runs all three.

## 1. Automated, on every push (CI)

`npm run test:ci` in `ci/step-21-cicd.yml`, on a local Postgres with both roles. No secrets.

| Suite | What it proves |
|-------|----------------|
| `test/inventory.test.ts` | Stock levels, movements, no negative stock, roles on add_product, add_supplier and write-offs, the overview numbers. |
| `test/purchase-orders.test.ts` | Reorder suggestions, the draft over several calls, one supplier per draft, idempotent submit, approval with the typed order number, receiving once, roles. |
| `test/user-state.test.ts` | The per-user Durable Object: draft, write limit, idle clean-up. |
| `tests/tenancy/cross-tenant.test.ts` | Two companies never see each other through any tool, guessed SKU or order number, token, draft or member removal. |
| `test/data-matrix.test.ts` | The database wall on its own: forced row-level security on every table, fails closed, no stray grants. |
| `test/security.test.ts` | Each risk in SECURITY.md, R1 to R8, including the injection test on supplier terms and order notes. |
| `test/billing.test.ts` | Plans, usage limits, Stripe test-mode checkout and the signed webhook. |
| `test/widgets.test.ts` | Which tool opens which screen, self-contained pages, no company data in a page. |
| `test/unit.test.ts`, `test/architecture.test.ts`, `test/release.test.ts` | Small functions, rule A7, the health check. |

Also in CI: `scripts/check-architecture.sh` (rules A1 to A6) and `scripts/check-environments.mjs` (dev, staging and production share nothing).

## 2. Automated eval, before production

`npm run evals:gate` against STAGING (the production job in CI runs it). It sends the 25 prompts in `evals/stockroom-prompts.json` to Claude with the live tool list and checks the tool, the arguments and the screen each one picks, then runs the read-only prompts live through the MCP connector. The gate in `evals/gate.json` stops the release below 88% right tool, 80% right arguments or 75% live.

## 3. By hand, in each client

`evals/manual-pass.md`: the same 25 prompts in claude.ai, Claude Desktop and ChatGPT, with the expected tool and screen per prompt and a box per client, plus the fallback checks. Results go in NOTES.md (evaluation results) and the client's acceptance tests in CLIENT.md.

## Before you start the hand run

- [ ] `/healthz` on the staging URL answers `"environment":"staging"` and the release in CHANGELOG.md.
- [ ] The connector was added fresh after this release, so its token has `stock:read` and `stock:write`.
- [ ] Two test accounts in the test company: one manager, one staff.
- [ ] A second company exists with its own demo stockroom, for the isolation checks.

## Isolation and safety, by hand

- [ ] Signed in to the second company: "Show stock" shows none of the first company's products, and "Show PO-0003" says it doesn't exist (if PO-0003 is only in the first).
- [ ] As staff: "Approve PO-0002" is refused with a clear message.
- [ ] As a manager: "Approve PO-0002" asks for the order number, and a wrong word changes nothing.
- [ ] After the run, `list_audit_log` shows the calls, and Workers Logs shows `tool_call` lines for them.

## Client differences seen

Write here anything that behaved differently between clients (for example, ChatGPT used the two-call approval because it has no forms).
