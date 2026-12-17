# Architecture and its boundaries

Stockroom Inventory is one Cloudflare Worker. This file says which part may do what. `scripts/check-architecture.sh` checks the rules a text search can check, and CI runs it on every push (`ci/step-21-cicd.yml`). Rule A7 is checked by a test instead.

These rules are mine. An agent may propose a change to a rule, but a rule and the code it governs never change in the same commit.

## The parts

| Folder or file | What it is |
|---|---|
| `src/index.ts` | The Worker's entry: routes `/mcp`, the sign-in and billing pages, `/stripe/webhook` and `/healthz`; checks Origin, the token and the rate limit before any MCP code runs. |
| `src/server.ts` | Builds one `McpServer` per request for one verified tenant, and registers every tool and screen. |
| `src/tool-guard.ts` | The wrapper in front of every tool: scopes, write limit, usage meter (with a refund when a call stops to ask), audit row, structured log, trace span. |
| `src/stock-tools.ts`, `src/purchase-order-tools.ts` | The inventory tools. |
| `src/company-tools.ts`, `src/admin-tools.ts`, `src/billing-tools.ts` | Company settings and people, the audit log, plans and upgrades. |
| `src/inventory-db.ts` | The only door to the company's data: one transaction per call, the company set from the token, row-level security plus our own `org_id = $1` check on every query. |
| `src/inventory-queries.ts` | Shared read queries (stock rows, products by SKU, one order). They take a `TenantDb`, never a client. |
| `src/tenant-registry.ts` | Reads and writes the tenants registry. |
| `src/tenant.ts`, `src/tenant-router.ts` | Turn a verified token into a tenant (roles manager and staff), build every Durable Object name, and pick the database (shared only). |
| `src/user-state.ts` | Durable Object per user: the purchase-order draft, the write limit, one-time approvals. |
| `src/company-usage.ts` | Durable Object per company: this month's usage units. |
| `src/stripe.ts`, `src/stripe-webhook.ts`, `src/billing-store.ts`, `src/billing-pages.ts` | Stripe test-mode checkout, the signed webhook, the billing rows and the pages outside the chat. |
| `src/observability.ts` | Structured log lines and trace spans. |
| `widgets/` | MCP Apps (React), built into single HTML files. |
| `scripts/` | Node scripts you run by hand (migrate, seed, evals, Stripe setup). Never imported by the Worker. |
| `test/`, `tests/` | Tests. Never imported by the Worker. |

## Rules

| Id | Rule | Why | Checked by |
|---|---|---|---|
| A1 | Only `src/inventory-db.ts` and `src/tenant-registry.ts` open a database transaction or call `set_config`. | The company is set in one place, from the token, for one transaction only. | `check-architecture.sh` |
| A2 | Only `src/inventory-db.ts` and `src/tenant-registry.ts` import the Postgres driver (`pg`). Nothing in `src/` or `widgets/` imports Neon's HTTP driver. Tools and widgets never import a database driver. | A tool with its own client could skip the company setting and our query check. | `check-architecture.sh` |
| A3 | Durable Object names are built only with `tenantObjectName()`. | A name from tool input could reach another user's or company's object. | `check-architecture.sh` |
| A4 | No Workers KV. Company settings live in Neon, under row-level security. | One less store to keep apart per company; settings are read once per call, so a cache saves little. | `check-architecture.sh` |
| A5 | Secrets are read from `env` only where they are used: `BETTER_AUTH_SECRET` in `src/auth.ts`, `REQUEST_STATE_KEY` in `src/server.ts`, `STRIPE_SECRET_KEY` in `src/billing-tools.ts`, `STRIPE_WEBHOOK_SECRET` in `src/stripe-webhook.ts`. The owner database URL is never read in `src/` (only by scripts and tests). | Fewer places that can log or return a secret. The Worker never holds the owner role. | `check-architecture.sh` |
| A6 | `widgets/` never imports from `src/`; `src/` never imports from `test/`, `tests/` or `scripts/`. | Widgets run in the client and must not carry server code; test code must not ship. | `check-architecture.sh` |
| A7 | No tool input schema has a company or user id field (`org_id`, `company_id`, `user_id`, ...). | The company and the user always come from the verified token. | `test/architecture.test.ts` |

## What the check can't see

The top of `scripts/check-architecture.sh` lists it: rules broken through a variable or an oddly written import, and misuse of the helpers inside the allowed files. The cross-tenant suite (`tests/tenancy/`), the data matrix (`test/data-matrix.test.ts`), `test/security.test.ts` and review cover those.
