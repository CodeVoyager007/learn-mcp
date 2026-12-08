# Architecture and handover: Stockroom Inventory

One Cloudflare Worker (`learn-mcp-step-21`) serves the MCP endpoint at `/mcp`,
the OAuth pages, the billing endpoints, the CSV upload link and the printable
purchase order. It is a separate product from the step 20 sales assistant: its
own Worker, D1, Hyperdrive, queue and Stripe price, with every resource name
prefixed `learn-mcp-step-21`. Step 20's Worker is never touched.

## Runtime shape

| Piece | What it is | Where it starts |
| --- | --- | --- |
| Composition root | The only file that imports both platform and product code | `src/index.ts` |
| HTTP, OAuth, `/mcp` | `fetch` handler; origin check, JWT check, then the MCP handler | `src/index.ts`, `src/platform/auth/auth.ts` |
| Tenant context | Verified token to `{ orgId, userId, role, tier, requestId }` | `src/platform/tenant.ts` |
| Per-request server | Built for every request; confirmations, audit, limits, scopes, tools | `src/index.ts` (`createServer`) |
| The only door to Postgres | Picks the database, opens the transaction, sets the company | `src/platform/db.ts` (`forTenant`) |
| Inventory tools | 25 tools for stock, suppliers, purchasing, imports and admin | `src/inventory/register.ts` and subfolders |
| Widgets | Five MCP Apps views, built from `widgets/` into static assets | `src/inventory/widgets.ts` |
| CSV imports | Queue producer, consumer, status and the Tasks fallback | `src/inventory/imports/` |
| Billing | Stripe Checkout, portal, webhook and plan limits, test mode | `src/platform/billing/`, `src/inventory/tools/billing.ts` |
| Rate limits | 300 calls and 20 writes a minute per person | `wrangler.jsonc`, `src/platform/rate-limit.ts` |
| Audit and telemetry | One audit row per change; one log line and span per call | `src/platform/audit.ts`, `src/platform/telemetry.ts` |
| Web pages | Sign-in, company choice, consent, account, imports, printable PO | `web/`, `public/` |
| Version | `GET /version` returns the deployed commit for the smoke test | `src/index.ts` |

There are no Durable Objects, no Workflow, no KV cache and no Workers AI binding
in this product. The import queue replaces the Workflow, and the rate-limit
binding replaces the per-user Durable Object the sales assistant used.

## Request path for one tool call

1. `fetch` checks the `Origin` header first. A page that is not claude.ai,
   chatgpt.com or this server gets 403 before any token is read.
2. `requireMcpAuth` verifies the access token against our own JWKS: signature,
   issuer, expiry, and audience equal to this server's `/mcp` URL. A missing or
   bad token gets 401 with the resource metadata URL.
3. `resolveTenant` reads `sub` and `org_id` from the token, then reads the
   membership and role from D1 on every request. No membership means 403. The
   tenant registry row supplies the tier, and a company on an unknown tier is
   refused rather than sent to the shared database.
4. The per-person call limit (300 a minute) runs before the server is built.
5. `createServer` runs for this request only, so no state is shared between
   callers. It installs confirmations, audit, the write limit (20 a minute),
   scope checks and then the product's tools.
6. A tool queries Postgres only through `forTenant`, which opens a transaction
   as `stockroom_app`, runs `set_config('app.tenant_id', $1, true)` for that
   transaction only, and runs the tool's queries. Reads are `READ ONLY`;
   writes commit or roll back as one unit.

## Boundaries (and what enforces them)

| # | Rule | Enforced by |
| --- | --- | --- |
| 1 | Nothing under `src/platform/` imports product code. The platform must survive replacing the product. | `test/boundary.test.ts`, run on every test run |
| 2 | Only `src/index.ts` imports both platform and product, and wires them. | The same test and review |
| 3 | Only `src/platform/db.ts` imports `pg`, reads `env.HYPERDRIVE` and sets `app.tenant_id`. | Review and grep; any second door would be visible in `src/` |
| 4 | No Stripe secrets in source: `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` are Worker secrets. Price and portal ids are public vars. | `wrangler.jsonc` plus the secrets list below |
| 5 | The tenant never comes from tool input. Tools receive a tenant context, not ids. | Tool schemas, the contract test, the cross-tenant suite |

The background path keeps the same rules: the queue consumer re-reads the
message's tenant and writes in one transaction per batch, and every write is
idempotent because queue delivery is at least once.

## Data stores

- **D1 `learn-mcp-step-21-auth`** (`DB`): Better Auth tables (users, sessions,
  accounts, companies, members, OAuth clients, tokens, consents, signing keys),
  rate-limit rows, and the tenant registry.
- **Neon Postgres** (`HYPERDRIVE`, shared tier): `company_settings`,
  `audit_log`, `billing_accounts`, `billing_checkouts`, `stripe_events`,
  `imports`, `import_rows`, `import_uploads`, `products`, `suppliers`,
  `supplier_items`, `stock_settings`, `stock_movements`, `stock_levels`,
  `po_counters`, `purchase_orders`, `purchase_order_lines`, `deliveries`,
  `company_playbook`, `po_contributors`.
- **Queue `learn-mcp-step-21-imports`** plus its dead-letter queue: batches of
  100 rows, at most 3 consumers at once. The DLQ consumer marks rows failed so
  `check_import` always reaches an end.
- **Rate-limit bindings** `MCP_CALLS` and `WRITE_CALLS`: approximate counters
  at each Cloudflare location, keyed by company and user.
- **Stripe, test mode**: Checkout, the customer portal, and a signed webhook at
  `/api/stripe/webhook`. Plans are Free, Inventory at 79 dollars a month, and
  Enterprise by contract.

## Tenant isolation

- The company comes from the verified token and is checked against membership
  on every request. No tool takes a company or user id.
- Every company table is created through `public.enable_company_rls()`, which
  enables and forces row-level security, adds `USING` and `WITH CHECK` against
  `app.tenant_id`, and removes `TRUNCATE`. With no company set, the setting is
  NULL and every row is filtered out, so the default is fail closed.
- The Worker logs in as `stockroom_app`, a role with no `BYPASSRLS`, no schema
  write rights except the grants each migration makes, and no `TRUNCATE`.
- Confirmations bind the action to the company, the user, the tool and a digest
  of the arguments, with an expiry, so an echoed confirmation cannot be reused
  by another caller.
- Proof: the cross-tenant suite and the data matrix run every table as the
  connector role, with and without a company, and the billing attack tests
  check that a webhook cannot change another company's plan.

## Deploy topology

| | Production | Staging |
| --- | --- | --- |
| Worker | `learn-mcp-step-21` | `learn-mcp-step-21-staging` |
| D1 | `learn-mcp-step-21-auth` | `learn-mcp-step-21-staging-auth` |
| Hyperdrive | production Neon branch | staging Neon branch |
| Queue | `learn-mcp-step-21-imports` and DLQ | `learn-mcp-step-21-staging-imports` and DLQ |
| Rate limits | namespaces 2101 and 2103 | namespaces 2111 and 2113 |

Nothing is shared between the two. Staging lists every binding itself, so a
missing one fails the deploy instead of borrowing production's. Secrets are set
per environment with `wrangler secret put`: `BETTER_AUTH_SECRET`,
`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, and the database password used by
`db/app-role.ts`. No secret is written to a tracked file.

## Setup and handover

A new client:

1. In Claude: Settings, Connectors, Add custom connector,
   `https://learn-mcp-step-21.ayeshamughal2162c.workers.dev/mcp`. Sign in on
   the consent page and approve `stockroom:read`, `stockroom:write` and
   `stockroom:admin` as needed.
2. In ChatGPT, developer mode: add the same URL and sign in the same way.
3. As owner, set the buying rules with `update_company_playbook` and the
   approval limit with `update_company_settings`.
4. Load the catalog with `import_inventory_file` (CSV up to 1,000 rows and
   100 KB), open the one-time upload link, and follow progress with
   `check_import`.
5. Invite staff with `invite_member`. Members count stock and receive
   deliveries; suppliers, playbook, settings, approvals over the limit and the
   audit log stay with admins.
6. Upgrade with the checkout link from `get_my_plan`. In test mode, card
   4242 4242 4242 4242 with any future expiry works, and the webhook updates
   the plan in under a minute.

Operators:

```bash
npm ci
npm run db:migrate          # Neon, as the owner
npm run db:app-role         # gives stockroom_app LOGIN and a random password
npm run db:seed             # demo companies
npm run dev                 # local Worker, local Postgres
npm test                    # 356 tests, workerd against the test database
npm run deploy:staging
npm run deploy:production
```

Handover documents: `README.md` (the brief and the prompts), `NOTES.md` (the
decisions, evaluation, demo script and price), `CLIENT.md` (acceptance tests in
the client's words), `SECURITY.md` (the threat list), `evals/` (the evaluation
set and runner).

## Known limits and fallbacks

- **Tasks**: offered only to clients that send the Tasks capability. Neither
  target client does yet, so imports report through `check_import`. Both paths
  are tested.
- **Skills**: Claude reads the `weekly-reorder-review` skill. ChatGPT does not
  request skills, so `get_company_playbook` returns the same lines fenced as
  data.
- **Widgets**: Claude renders the MCP Apps views. Clients without widget
  support get the same information as text, except a purchase order's line
  items, which render only in the widget.
- **Rate limits** are approximate and counted per Cloudflare location. They
  stop a runaway script, not a determined attacker.
- **One database**: every company shares one Neon database, kept apart by
  forced row-level security. The dedicated enterprise tier is not built for
  this product.
- **Stripe is test mode.** Going live needs live prices, a live portal
  configuration, a live webhook secret and one real purchase checked.
- **Tests need a reachable database.** The suite runs against Neon from this
  laptop and can fail on a dropped connection; the documented setup is a local
  Postgres, where the same suite runs quickly.
