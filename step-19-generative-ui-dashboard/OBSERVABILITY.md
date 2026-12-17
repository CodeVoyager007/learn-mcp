# Step 17: Where to look when something breaks

## What is recorded

- **Workers Logs** (Cloudflare dashboard, Workers & Pages, `learn-mcp-step-17`, Logs). Every request's invocation log, plus our lines:
  - `event: "tool_call"`: tool, org_id, user_id, request_id, duration_ms, outcome (`ok`, `error`, `needs_approval`, `rate_limited`, `failed`) and, when it went wrong, error_type (`tool_error` when the tool returned an error message, or, when it threw, `postgres_<code>` or the error's class name). Never arguments, results, emails or tokens.
  - `tenant transaction failed`, `sales database error`, `audit write failed`, `report workflow create failed`, `import queue send failed`, `event publish nudge failed`: each with the company, request id and an error code.
- **Traces** (same Worker, Traces). One trace per request. Cloudflare adds a span for every fetch, D1, KV, Durable Object, queue and Workflow call; we add `mcp.tool` (per tool call), `db.transaction` (per Neon transaction, with tier and write), `queue.send` and `workflow.create` / `workflow.send_event`.
- **Metrics** (Worker, Metrics): requests, errors, CPU time, and the queue's backlog and dead-letter counts under Queues.
- **Audit log** in Neon (`tool_audit`), readable by admins with `list_audit_log`: who called what and how it ended.

## Where to start

| Symptom | Look at |
|---|---|
| A user says a tool "didn't work" | Logs: filter `event = tool_call` and their `user_id`; the `outcome` and `error_type` say which kind of failure. Then the lines and the trace with the same `request_id` (a database failure logs its Postgres code there). |
| Everything is slow | Traces: sort by duration, open one, see whether `db.transaction` (Neon or Hyperdrive) or a fetch takes the time. |
| `code: 57014` in a `tenant transaction failed` line | A statement hit the 5-second timeout in `src/sales-db.ts`. The trace shows which tool. |
| `code: 42501` in the same kind of line | Permission denied: row-level security or a missing GRANT. Check the migration for that table. |
| 401 on every call | Token problem: wrong `BETTER_AUTH_URL`, or the D1 database was recreated so the signing keys changed. Reconnect the client. |
| 403 with `insufficient_scope` | The client's token lacks `stock:read`/`stock:write`. Reconnect so it asks for them. |
| 429 | The per-user cap (120 calls a minute) or step 11's write limit (20 a minute). |
| Imports stuck at "running" | Queues: `learn-mcp-step-17-order-imports` backlog and the `-dlq`; `get_import_status` shows the stop reason. |
| Webhooks not arriving | Queues: `learn-mcp-step-17-events` and its `-dlq`; then the receiver's own logs. Polling and `list_recent_events` still show the events. |
| A report never finishes | Workflows: `learn-mcp-step-17-sales-report`, open the instance and see which step failed or is waiting. |

## Live tail

`npx wrangler tail learn-mcp-step-17 --format pretty` prints log lines as they happen, which is handy while clicking through Claude or ChatGPT.
