Live MCP URL: https://learn-mcp-step-13.ayeshamughal2162b.workers.dev/mcp

# Step 13 notes: the year-end sales report as a Cloudflare Workflow

Each step deploys as its own Worker `learn-mcp-step-NN` with its own D1, Neon databases, KV, queues and Workflow (AGENTS.md), so earlier steps stay live for grading. The free plan's per-account limits (10 D1, 10 Hyperdrive) forced a split across Cloudflare accounts: steps 04-12 are on the first account (`ayeshamughal2162`), steps 13-17 on the second (`ayeshamughal2162b`), steps 18-21 on the third (`ayeshamughal2162c`). All three subdomains belong to the same author.

## What was built

A durable, multi-stage report for the step 12 Worker, plus three tools.

- `start_sales_report` starts a Workflow run (`SalesReportWorkflow`, binding `SALES_REPORT`) for a year and a company. The run is saved in Neon (`reports`), and the tool answers at once with its run ID and status.
- The Workflow works in saved steps: "totals by month", "top products" (top 20), "top customers" (top 20), "save draft", then "wait for approval" with `step.waitForEvent("report-approval", { timeout: "7 days" })`. A crashed or redeployed Worker resumes from the last finished step instead of starting over.
- `approve_report` (admin only) sends the `report-approval` event with the admin's ID. The Workflow's "publish" step re-checks that the approver is still an admin and that the person who started it is still a member before it writes the final report.
- If nobody approves, the "expire report" step marks the report expired after seven days.
- `get_report_status` returns the run's status (working, awaiting approval, completed, expired, cancelled, failed) and, when finished, the full report with its totals.

## Decisions I made (and why)

| Decision | Choice | Why |
| --- | --- | --- |
| Long wait | `step.sleep`/`waitForEvent` inside a Workflow, not a queue message or a cron | A Workflow run can wait days and keeps its intermediate results; a Worker request cannot stay open, and a queue message would have to carry the whole draft. |
| Approval | An event with the approver's user ID, re-checked at publish time | The event can arrive hours later. Step 4's rule is that authority is checked when the work happens, not when the request was made. |
| Cancellation | A `cancelled` state that every later step checks before writing | A cancelled report must not publish even if an approval event raced with it. |
| Tenant routing | Every step goes through the step 7 tenant router (shared or dedicated Indus database) under row-level security | The Workflow runs outside the request, so it must re-establish the company from the database, never from an argument. |
| Top lists | Top 20, computed in SQL, saved in the draft | The report is small enough to keep whole in one row and cheap to recompute per step. |

## Tenant isolation and authority

- A run ID belongs to one company and one database. `get_report_status`, `approve_report` and the Workflow's own checks resolve the report inside the caller's company only; another company's run ID is "not found", in the same words as a run that never existed.
- A run whose saved parameters point at another company's report is refused at its first step and changes nothing there (tested).
- A person removed from the company while a report waits: the run refuses with `ReportRefused` and is marked failed, not published (tested).
- Indus Retail's report is built and saved in its own dedicated database under the same tests.

## Tests

Full suite, 5 December 2026, against a Neon test database (`stockroom_shared13_test`/`_indus_test`): **259 of 260 passed**. The one failure is `test/write-limit.test.ts` > "refuses the 11th quick change": the test assumes ten tool calls finish inside the 6-second token-refill window, but each call over Neon takes about 1.1 s, so the bucket refills before the eleventh call. It passes locally (the upstream step's local Postgres is much faster); it is a network-timing artifact of testing remotely, not a code defect — the bucket unit tests themselves pass.

The first pass also hit the 10 s default hook timeout on four files (`orders`, `data-matrix`, `cross-tenant`, `widgets`) and one dropped Neon connection; rerunning those six files with `--hookTimeout=120000` passed 83 of 84 (the timing test above). New in this step: `test/sales-report.test.ts` and `test/report-tools.test.ts`.

## Screenshots

Captured on 2026-12-06 against the live URL above, signed in as the demo account of this step's D1 (the company's admin) and connected from both clients. Each capture is a full window; nothing private is visible.

- `claude-start.png`: Claude starts the report for 2026-11 (December 2025 to November 2026) and the draft is already waiting for approval.
- `claude-awaiting.png`: `get_report_status` for run `rpt-ebe00cd4-d1e8-4066-8366-701c68527cd1` shows `awaiting_approval` with 170 orders, 8,724,670 PKR revenue, 51,321.59 average order, and the top products and customers. Claude asks for a clear yes before approving.
- `claude.png`: after approval the same run is "approved and now published", with the same figures.
- `chatgpt-start.png`: ChatGPT starts a second run for the same period (the first was published, so a new one could start), run `rpt-8fdb8e78-db2a-420c-82b0-5bb98f1a7558`, status "Collecting data".
- `chatgpt-awaiting.png`: `get_report_status` shows the draft reached `awaiting_approval`, with the full metrics table and "Publication: Not yet published".
- `chatgpt.png`: after approval, "Published successfully", with the year-end report and monthly revenue.

Both runs were checked against the company's Neon database (`stockroom_step13_dev`, shared tier): rows 1 and 2 in `reports` are `published`, approved by the same admin user at 06:49 and 06:52 UTC, and their saved totals are the 170 orders and 8,724,670 PKR shown in the clients.

## Running it

```bash
npx wrangler d1 migrations apply learn-mcp-step-13-auth --remote
npm run db:migrate          # Neon (owner address in .env, gitignored)
npm run dev
npm test
npm run deploy              # build + wrangler deploy (learn-mcp-step-13)
```

Deploying the Worker creates the `learn-mcp-step-13-sales-report` Workflow. The order-import and events queues (`learn-mcp-step-13-order-imports`, `-dlq`, `learn-mcp-step-13-events`, `-dlq`) were created once with `npx wrangler queues create` before the first deploy; the finished state of this step is deployed at the URL above.

## Reflection

- What I learned: durable steps are what make a long-running job safe. Saving each stage means a crash or redeploy resumes the report instead of losing it, and `waitForEvent` lets a job wait days without holding a request open.
- What was hard, and how I got past it: the approval arrives long after the request, so the approver's authority cannot be trusted from the start call. Re-checking the approver and the starter inside the publish step, and refusing on either change, closed that gap — the same lesson as the queue consumer in step 12, one level up.
- What I will learn next on my own: how step 14 exposes the Workflow as an MCP Task (`tasks/get`, `input_required`) so a client can follow the report and answer the approval from inside the conversation.
