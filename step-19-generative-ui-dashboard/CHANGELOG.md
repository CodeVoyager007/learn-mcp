# Changelog

Releases of the step 19 server (step 18's history kept below). Each release bumps `package.json`'s version and `src/release.ts` (they must match: a test checks), and `/healthz` reports it.

## 1.1.0 (2026-12-11)

- The intent-driven dashboard: `get_sales_kpis` (KPI cards) and `review_sales_period` (one-screen review), on a shared widget library.
- The monthly-sales-review skill maps what people ask to the screen that answers it.
- 20 dashboard intents in `evals/dashboard-intents.json`.

## 1.0.0 (2026-12-11)

- First release with separate dev, staging and production environments.
- `/healthz`, reporting the environment and the release.
- CI/CD: tests on every push, staging on main, production after the eval gate and an approval.
- Everything from steps 11 to 17: drafts and write limits, imports, reports as Workflows and tasks, events, approvals, audit log, structured logs and traces.
