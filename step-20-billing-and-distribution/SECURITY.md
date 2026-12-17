# Step 16: Threat model and fixes

Stockroom's MCP server holds each company's orders, sales, playbook and members, and acts for a signed-in person. This file lists what it protects, who might attack it, where they can get in, and for each risk: the fix and the test that proves it. Test files are in `test/` and `tests/tenancy/`; `npm test` runs them all.

## What we protect

- Each company's sales data in Neon (orders, customers, products, reports, events, playbook, audit log).
- Membership and roles in D1 (who belongs to which company, who is an admin).
- The secrets: `BETTER_AUTH_SECRET`, the JWT signing keys Better Auth keeps encrypted in D1, `REQUEST_STATE_KEY`, the Neon connector password inside Hyperdrive, and webhook signing secrets.
- The person's intent: nothing destructive should happen unless they meant it.

## Who might attack

1. Someone on the internet with no account.
2. A signed-in user of another company, trying to reach ours.
3. A member of our company trying to do admin things, or a removed member trying to keep access.
4. Text written by an outsider that reaches the model: a person's own display name, an imported value, an event payload, a playbook entry. This is prompt injection: it can't call tools itself, but it can try to steer the model into calling them.
5. Another app or server holding a token that was issued for something else.
6. A web page in someone's browser trying to call `/mcp`.

## Entry points

- `POST /mcp`: every tool, resource, prompt, `tasks/*` and `events/*` call.
- The OAuth and sign-in pages under `/api/auth`, `/sign-in`, `/consent`, `/select-company`, `/accept-invite`.
- Background work: the order-imports queue, the events queue, the year-end report Workflow, the `UserState` and `CompanyEvents` Durable Objects.
- Outbound: webhook deliveries to URLs a user gives.
- Widgets (MCP Apps) rendered in the client from data the server returns.

## Risks, ranked, with fix and proof

| # | Risk | Fix | Test that proves it |
|---|------|-----|---------------------|
| R1 | A token issued for another server, by another issuer, expired, forged or with no company is replayed at `/mcp`. | `requireMcpAuth` checks the signature against our own JWKS, the issuer, the audience (this `/mcp` URL only) and expiry before any MCP code runs. A token with no `org_id`, or for a company the user doesn't belong to, is refused. We never pass a user's token on: webhooks are signed with their own secret, Workers AI and Neon use the server's own bindings. | `test/security.test.ts` "R1": other audience, other issuer and expired all get 401. `test/tenant.test.ts`: forged signature, no company, wrong company. |
| R2 | A connection does more than it was granted, or a member does admin work. | Two separate guards. Scopes (`stock:read`, `stock:write`) say what the connection may do: `src/tool-guard.ts` adds the SDK's `requireScopes` to every tool, so a read-only token gets HTTP 403 `insufficient_scope` on any tool that changes data. The role (admin or member) is read from D1 on every request and checked inside each admin tool. | "R2" in `test/security.test.ts` (read-only token can read, can't write; no scope can't do anything). `test/company-tools.test.ts`, `test/tenant.test.ts` (member gets 403, demotion applies on the next call). |
| R3 | A web page drives `/mcp` from a visitor's browser (cross-site request, DNS rebinding). | `refuseOrigin` in `src/index.ts`: a request with an `Origin` header other than this Worker, claude.ai or chatgpt.com is refused with 403 before the token is read. The SDK handler also checks the `Host` header. | "R3": an evil origin gets 403, claude.ai gets through to the normal 401. |
| R4 | A destructive or irreversible call runs without the person meaning it (the model guessed, or was steered), or an old approval is replayed or edited. | `src/approvals.ts`. `remove_member`, `clear_draft`, `bulk_import_orders` and `approve_report` return `input_required` with a form asking the person to type the email, `clear`, the row count or `publish`. The question's context goes to the client as `requestState`, sealed by the SDK's `createRequestStateCodec` with `REQUEST_STATE_KEY`. Our `bind` puts in: a fixed label, the company id, the user id, the tool name and the arguments in canonical form (keys sorted, the two fallback fields left out). The codec adds a 5 minute expiry and a constant-time MAC check. The payload holds a random nonce, spent once in the user's `UserState` object. Clients without forms get the two-call fallback: a summary and the same sealed value as `confirmation_token`, which must come back with the typed word. Forms never ask for passwords, tokens or payment details. | "R4" (form): asks first and does nothing; wrong word refused; declined does nothing; changed arguments refused; another admin of the same company refused; a user from another company refused; used twice refused; expired refused; missing or edited state refused. "R4" (fallback): token without the right word refused; `clear_draft` guarded too. |
| R5 | Oversized, malformed or unexpected input reaches the database or a background job. | Every tool uses a strict Zod schema (unknown fields refused). A test walks every tool's published schema and fails if any string lacks a length or format limit, any number lacks a range, or any list lacks a maximum. Customer ids are capped at the Postgres integer maximum. CSV imports keep their own row and size limits. | "R5": the schema walk finds no gaps; an unknown field, a 200,000-character CSV and a customer id of 2^40 are all refused. |
| R6 | Text an outsider wrote (a display name, an imported value, an event payload) tells the model to do something, and it happens. | The server never acts on text from data: every change needs its own tool call with its own checks, and destructive ones need the person's typed approval (R4). Results that carry outsider text add a note to treat it as data (`OUTSIDE_TEXT_NOTE`), and keep the values in `structuredContent` or JSON, never mixed into instructions. Widgets render with React, which escapes text; none of them sets HTML from data. | "R6": a member whose display name holds an instruction is listed as plain data with the note, nothing changes, and a model that obeys it is stopped at the approval. |
| R7 | Secrets or personal data leak into logs, errors, tool results or the audit log. | Secrets live only in Wrangler secrets and `.dev.vars` (git-ignored; `.dev.vars.example` has placeholders). Log lines carry codes and ids, never query parameters, rows, tokens or connection strings. The audit log (migration `0017_tool_audit.sql`) stores company, user id, tool, outcome, duration and request id, never arguments or results, and the connector role can't update or delete it. How to rotate each secret is in DEPLOY.md, section 7. | "R7": during approvals, a bad token, a bad confirmation and an error, no log line contains the token, `REQUEST_STATE_KEY`, `BETTER_AUTH_SECRET`, a confirmation token or the owner connection string; the audit log holds no emails and only admins can read it. |
| R8 | One user floods the server and runs up costs, or races writes. | Cloudflare's rate limiting binding caps every user at 120 `/mcp` calls a minute (reads included), keyed by the verified company and user, with 429 and `Retry-After`. Writes keep step 11's exact limit of 20 a minute in the user's Durable Object. | "R8": after 120 calls the user gets 429 and another user is unaffected. `test/user-state.test.ts`: exactly 20 of 23 parallel writes get through. |
| R9 | Cross-tenant reach: guessed ids, an injected company name, shared caches, another company's import, report, task or event. | No tool takes a company id; it comes from the verified token. Every Neon query runs through `forTenant` with row-level security forced and our own `org_id = $1` check. KV keys, Durable Object names and queue messages are built from the verified ids, and background jobs re-read the company from the message's envelope. | `tests/tenancy/cross-tenant.test.ts` (guessed order ids, other company's members, imports, reports, KV keys, enterprise tier), `test/events.test.ts` (another company's events and subscriptions), `test/report-tasks.test.ts` (another company's task id). |
| R10 | Stale authority in background work: a job keeps running for someone who was removed or demoted. | Each consequential step re-checks the person's current membership and role in D1 right before it acts: each import batch, the report's save and publish steps, a task's answer, each webhook delivery. The events publisher is a job with no person behind it: it runs as its own service identity per company and can only read the outbox, mark rows sent and deliver to subscriptions whose owners are still members. | `test/order-imports.test.ts` (removal and demotion mid-import stop the rest), `test/sales-report.test.ts` (approver demoted before publish, starter removed), `test/report-tasks.test.ts` (removed user's waiting task is cancelled). |
| R11 | Webhook URLs used to reach internal services (SSRF) or to spray unsigned data. | Only https on the default port, no user info, no private, loopback or link-local addresses, no redirects followed, a 5-second timeout, a signed verification challenge before the first delivery, and Standard Webhooks signatures on every delivery. | `test/events.test.ts` "webhook delivery" checks. |

## Step 20: billing risks

| Risk | Fix | Proof |
|---|---|---|
| A forged or replayed Stripe webhook upgrades a company for free | Signature over the raw body with the endpoint secret, five-minute window, live-mode events refused | `test/billing.test.ts`, "Stripe webhook signature" |
| A webhook names another company in its metadata | The company comes only from our own `checkout_sessions` record, through one narrow lookup policy | "changes only the company the session was recorded for" |
| A repeated or late event changes the plan twice or undoes a newer change | Event ids stored once; events older than the last applied change are recorded and skipped | "applies the same event once", "doesn't let an older event undo a newer one" |
| A member, not an admin, starts an upgrade | Role read from D1 on this request; owners and admins only | "refuses an upgrade by a member" |
| Parallel calls go past the monthly limit | One Durable Object per company counts one call at a time | "counts twenty simultaneous calls one at a time" |
| Work queued on a paid plan finishes after the plan ends | Run-time plan check in the import consumer and the report Workflow | "stops a queued import ... after the subscription is cancelled" |
| Card details pass through the chat or a widget | Checkout only on Stripe's page (URL-mode elicitation or a link); no form asks for payment details | "opens Stripe Checkout with a URL-mode elicitation" |

## What is still open

- The two-call fallback trusts the model to show the summary and ask the person. A model that types the word itself defeats it; the form (R4) does not have this weakness, which is why it is the default where the client supports it.
- Scope labels are shown on our consent page, but Claude and ChatGPT decide which scopes to ask for. If a client asks for none, it gets all of them (the provider's default), so the scope check protects read-only connections, not a client that asks for everything.
- `answer_report_size`, `start_sales_report` and `generate_sales_report` change data but are not destructive, so they keep the write limit and the scope check without an approval form.
