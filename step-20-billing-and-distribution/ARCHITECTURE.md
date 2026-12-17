# Step 17: Architecture and its boundaries

Stockroom's MCP server is one Cloudflare Worker. This file says which part may do what. `scripts/check-architecture.sh` checks the rules a text search can check and runs in CI on every push (`ci/step-17-ci.yml`). Rule A7 is checked by a test instead.

These rules are mine. An agent may propose a change to a rule, but a rule and the code it governs never change in the same commit.

## The parts

| Folder or file | What it is |
|---|---|
| `src/index.ts` | The Worker's entry: routes `/mcp`, the auth pages and the queues; checks Origin, the token and the rate limit before MCP code runs. |
| `src/server.ts` | Builds one `McpServer` per request for one verified tenant, and registers everything. |
| `src/tool-guard.ts` | The wrapper in front of every tool: scopes, write limit, audit row, structured log, trace span. |
| `src/*-tools.ts`, `src/order-resource.ts`, `src/skills.ts`, `src/report-tasks.ts`, `src/event-tools.ts` | Tools, resources, prompts, tasks and events. They get a `ForTenant` function, never a database client. |
| `src/sales-db.ts` | The only door to the company's data: one transaction per call, the company set from the token, row-level security plus our own `org_id = $1` check. |
| `src/tenant-registry.ts` | Reads and writes the tenants registry (which tier and database a company uses). |
| `src/tenant.ts` | Turns a verified token into a tenant, and builds every KV key and Durable Object name. |
| `src/user-state.ts`, `src/company-events.ts` | Durable Objects (per user, per company). |
| `src/import-consumer.ts`, `src/event-publisher.ts`, `src/sales-report-workflow.ts`, `src/background-tenant.ts` | Background work: queues and the Workflow. |
| `src/observability.ts` | Structured log lines and trace spans. |
| `widgets/` | MCP Apps (React), built into single HTML files. |
| `scripts/` | Node scripts you run by hand (migrate, seed, evals). Never imported by the Worker. |
| `test/`, `tests/` | Tests. Never imported by the Worker. |

## Rules

| Id | Rule | Why | Checked by |
|---|---|---|---|
| A1 | Only `src/sales-db.ts` and `src/tenant-registry.ts` open a database transaction or call `set_config`. | The company is set in one place, from the token, for one transaction only. | `check-architecture.sh` |
| A2 | Only `src/sales-db.ts` and `src/tenant-registry.ts` import the Postgres driver (`pg`). Nothing in `src/` or `widgets/` imports Neon's HTTP driver. Tools, resources and widgets never import a database driver. | A tool with its own client could skip row-level security's company setting and our query check. | `check-architecture.sh` |
| A3 | Durable Object names are built only with `tenantObjectName()`. | A name from tool input could reach another user's or company's object. | `check-architecture.sh` |
| A4 | KV is read and written only in `src/company-settings.ts`, with keys from `tenantKey()`. | Every key starts with the company, so one company's cache can't answer another. | `check-architecture.sh` (where), review (the key helper inside that file) |
| A5 | Secrets are read from `env` only where they are used: `BETTER_AUTH_SECRET` in `src/auth.ts`, `REQUEST_STATE_KEY` in `src/server.ts`, `STRIPE_SECRET_KEY` in `src/billing-tools.ts`, `STRIPE_WEBHOOK_SECRET` in `src/stripe-webhook.ts`. The owner database URLs are never read in `src/` (only by scripts and tests). | Fewer places that can log or return a secret. The Worker never holds the owner role. | `check-architecture.sh` |
| A6 | `widgets/` never imports from `src/`; `src/` never imports from `test/`, `tests/` or `scripts/`. | Widgets run in the client and must not carry server code; test code must not ship. | `check-architecture.sh` |
| A7 | No tool input schema has a company or user id field (`org_id`, `orgId`, `company_id`, `user_id`, ...). | The company and the user always come from the verified token. | `test/architecture.test.ts` |

## What the check can't see

The top of `scripts/check-architecture.sh` lists it: rules broken through a variable or an oddly written import, and misuse of the helpers inside the allowed files. Tests (the cross-tenant suite, `test/security.test.ts`) and review cover those.
