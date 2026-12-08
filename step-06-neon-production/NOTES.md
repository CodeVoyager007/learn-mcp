**Live `/mcp` URL:** https://learn-mcp-step-06.ayeshamughal2162.workers.dev/mcp

# Step 06 notes: production data tools on Neon

## What this step adds

- The Worker reaches Neon only through **Hyperdrive**, with the `pg` driver, as a least-privilege **connector role** (`stockroom_app`). Neon's HTTP driver is gone from the Worker; the scripts and tests still use it as the owner.
- **Row-level security**, enabled and forced on every table that holds a company's rows (the five 3NF tables and the five staging tables), with `USING` and `WITH CHECK` on `current_setting('app.tenant_id', true)`.
- One helper, **`forTenant(tenant, fn)`** (`src/sales-db.ts`): connects, opens one transaction, runs `set_config('app.tenant_id', $1, true)` with the company from the verified token, runs the tool's queries and commits. Every tool uses it.
- Three new tools (`src/order-tools.ts`):
  - `list_orders`: newest first, filters for date range, customer (part of a name or email) and product SKU, cursor pagination (20 per page by default, 50 at most), plus how many orders match in total.
  - `get_sales_summary`: totals (orders, revenue, average order value) plus rows grouped by month, product or customer. It reuses the reviewed queries behind `answer_business_question`.
  - `create_order`: validated, and written in one transaction. The order and all its lines are saved, or nothing is.
- The step 5 tools (`describe_schema`, `answer_business_question`, `compare_designs`) and the admin tool are unchanged, apart from running through `forTenant`.

## Decisions I made (and why)

| Decision | Choice | Why |
| --- | --- | --- |
| Driver | `pg` 8.23.1, a new `Client` per tool call on `env.HYPERDRIVE.connectionString` | This is the Hyperdrive pattern. Hyperdrive keeps the real Neon connections warm, so connecting is cheap, and the Worker holds nothing between requests. |
| Hyperdrive caching | **Off** (`--caching-disabled`, confirmed with `wrangler hyperdrive get`) | A cache keyed on the SQL text can't see `app.tenant_id`. Two companies running the same query would get each other's cached rows. |
| Two roles | `neondb_owner` runs migrations and seeding. `stockroom_app` is the only role the Worker uses. | `neondb_owner` has `BYPASSRLS` on Neon (checked: `rolbypassrls = true`), so it must never serve tool calls. |
| How the connector role is made | `CREATE ROLE` in migration 0006 (no password), then `npm run db:connector` sets a random password per branch | Roles made in the Neon console or with neonctl join `neon_superuser`, which has `BYPASSRLS`. A role made in SQL has no memberships (a test checks this). The password never sits in a committed file. |
| Connector rights | `SELECT` on the five tables, `INSERT` on `orders` and `order_items`, `SELECT` on `staging.flat_sales` (for `compare_designs`), nothing else | Least privilege. It has no `UPDATE`, `DELETE`, `TRUNCATE` or DDL, can't touch the other staging tables, and can't run the copy and delete functions (`EXECUTE` revoked from `PUBLIC`). |
| `TRUNCATE` | Revoked from the owner too | Row-level security doesn't apply to `TRUNCATE` (book lesson 19.10). |
| Who may create orders | **Any member** of the company, not only admins | Recording sales is everyday staff work. Admin-only actions stay with company settings and members. |
| `create_order` input | An existing `customer_id`, plus 1 to 20 lines of `{sku, quantity}`. The date defaults to today and can't be in the future. Each SKU appears once. | It never creates customers or products on the fly, which keeps the write small and checkable. `list_orders` shows customer ids, and `get_sales_summary` by product shows SKUs. |
| Line price | Copied from today's `products.list_price` into `order_items.unit_price` | This keeps the step 5 design: a line keeps the price it sold at. |
| Order number | The company's next `SO-` number, with a per-company advisory lock (`db.lockCompany()`), and `UNIQUE (org_id, order_no)` as the backstop | Two orders created at once would otherwise pick the same number. Tested with 5 simultaneous orders. |
| Pagination | A keyset cursor on `(ordered_on, order_id)`, base64url | Unlike `OFFSET`, it stays correct when orders arrive between pages. It carries no company: row-level security decides what a cursor can reach. |
| Two walls | Kept step 5's check that refuses any business query without `org_id = $1`, in addition to row-level security | Each wall catches bugs the other misses (see the planted bugs below). |
| Reads | `BEGIN READ ONLY` for every tool except `create_order` | Even a mistake in our own SQL can't write. |
| Errors and logs | The log gets only the Postgres error code and message. The model gets one fixed, recoverable message. | No parameters, rows, `detail` or connection string end up in logs or tool results (lesson 19.10). |
| Dropped connections | `forTenant` retries the connect, `BEGIN` and `set_config` up to 3 times, never the tool's own queries | Retrying before any query runs is safe, even for a write. |
| Local dev | `npm run dev` points the `HYPERDRIVE` binding at `APP_DATABASE_URL` from `.dev.vars` (via `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE`) | This keeps the connector password out of `wrangler.jsonc`. |

## Neon branches

| Branch | Parent | Used by |
| --- | --- | --- |
| `step-06` | `step-05` | The deployed Worker, through Hyperdrive config `learn-mcp-step-06` (`2350f35668ab4900bce9b7b2aae8c09f`), as `stockroom_app` |
| `step-06-dev` | `step-06` | `npm run dev` and `npm test` |

Migration 0006 is applied to both, and each branch's `stockroom_app` has its own password.

## Tenant isolation

- The company comes only from the verified token (step 4). No tool takes a company or user id, and a test checks every tool's input.
- **Database wall:** forced row-level security with `USING` and `WITH CHECK`. It fails closed: with no company set, `current_setting(..., true)` is null (or `''` on a pooled connection that set it before), so the query sees and writes nothing. The company is set per transaction (`set_config(..., true)`), so a reused Hyperdrive connection never carries it into the next request.
- **Code wall:** every business query must filter on `org_id = $1`, and `$1` is always the tenant.
- **Identical "not found":** `create_order` with another company's customer id or SKU gives exactly the same message as with an id or SKU that doesn't exist. Tested.
- **The gaps row-level security doesn't cover (lesson 19.10), each tested:** the connector has no `BYPASSRLS`, no superuser and no role memberships. Neither role has `TRUNCATE`. The connector can reach no `SECURITY DEFINER` function and no view or materialized view. Hyperdrive caching is off. The company is in every key (step 5).

### Data matrix (`test/data-matrix.test.ts`, book lesson 19.12)

Alice and Bob both get the demo data. Bob also gets rows nobody else has: a customer, a product, an order and a spreadsheet row. Then:

- **Database wall, as `stockroom_app`:** for every readable table, company A set with no `WHERE` clause shows only A's rows, and with no company set it shows nothing. Inserting a row for B while A is set is refused. `UPDATE`, `DELETE`, `TRUNCATE`, DDL, the staging functions and the other staging tables all give "permission denied". RLS is forced, and both clauses are present on all 10 tables.
- **Tool wall, as Alice:** all 23 tool calls (describe_schema, all 10 questions, all 5 comparisons, 4 list_orders filter sets including Bob's customer, SKU and date, 3 summaries) show none of Bob's markers. Positive checks confirm Bob sees his own rows and Alice sees her own. A static check confirms every tool query has the company filter.

### The planted bugs and what caught them

Each bug was planted, the matrix was run against `step-06-dev`, and then the bug was removed (the code and the policy are back as they were).

| Planted bug | What failed | Caught by |
| --- | --- | --- |
| 1. A tool with no `WHERE` company filter (`o.org_id = $1` removed from `list_orders`) | 8 tests: every `list_orders` matrix call, Bob and Alice seeing their own rows, and the static "company filter in every query" check | The code wall refused the query, and the static check |
| 2. A policy without a real `WITH CHECK` (`ALTER POLICY ... ON orders WITH CHECK (true)`) | 2 tests: "refuses to insert a row for company B while company A is set", and "every policy has USING and WITH CHECK" | The database wall tests |
| 3. A query outside `forTenant` (`list_orders` counting on its own connection, with no company set) | 1 test: "shows Alice her own data in every read tool" got `matching_orders` 0 | Failing closed: with no company, row-level security returned nothing, and the positive check noticed |

Note on bug 2: if a policy has no `WITH CHECK` at all, Postgres reuses `USING` for it. So the bug that actually leaks is a permissive check such as `WITH CHECK (true)`, which is what we planted.

## Deployed and checked (2026-12-01)

- `npm test`: **107 tests pass** against `step-06-dev` (6 files: data matrix, orders, sales, tenant, stateless, auth surface).
- New D1 database `learn-mcp-step-06-auth`, with migrations applied remotely, and a new `BETTER_AUTH_SECRET`. **You sign up again on this step's server.**
- Live smoke test: `/mcp` with no token answers 401, with `WWW-Authenticate` pointing at the protected-resource metadata. The metadata and the auth server metadata load, and the sign-in page returns 200.
- After you sign up, seed your company on the deployed branch (`OWNER_DATABASE_URL` set to the `step-06` owner connection string for that one command):
  `npm run db:seed-company -- --email you@example.com --remote`

## What each client did (2026-12-01)

Both screenshots are collages of cropped, zoomed screenshots, with the browser and taskbar cropped out. The prompt in both clients was "Show me my 10 most recent orders then Show me the next page and Create an order for Karachi Foods: 3 x RICE-5 and 2 x OIL-5".

- **ChatGPT** (`chatgpt.png`): it called `list_orders` twice, getting page 1 (SO-1195 to SO-1186, out of 195) and then page 2 by cursor (SO-1185 to SO-1176). It said 175 older orders remained. It looked up Karachi Foods (customer 35) and the two SKUs, then **asked for confirmation before writing**. After "I confirm", `create_order` saved **SO-1196**, PKR 15,030, dated 1 December 2026.
- **Claude** (`claude.png`): its first page already showed ChatGPT's SO-1196 at the top. Both clients reach the same company, because the company comes from the token. The next page by cursor showed SO-1186 to SO-1177. It confirmed with the user, and after "yes go ahead" `create_order` saved **SO-1197**: 3 x Basmati Rice 5kg at Rs 2,690 plus 2 x Sunflower Oil 5L at Rs 3,480 = PKR 15,030. Those are today's list prices, copied into each line.
- The order numbers came out one after another (SO-1196, then SO-1197) across the two clients. The totals match the list prices.

## How to confirm requests go through Hyperdrive

- `npx wrangler deploy` lists `env.HYPERDRIVE (2350f356...) Hyperdrive Config` among the bindings, and the Worker has no `DATABASE_URL` secret at all, so it can't reach Neon any other way.
- Cloudflare dashboard, **Storage & Databases > Hyperdrive > learn-mcp-step-06 > Metrics**: queries and connections appear while you use the tools in Claude. Cache hits stay at 0 because caching is off.
- `npx wrangler hyperdrive get 2350f35668ab4900bce9b7b2aae8c09f` shows `"user": "stockroom_app"` and `"caching": { "disabled": true }`.

## Running it

```bash
cp .dev.vars.example .dev.vars   # BETTER_AUTH_SECRET, OWNER_DATABASE_URL for step-06-dev
npm run db:migrate               # applies db/migrations to that branch, as the owner
npm run db:connector             # sets stockroom_app's password, writes APP_DATABASE_URL
npx wrangler d1 migrations apply learn-mcp-step-06-auth --local
npm run dev
npm test
```

## Prompts to try in Claude and ChatGPT

1. "Show me my 10 most recent orders." Then: "Show me the next page."
2. "List all of Karachi Foods' orders in 2026."
3. "Which orders included RICE-5 in November 2026?"
4. "Give me a sales summary by month for 2026, and tell me which month was best."
5. "Who are my top 5 customers by revenue, and what is my average order value?"
6. "Create an order for Karachi Foods: 3 x RICE-5 and 2 x OIL-5." (It should confirm first, then show an SO- number and the total.) Then: "Show my latest order" to see it at the top.
7. Isolation check: "Create an order for customer 999999 with 1 x RICE-5." It should answer "Customer 999999 not found", the same answer you would get for another company's customer.

## Reflection

- What I learned: row-level security only helps if it fails closed and the role the Worker uses cannot bypass it; a cache keyed on SQL text cannot see the tenant, so caching has to be off.
- What was hard, and how I got past it: I had to create the connector role in SQL rather than in the Neon console, because console and neonctl roles join `neon_superuser` and carry `BYPASSRLS`. Then I planted three bugs (a missing company filter, `WITH CHECK (true)`, and a query outside `forTenant`) and watched which tests caught each one.
- What I will learn next on my own: how one server can route different companies to different databases without letting a registry row point one company at another's.
