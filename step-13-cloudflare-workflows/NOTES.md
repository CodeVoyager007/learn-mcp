Live server: https://learn-mcp-step-13.ayeshamughal2162b.workers.dev/mcp

# Step 13: Durable jobs with Cloudflare Workflows

## What this step adds

- `SalesReportWorkflow` (`src/sales-report-workflow.ts`), bound as `SALES_REPORT` (`learn-mcp-step-13-sales-report`) in the same Worker as `/mcp`.
- Its steps: mark the run started, read the year's orders in pages of 500 (one step per page), compute the totals, save the report, wait for approval (up to 7 days), publish.
- Three tools (`src/report-tools.ts`): `start_sales_report` (returns a run id at once), `get_report_status` (status, current step, problem, and a short summary when built) and `approve_report` (admins only).
- Migration `0014`: `sales_reports`, one row per run, forced row-level security.

## Decisions

- **All real work is inside named steps.** A step's result is saved, so a resumed run skips finished steps. Code between steps only adds things up, so running it again on replay is harmless.
- **Each step is safe to retry.** Reads change nothing. Every write is an UPDATE keyed by the run id, guarded by the status, so a second run of a step leaves the same row. Reading a page re-reads the same page (keyset on `order_id`), never the next one.
- **One step per page**, so a failed read retries 500 orders, not the whole year, and no step's saved result grows large (each page saves totals, not orders).
- **`step.waitForEvent`** for the approval: the run is paused and uses no CPU while it waits. `approve_report` sends the `report-approved` event. If nobody approves in 7 days the run ends as expired.
- **Authority at run time.** Before saving, the person who asked must still be a member. Right before publishing, the approver must still be an admin and the person who asked still a member, both read from D1 at that moment. Otherwise the run ends as refused with the reason.
- **Tenant isolation.** The run's params are the tenant envelope. Every step reaches Neon through the tenant router. The tools look up the run's row in the company's own database first, so another company's run id is "not found" and the Workflow instance is never touched.
- **Failures the model can act on.** If a step runs out of retries, the run records which step and why, and `get_report_status` says to start a new report. If the run errored before it could record that, the tool reads the error from the instance.
- **Small answers.** The status tool returns the totals and the top three products and customers, never the run's saved state.
- `src/background-tenant.ts` now holds the company routing and live role check that the import consumer (step 12) and the Workflow share.

## Tenant isolation

`test/sales-report.test.ts`: a user from another company can't read or approve a run, even with its exact id. The cross-tenant suite still passes.

## Authority at run time

The same file demotes the approver between approval and publish (not published, refused with the reason) and removes the person who asked (also refused).

## Tests

`npm test`: run against the step 13 Neon databases (remote). The best run passed 230 of 231; the final run passed 226 of 231. Every failure was `Connection terminated unexpectedly` from Neon (two order-resource reads, two sales answers, one demotion check), with no assertion failures; the run before had a single timing assertion against remote latency. The Workflow tests also force a step to fail twice (it retries and carries on), to fail every time (the status names the problem), and the approval wait to time out (expired).

## Screenshots

- `claude.png`: Claude checks the 2026 report: 182 orders, PKR 3,442,710, waiting for admin approval. `screenshots/claude-approved.png` shows it published after approval.
- `chatgpt.png`: ChatGPT shows the same report built and waiting for approval. `screenshots/chatgpt-report-started.png` shows it being started.
- There is no ChatGPT picture of the approval itself.
- In the ChatGPT pictures I blacked out my sidebar and any email addresses.

## Defence video

Not needed for this step. Defences are for the milestone steps (15, 18 and 21 here).

## Problems I hit

- **A regex leaked into my tool schema.** A Zod `.regex` with `\p{Cc}` in `src/playbook.ts` was published in the tool's JSON Schema, which some clients can reject. I replaced it with `.refine`, which runs only on my server. I learned that the schema a client sees has to stay simple.
- **Every request failed.** On 14 December my live server returned an internal error on each request. I think the Step 10 password reset caused it, because this step shares the same database role, but I have not confirmed that in the logs. I learned to list everything that uses a password before changing it.
- **Four Cloudflare accounts.** A free account has a small Hyperdrive limit, so my steps are spread over four accounts. From this step my Workers are on a new one. I learned to plan accounts and limits before deploying.
- **Fixed.** The configs were updated and this server answers again.

## Reflection

- What I learned: In a Workflow only step results are saved. Anything outside a step can run again, so database work goes inside steps.
- What was hard and how I got past it: Neon kept dropping connections in the remote test runs (226 of 231 on the last one). No assertion failed, but it is annoying to read.
- What I will learn next on my own: How to watch and retry stuck Workflow runs from the Cloudflare side.
