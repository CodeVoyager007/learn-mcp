# Architecture and boundaries

One Cloudflare Worker (`stockroom-mcp`) serves the MCP endpoint at `/mcp` (with
OAuth and the React pages for sign-in and consent), and runs the background
work itself: queues, Workflows and Durable Objects.

## Runtime shape

| Piece | What it is | Where it starts |
| --- | --- | --- |
| HTTP + OAuth + MCP | The Worker's `fetch` handler; Better Auth on D1 | `src/index.ts`, `src/auth/` |
| Tools, resources, prompts, skills, widgets | MCP methods registered on the server | `src/tools/`, `src/skills.ts`, `src/widgets.ts` |
| Tenant envelope | Verified token → `{ orgId, userId, role, requestId, tier }` | `src/tenant.ts` |
| The one door to Postgres | Picks the shared or dedicated database, sets the company, runs the query | `src/db.ts` (`forTenant`) |
| Background imports | Queue producer `bulk_import_orders`, consumer `queue()` | `src/imports.ts`, `src/import-consumer.ts` |
| Durable report | Workflow `SalesReportWorkflow` + approval event | `src/sales-report.ts` |
| Tasks extension | Tickets over report runs (`tasks/get`, `tasks/cancel`) | `src/tasks.ts` |
| Events extension | Outbox, subscriptions, poll and webhook delivery | `src/events.ts`, `src/event-methods.ts`, `src/webhooks.ts` |
| Per-user and per-company state | Durable Objects `UserState`, `CompanyUsage` | `src/user-state.ts`, `src/usage.ts` |
| Embeddings | Workers AI `bge-m3`, the only caller of the AI binding | `src/embed.ts` |

## Boundaries (and the check that enforces them)

`scripts/check-architecture.sh` greps the source and fails on any crossing.
It runs in CI on every push and by hand before a deploy.

| # | Rule | Why |
| --- | --- | --- |
| 1 | Only `src/db.ts` imports the Postgres driver (`pg`) or constructs a `Client`. | One door means one place to enforce the statement timeout, the transaction shape and the company setting. |
| 2 | Only `src/db.ts` reads the Hyperdrive bindings (`env.HYPERDRIVE*`). | Which database a company lives in is the tenant router's decision, never a tool's. |
| 3 | Only `src/db.ts` sets `app.tenant_id` (`set_config`). | Row-level security depends on the company being set for the transaction, in the same transaction as every query. `src/search.ts` sets only pgvector's `hnsw.iterative_scan`, a search knob, not a tenant. |
| 4 | Only `src/embed.ts` calls Workers AI (`env.AI`). | One embedder, one model version: vectors from two models are not comparable. |
| 5 | No file outside `src/auth/**` imports the auth module (`../auth`). | Sessions, tokens, OAuth clients and signing keys stay in the auth module; business code only sees the tenant envelope. |
| 6 | No Stripe key literals (`sk_test_`, `sk_live_`, `whsec_…`) in source. | Keys arrive as bindings; source is public. |

Outside the automated check, one review rule: D1 auth tables are queried only
in `src/auth/**`, `src/company.ts`, `src/tenant.ts` and `src/tools/company.ts`
(membership and the tenant registry are the only auth data business code may
read). The auth and scope test suites cover it.

The background paths keep the same boundaries: the queue consumer, the Workflow
steps and the event delivery all call `forTenant` (rule 1–3), never hold a
connection, and re-read the acting person's membership and role from D1 right
before a consequential write (the "authority at run time" rule).

## Data stores

- **D1 `stockroom-mcp-auth`**: users, sessions, companies, members, OAuth
  clients, tokens, consents, the tenant registry, audit log rows for auth
  events.
- **Neon Postgres, shared database** (`HYPERDRIVE`): every small company, kept
  apart by forced row-level security.
- **Neon Postgres, dedicated database** (`HYPERDRIVE_INDUS`): an enterprise
  company's own project, chosen by the tenant registry.
- **KV `SETTINGS_CACHE`**: each company's settings, keyed by
  `org:<orgId>:…`; the source of truth is the `company_settings` row.
- **Durable Objects**: a user's draft and write bucket (`UserState`), a
  company's usage meter (`CompanyUsage`, step 20).
- **Queues**: `stockroom-mcp-order-imports` (+ DLQ), `stockroom-mcp-events`
  (+ DLQ).
- **Workflow**: `stockroom-mcp-sales-report`.

## How to run the check

```bash
./scripts/check-architecture.sh
```

Exit 0 means every rule holds. Exit 1 prints each offending `file:line`. A
deliberate violation (importing `pg` in a tool) prints:

```text
FAIL: Postgres driver only in src/db.ts
  src/tools/orders.ts:1:import { Client } from "pg";
```

and that output is what step 17's `NOTES.md` records.
