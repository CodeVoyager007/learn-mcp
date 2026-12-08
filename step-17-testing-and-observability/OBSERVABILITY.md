# Observability: where to look when something breaks

Everything is on in `wrangler.jsonc`: Workers Logs, invocation logs and traces,
with query-string redaction (OAuth sign-in URLs carry one-time codes). Three
places answer three different questions.

## 1. One log line per tool call

`traceTools` (src/telemetry.ts) wraps every tool, first, before the audit log,
the write limit and the scope check. Each call logs one JSON line:

```json
{"event":"tool_call","tool":"create_order","orgId":"…","userId":"…","requestId":"…","client":"https://claude.ai/oauth/…","durationMs":412,"outcome":"ok","argNames":["items"]}
```

- `outcome`: `ok`, a refusal (`rate_limited`, `forbidden`, `invalid_params`, …,
  the names in `outcomeOf`), or `threw`.
- `argNames` only: never argument values, output, emails or tokens.
- `requestId` is the same one the tenant envelope carries into queue messages,
  Workflow runs and event deliveries.

In the Cloudflare dashboard → Workers & Pages → `stockroom-mcp` → Logs, search
`"tool_call"` plus any key. Searching one `"requestId":"…"` shows the tool
call and everything it caused in the background, even though Cloudflare traces
them as separate invocations.

Other events use the same shape (`logEvent`, src/tenant.ts):
`report_refused`, `import_started`, `import_envelope_saved`,
`events_call`, `audit_refused`, `webhook_delivery_failed` and the rest.

## 2. Traces and custom spans

Open a request's trace in the dashboard (Workers → Traces). Spans:

| Span | Attributes | Covers |
| --- | --- | --- |
| `tool <name>` | `mcp.method.name`, `gen_ai.tool.name`, `stockroom.org_id`, `enduser.id`, `stockroom.request_id`, `stockroom.outcome` | every tool call, including refusals |
| `neon transaction` (src/db.ts) | `db.system.name`, `db.operation.name`, `stockroom.tier` | the Neon transaction behind the tool: connect, queries, commit |
| `queue send` (src/imports.ts) | `messaging.system`, `messaging.destination.name`, `messaging.batch.message_count` | import envelopes sent |

The `wait for approval` and other Workflow steps appear in the Workflow run's
own step list (Workers → Workflows), not as custom spans.

Attribute names follow OpenTelemetry's conventions (`db.*`, `messaging.*`,
`gen_ai.*`), so the traces read the same in any OpenTelemetry tool.

## 3. The audit log (a business record, not an operational one)

Step 16's `audit_log` table in Neon records who changed what, kept and shown to
a company's admins. It is different from the logs above: logs expire, the
audit log stays. Use it to answer "who removed this member", not "why was
this slow".

## Playbook

| Symptom | Look at |
| --- | --- |
| A tool is slow | the `tool_call` line's `durationMs`, then the `db query` span in the same trace |
| A tool answers an error | `outcome` in the log line, then the matching `*_refused`/`rate_limited` event |
| A client sees 401/403 | Logs for `auth` events and the `WWW-Authenticate` header; the scope tests (`test/scopes.test.ts`) show the expected answers |
| An import never finishes | `import_started` then `import_envelope_saved`/`import_envelope_retry` lines for the same `importId`; the DLQ consumer logs the final failure |
| A report is stuck | Workflow run in the dashboard (Workers → Workflows → `stockroom-mcp-sales-report`), its step status, and `report_refused` lines with the run ID |
| An event didn't arrive | `events_call` lines, then webhook delivery retries and `webhook_delivery_failed`; the subscription row's `last_error` |
| Someone hit a limit | `rate_limited` lines (write tools), or 429 from the rate-limiting bindings (`MCP_CALLS`, `SEARCH_CALLS`) |

## What is deliberately not logged

Tokens, cookies, passwords, full personal data, tool arguments and tool output.
`test/telemetry.test.ts` fails if a log line carries more than the shape above.
