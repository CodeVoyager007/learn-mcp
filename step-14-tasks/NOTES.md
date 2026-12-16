Live server: https://learn-mcp-step-14.ayeshamughal2162b.workers.dev/mcp

# Step 14: Long-running work with Tasks

## What this step adds

- `generate_sales_report` (`src/report-tools.ts`): the step 13 report as an MCP task, for one year or up to five whole years. For a client that declares `io.modelcontextprotocol/tasks`, it returns a task handle at once (`resultType: "task"`). Other clients get a plain result with a `run_id` for `get_report_status`.
- `tasks/get`, `tasks/update` and `tasks/cancel` (`src/report-tasks.ts`), and the extension in `server/discover`.
- A report longer than a year waits in `input_required` with a form that states its size (days and orders). The Workflow waits for the answer with `step.waitForEvent`; `tasks/update` sends it.
- A `task-status` widget: progress while the run works (it asks `get_report_status` every 3 seconds), then the report. Used by `generate_sales_report` and `get_report_status`.
- Migration `0015`: the report's period (`period_start`, `period_end`), the confirmation question, and the `awaiting_confirmation` and `cancelled` states.
- `start_sales_report` and `get_report_status` from step 13 stay as the fallback, plus `answer_report_size`, so a client without Tasks can still confirm a long report.

## Decisions

- **Task id = Workflow instance id = run id.** No task state lives in the Worker, so any copy answers `tasks/get` from the run's row and the instance.
- **States.** queued/running: `working`. awaiting_confirmation: `input_required`. Built (awaiting approval or published): `completed`, with the CallToolResult `generate_sales_report` would have returned. failed/refused/expired: `failed` with a reason. cancelled: `cancelled`. Publishing still needs `approve_report`; the task ends when the report is built.
- **Why the task handle is sent before the MCP handler.** The SDK checks every `tools/call` result against the CallToolResult shape, which a task handle isn't. So for a Tasks-aware client, `src/index.ts` answers `generate_sales_report` itself (same token check, same rate limit, same input schema), and every other request goes on to the handler. `tasks/*` use the SDK's custom request handlers.
- **tasks/update.** The SDK lifts `inputResponses` out of the params (the same field its multi-round-trip retries use), so the handler reads them from `ctx.mcpReq.inputResponses`.
- **Who may answer and cancel.** Only the user who started the task answers it. That user or an admin may cancel. Cancelling terminates the Workflow run, not only the row.
- **Authority at run time.** When the answer reaches the Workflow, it checks the answer came from the user who started it and that this user is still a member right now. If not, the run is cancelled with the reason.
- **Progress** comes from the Workflow's real steps (`current_step`), not a timer.

## Client support

The MCP client support matrix (https://modelcontextprotocol.io/extensions/client-matrix, read 2026-12-11) shows no Tasks support yet for Claude (web), Claude Desktop, Claude Code or ChatGPT. So in both clients `generate_sales_report` returns the plain result, and `get_report_status` (with the widget) follows the run. The task path is proved by the tests, which act as a Tasks-aware client.

## Tenant isolation

`test/report-tasks.test.ts`: another company's task id gets the same error as an id that doesn't exist from `tasks/get`, `tasks/cancel` and `tasks/update`, and the task is untouched. The cross-tenant suite still passes.

## Authority at run time

The same file removes the user while the task waits in `input_required`: the removed user is refused by the server, and an answer that still arrives cancels the task with "no longer a member" instead of building it.

## Tests

`npm test`: run against the step 14 Neon databases (remote), twice. The first run passed 241 of 242; the one failure was a 30 second timeout in `test/sales-report.test.ts` inside `startRun`, with no assertion failure. The rerun passed 224 of 242; all 18 failures were `Connection terminated unexpectedly` or 30 second DB timeouts, spread across the orders, report, tenant, user-state and skills suites under parallel load, with no assertion failures. Step 13's remote runs showed the same Neon flakiness.

## Screenshots

- `claude.png`: Claude runs `generate_sales_report` for 2026 and the widget shows the built report, waiting for approval.
- `chatgpt.png`: ChatGPT shows the two-year report (2025 to 2026) built.
- `screenshots/`: the size confirmation for the two-year report, and the 2026 report waiting for approval in ChatGPT.
- Neither client supports Tasks yet (see Client support), so these show the fallback path.
- In the ChatGPT pictures I blacked out my sidebar and any email addresses.

## Defence video

Not needed for this step. Defences are for the milestone steps (15, 18 and 21 here).

## Problems I hit

- **A regex leaked into my tool schema.** A Zod `.regex` with `\p{Cc}` in `src/playbook.ts` was published in the tool's JSON Schema, which some clients can reject. I replaced it with `.refine`, which runs only on my server. I learned that the schema a client sees has to stay simple.

## Reflection

- What I learned: Tasks is a nice standard, but Claude and ChatGPT do not support it yet, so the plain fallback tools are what really get used.
- What was hard and how I got past it: `tasks/update` failed at first because the SDK moves `inputResponses` out of the params. The test error showed where they went.
- What I will learn next on my own: Try the task path for real as soon as one client supports it.
