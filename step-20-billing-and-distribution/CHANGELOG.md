# Changelog

Releases of the step 20 server (earlier steps' history kept below). Each release bumps `package.json`'s version and `src/release.ts` (they must match: a test checks), and `/healthz` reports it.

## 1.2.0 (2026-12-12)

- Plans in Neon (Free 300, Pro 5,000, Team 25,000 units a month), each company's plan, Checkout sessions and handled Stripe events (migration 0018).
- A plan and usage check on every tool call, counted per company in the CompanyUsage Durable Object (org:<orgId>). Calls that only ask the user get their units back.
- `get_my_plan` with the plan-usage widget; `upgrade_plan` opens Stripe Checkout through a URL-mode elicitation, or gives a link.
- Cost confirmation before a report that uses at least 10% of the monthly units.
- `POST /stripe/webhook`: signature checked, test mode only, the company found from our own session record, each event once, never an older event over a newer one.
- Queued imports and reports stop at their run-time check when the plan they started on has ended.
- `/billing` and `/billing/done` pages; `UPGRADE_LINKS` setting for a ChatGPT listing.

## 1.1.0 (2026-12-11)

- The intent-driven dashboard: `get_sales_kpis` (KPI cards) and `review_sales_period` (one-screen review), on a shared widget library.
- The monthly-sales-review skill maps what people ask to the screen that answers it.
- 20 dashboard intents in `evals/dashboard-intents.json`.

## 1.0.0 (2026-12-11)

- First release with separate dev, staging and production environments.
- `/healthz`, reporting the environment and the release.
- CI/CD: tests on every push, staging on main, production after the eval gate and an approval.
- Everything from steps 11 to 17: drafts and write limits, imports, reports as Workflows and tasks, events, approvals, audit log, structured logs and traces.
