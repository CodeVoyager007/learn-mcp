# Where to look when something breaks

## What is recorded

- **Workers Logs** (Cloudflare dashboard, Workers & Pages, `learn-mcp-step-21`, Logs). Every request's invocation log, plus our lines:
  - `event: "tool_call"`: tool, org_id, user_id, request_id, duration_ms, outcome (`ok`, `error`, `needs_approval`, `rate_limited`, `over_limit`, `failed`) and, when it went wrong, error_type (a short name such as `postgres_23505`, never the message).
  - `tenant transaction failed`, `inventory database error`, `audit write failed`, `plan check failed`, `checkout session failed`, `stripe event handled`, `stripe event failed`, `stripe webhook refused`: each with the company and request id, and a code. Never arguments, rows, tokens or connection strings.
- **Traces** (same Worker, Traces). One trace per request. Cloudflare adds a span for every fetch, D1 and Durable Object call; we add `mcp.tool` (per tool call) and `db.transaction` (per Neon transaction).
- **Metrics** (Worker, Metrics): requests, errors and CPU time.
- **Audit log** in Neon (`tool_audit`), readable by managers with `list_audit_log`: who called what and how it ended.

## Where to start

| Symptom | Look at |
|---|---|
| A user says a tool "didn't work" | Logs: filter `event = tool_call` and their `user_id`; `outcome` and `error_type` say which kind of failure. Then the lines and the trace with the same `request_id`. |
| Everything is slow | Traces: sort by duration, open one, and see whether `db.transaction` (Neon through Hyperdrive) or a Durable Object call takes the time. |
| `code: 57014` in a `tenant transaction failed` line | A statement hit the 5-second timeout in `src/inventory-db.ts`. The trace shows which tool. |
| `code: 42501` in the same kind of line | Permission denied: row-level security or a missing GRANT. Check the migration for that table. |
| `code: 23514` | A database check refused a value (for example stock below zero or a bad SKU). The tool should have caught it first; add a test. |
| 401 on every call | Token problem: wrong `BETTER_AUTH_URL`, or the D1 database was recreated so the signing keys changed. Reconnect the client. |
| 403 with `insufficient_scope` | The client's token lacks `stock:read` or `stock:write`. Reconnect so it asks for them. |
| 429 | The per-user cap (120 calls a minute) or the write limit (20 a minute). |
| "Monthly limit reached" | `over_limit` in the logs; `get_my_plan` shows the usage. The company can upgrade on `/billing`. |
| A paid plan didn't change after checkout | `stripe webhook refused` (bad signature or secret) or `stripe event for no known company` in the logs, and Stripe's webhook page (test mode) for the delivery. |

## Live tail

`npx wrangler tail learn-mcp-step-21 --env production --format pretty` prints log lines as they happen, which is handy while clicking through Claude or ChatGPT.
