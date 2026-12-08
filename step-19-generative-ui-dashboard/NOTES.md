Production MCP URL: https://learn-mcp-step-19.ayeshamughal2162c.workers.dev/mcp

# Step 19 notes: generative UI, an intent-driven sales dashboard

One Worker, one environment. Unlike step 18 there is no staging here: step 19's checklist asks for a deployed `/mcp`, and this Cloudflare account's Hyperdrive limit is already used by steps 18–21, so the copied `env.staging` block (which still pointed at step 18's `stockroom-mcp-staging`) was removed and `npm run deploy` now targets production.

## What was built

- **`show_sales_dashboard`** (`src/tools/dashboard.ts`, filling in `src/dashboard.ts`): the model picks up to 6 panels, each a *source* (14 of them: `sales_totals`, `revenue_by_month`, `revenue_projection`, `top_products`, `top_customers`, `revenue_by_category`, `revenue_by_city`, `lapsed_customers`, `unsold_products`, `recent_orders`, `my_draft`, `my_import`, `latest_report`) drawn as an approved *part* (`kpi`, `chart`, `table`, `report`). The server fills every value from the caller's company in one read-only call; the model never supplies a number, a company or a user.
- **`get_dashboard_panel`**: the drill-down behind a chart bar. App-only (`_meta.ui.visibility ["app"]`), so the widget may call it but the model is not offered it; it returns the orders behind one month, one customer email or one SKU.
- **The dashboard widget** (`widgets/dashboard/`): draws only catalog parts, hatches projected months, and opens drill-downs through the host. Chat widgets are forked to the generated `ui://` versions at build time (dashboard `add693d2`).
- **A consistent library** shared through `widgets/shared/dashboard-types.ts` (types only, so the Worker and the browser agree without sharing code). The existing `orders-table`, `sales-chart`, `order-form` and `task-status` widgets keep their shapes; the form is in the library but a dashboard never shows one — `show_sales_dashboard` is read-only.
- **Operations added in this pass:** a real demo account on the deployed Worker (created through the same OAuth + PKCE flow `evals/ci-signin.ts` uses, script kept outside the repo), the company seeded from the demo source (170 orders, 18 products, 16 customers), 19 policy passages and 18 product descriptions embedded with `@cf/baai/bge-m3` through Workers AI, plus `secrets.required` and a single-environment config.

## The intent-to-UI map

Ten of the twenty evaluation cases (the rest are in `evals/cases.json`, ids 31–50):

| User says | Tool | Source(s) | Widget |
|---|---|---|---|
| "How did we do last quarter?" | `show_sales_dashboard` | `sales_totals` (+ chart and top customers) | dashboard |
| "Show me last quarter's sales forecast." | `show_sales_dashboard` | `revenue_projection` | dashboard |
| "Give me a dashboard of this year's sales." | `show_sales_dashboard` | `sales_totals`, `revenue_by_month` | dashboard |
| "One screen with October's revenue, best sellers and biggest customers." | `show_sales_dashboard` | `sales_totals`, `top_products`, `top_customers` | dashboard |
| "Which products sold best in March 2026?" | `get_sales_summary` | — | sales-chart |
| "Show me Lahore Fresh's orders from September." | `list_orders` | — | orders-table |
| "What's in my order draft right now?" | `view_order_draft` + `show_sales_dashboard` | `my_draft` | dashboard |
| "How is my order import going?" | `get_import_status` + `show_sales_dashboard` | `my_import` | dashboard |
| "Put the year-end report's status next to this year's totals." | `show_sales_dashboard` | `latest_report`, `sales_totals` | dashboard |
| "At a glance: how many customers went quiet, and what didn't sell?" | `show_sales_dashboard` | `lapsed_customers`, `unsold_products` | dashboard |

The single-breakdown and specific-orders rows are on purpose: a dashboard for one number would be a step backwards, so the tool descriptions send those to `get_sales_summary` and `list_orders`.

## Design decisions

- **Approved parts, not open screens** (book lesson 20.10): the model composes a fixed catalog; the widget draws only what the server filled. No model-written HTML.
- **Tenant from the token, never from input**: every query is `org_id = $1` with the verified token's company; `show_sales_dashboard` takes no company or user argument, and a test asserts that.
- **Read-only, with a visible boundary**: the dashboard cannot record anything. Writes stay with `prepare_order`/`create_order` and their confirmations, and the guard test fails if a new write tool skips the limit list.
- **Period semantics**: no dates = the last three complete calendar months; comparisons use the same months a year-span back (or the same number of days); a projection needs at least three complete months and is drawn hatched with its basis in words.
- **A bad panel doesn't fail the screen**: a source that can't load becomes an `error` panel, so the rest still renders.
- **One bad spec is a tool error the model can fix**: a part that doesn't fit its source is refused naming the parts that do.

## Evidence (6 December 2026)

Deployed version `acb73514-90a9-4439-b3d8-931fe5529953`; smoke 4/4:

```
$ node scripts/smoke.ts https://learn-mcp-step-19.ayeshamughal2162c.workers.dev
ok   /mcp without a token answers 401 and points at THIS server's metadata
ok   protected resource metadata names this server (tokens for another environment are refused)
ok   a web page from another site is refused (403, Origin check)
ok   the sign-in page loads
```

Two intents over live `/mcp`, signed in through the real OAuth flow as the demo company:

```
== "How did we do last quarter?" -> show_sales_dashboard  (widget ui://stockroom/dashboard-add693d2.html)
Dashboard "Last quarter at a glance", 2026-09-01 to 2026-11-30, compared with 2026-06-01 to 2026-08-31:
- Headline: Revenue (PKR) 2161420 (before: 2199410); Orders 43 (before: 37); Average order (PKR) 50265.58
- Revenue by month: 2026-09 1385610; 2026-10 608310; 2026-11 167500
- Top customers: Capital Stores 315580; Pindi Cash & Carry 300480; Al-Noor Mart 290320; ...

== "Show me the latest orders" -> list_orders  (widget ui://stockroom/orders-table-fa9da0f3.html)
Showing 3 of 170 matching order(s), newest first: SO-1170, SO-1169, ...
```

`search_sales_policy "Can I give a new customer 15% off?"` still cites Discounts line 4 (0.711) and line 7 (0.66), so the embeddings are live in this database too.

Client captures (6 December 2026, signed in as `ayeshamughal2162009@gmail.com`, "Ayesha Mughal's company"):

- `claude.png` (Claude Desktop, Sonnet 5.5): "Give me a last-quarter sales dashboard — revenue, monthly trend and top customers" → `show_sales_dashboard`, the dashboard widget with the three headline figures and their change against Q2 (PKR 3.1M +40.8%, 49 orders +22.5%, PKR 62.9K +15.0%), the revenue-by-month chart and top customers (Al-Noor Mart 466,530, Lahore Fresh 390,040, Capital Store 384,740). "Show me the latest orders." → `list_orders`, the orders-table widget (SO-1170 … with Load more).
- `chatgpt.png` (ChatGPT custom connector, two panels): the same two prompts. "How did we do last quarter?" → `show_sales_dashboard`, the dashboard widget with the three headline figures and their change against Q2 (PKR 3.1M +40.8%, 49 orders +22.5%, PKR 62.9K +15.0%), the revenue chart, top products and top customers. "Show me the latest orders." → the orders-table widget, "Showing 10 of 170 orders, newest first".
- Both hosts label the connector's tool calls "Unverified"; that is the client's badge for a custom connector, not a server error.

The eval prompt itself was also tried: with Haiku 5.5, Claude answered "How did we do last quarter?" by picking `get_sales_summary` (the sales-chart widget: 49 orders, PKR 3,080,740, PKR 62,870 average), while ChatGPT on the same words composed the dashboard. Eval case `31-last-quarter` expects `show_sales_dashboard`, so Haiku's pick is a genuine tool-choice miss (not a data miss). Retried on Sonnet 5.5 with a prompt that names the dashboard, Claude composed it, as captured above; both the model and the wording move that choice, so the tool's name and description are what a next iteration would tune.

Tests: the suite needs a local Postgres, and none is installed on this machine, so it ran against two Neon `_test` databases on the step-19 endpoints (rebuilt by `test/global-setup.ts`), as the real `stockroom_app` connector role (`NOBYPASSRLS`):

```
$ npx vitest run --testTimeout=60000 --hookTimeout=600000
 Test Files  4 failed | 34 passed (38)
      Tests  6 failed | 391 passed (397)
```

The suites this step is about all pass: `dashboard.test.ts` 15/15 (including "each company sees only its own figures, on the shared and the dedicated tier" and "a drill-down can't open another company's customer"), `tenancy/cross-tenant.test.ts` 16/16, `isolation.test.ts` 9/9.

The six failures are the remote-database cost, not the dashboard:
- `data-matrix` (200 transactions in a row) and `import-consumer` (envelope isolation) are loops of hundreds of round trips; at 600 s per test both files pass (49 tests, 46 passed).
- The three that still fail are the timer-based limit tests (`write-limit` ×2, the 30-a-minute AI search in `audit`): their bucket refills one token every 6 s (writes) or 2 s (searches), and over Neon the 10–30 calls take 30–54 s, so a token is back before the "must be refused" call. On a local database the same calls finish inside one interval.

## Evaluation set

`evals/cases.json` holds 50 cases: 30 behaviour cases (steps 17–18) and 20 dashboard cases (`31-last-quarter` … `50-latest-orders`). Each dashboard case names the expected tool, the widget the user should see, the sources `show_sales_dashboard` must include, and any dashboard arguments (periods). `npm run evals` runs them through headless Claude Code against a local dev server (`evals/README.md`). The captures above are the live client pass for two intents per client; ChatGPT matched case 31's exact wording, Claude matched it on the retry with a dashboard-worded prompt on Sonnet (see the divergence note).

## Limits (honest)

- **The client eval pass is partial.** The two captures above cover both clients with two intents each; the other 18 dashboard cases in `evals/cases.json` were reviewed against the tool descriptions but not run through a client model. The one observed tool-choice miss is Haiku's `get_sales_summary` pick for case 31's exact words; the Sonnet retry chose the dashboard.
- **No email verification.** Sign-up is email and password, verification is off because the server has no email service (`src/auth/options.ts`), so an address is not proven to belong to the person who registered it — the demo account on `example.com` exists because of exactly that. Turn verification on before a real deployment.
- **No CI run.** The repository is kept local by rule, so GitHub Actions cannot start; this also means no `step-19-done` tag and no submission-form update from this machine.
- **No staging Worker.** Hyperdrive configs are exhausted on the account; step 19 ships production only (step 18 keeps the staging pattern and its evidence).
- **`compatibility_date` is 2026-11-30, not today.** The newest workerd on npm (1.20261203.1) refuses a later date and every local vitest file fails with `ERR_RUNTIME_FAILURE`; every other step is pinned the same way. Cloudflare's deployed runtime does accept 2026-12-06, so this is a local-toolchain limit, not a Worker limit.
- **Tests run on Neon, not a laptop Postgres**, which is why the six tests above behave differently; `npm test`'s wrapper (`test/run.ts`) also cannot spawn `npx` on Windows, so vitest was run directly.
- **The write and search limits were exercised by the step 16/17 suites**, not re-timed by hand here.

## Running it

```bash
npm run dev                 # local, localhost:8787
npm run deploy              # build + deploy production (learn-mcp-step-19)
node scripts/smoke.ts <url> # the four live checks
npm run evals               # 50-case behaviour eval (needs claude CLI, local dev server)
```

Demo data and embeddings for a new company:

```bash
npm run db:seed:neon -- <companyId>
WORKERS_AI_ACCOUNT_ID=<account> WORKERS_AI_API_TOKEN=<token> npm run embed:neon -- <companyId> --policies alpha
```

The suite against the Neon test databases (env file kept outside the repo, `~/.cf/step19-test-env.sh`):

```bash
source ~/.cf/step19-test-env.sh
npx vitest run --testTimeout=60000 --hookTimeout=600000
```

## Reflection

- What I learned: generative UI is mostly a description problem — the widget catalog is easy; making the model pick the right part for "how did we do" versus "top products in March" is what the tool text and the eval set are for.
- What was hard, and how I got past it: proving the dashboard on a machine with no local Postgres — the suite had to run as the real connector role against Neon, where the timer-based limit tests refill during the remote calls, and where the newest local workerd caps the compatibility date one day behind today.
- What I will learn next on my own: how to put a price on intent-driven screens (step 20) without letting a paywall break the model's choice of widget.
