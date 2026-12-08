# Security: threat model, fixes and the tests that prove them

## What is protected

| Asset | Where it lives | Why it matters |
| --- | --- | --- |
| Sales data (orders, customers, products, policies) | Neon Postgres per company | One company seeing another's is an automatic fail |
| Company membership and roles | D1 | Decides who may write and who administers |
| Sign-in sessions, OAuth clients, tokens, signing keys | D1 + Better Auth | A forged or replayed token is full access |
| Webhook signing secrets clients give us | D1, sealed with `WEBHOOK_SEAL_KEY` | Leaking one lets anyone forge deliveries |
| Confirmation state | Signed value, not stored | Replay or tampering skips consent |
| Worker secrets (`BETTER_AUTH_SECRET`, `CONFIRM_KEY`, `WEBHOOK_SEAL_KEY`) | Wrangler secrets | They seal everything above |

## Who might attack, and how they get in

- **Another tenant's admin or user**: guessed run/import/document IDs, a company
  name injected into text, a shared cache key, a token minted for another server.
- **A member of the same company**: wants admin tools, or to reuse a
  confirmation minted for a colleague.
- **Anyone on the internet**: the OAuth endpoints, the consent page, `/mcp`
  itself, and the sign-in form (credential stuffing).
- **A model following text it read**: an injected instruction in a delivery
  note, imported customer name or display name.
- **A rogue or compromised client**: over-broad scopes, a redirect to a host we
  never approved, sending the user's token somewhere else.
- **A script**: floods `/mcp` or the AI search to burn the free plan.

## Top risks, ranked, with the fix and its proving test

| # | Risk | Fix | Test that proves it |
| --- | --- | --- | --- |
| R1 | A destructive action runs without the person's consent, or a consent is replayed by someone else | `src/confirm.ts`: form elicitation with a sealed `requestState` (HMAC via `createRequestStateCodec`, `CONFIRM_KEY`), bound to company + user + tool + argument hash, 5-minute expiry; two-call fallback for clients without forms | `test/confirm.test.ts`: wrong answer, changed/tampered state, expired state, another company's admin, a colleague in the same company, arguments changed on retry — all refused; yes/no and typed confirmations work |
| R2 | A token minted for another server is accepted | Signature checked against our `/jwks`, `iss` = our `BETTER_AUTH_URL`, `aud` = our `/mcp` URL, expiry enforced (`src/index.ts`, `src/auth/options.ts`) | `test/auth.test.ts`, `test/scopes.test.ts` (401 + `WWW-Authenticate` naming the scope) |
| R3 | One company reaches another's data | Tenant router + `set_config('app.tenant_id')` + forced row-level security in `src/db.ts`; no tool takes an org ID; cache keys start `org:<orgId>:` | `test/tenancy/cross-tenant.test.ts`, `test/data-matrix.test.ts`, `test/events-isolation.test.ts` |
| R4 | A queued job, workflow step or event delivery acts on stale authority | Every background path re-reads membership and role from D1 right before writing; removed/demoted users stop the job | `test/import-consumer.test.ts` (admin demoted mid-import), `test/sales-report.test.ts` (starter removed), `test/tasks.test.ts` (starter removed while `input_required`) |
| R5 | Injected text in data causes a write | Outsider-written text is fenced as untrusted in results (`src/untrusted.ts`), checked by tool schema and by a database constraint; every write tool asks for confirmation or role | `test/injection.test.ts`: a note telling the admin's model to remove Ali produces the confirmation question, and Ali stays; the database refuses control characters too |
| R6 | A secret leaks through logs, errors or tool results | Never log tokens, arguments or output; `tool_call` lines carry argument names only; webhook secrets stored sealed; Stripe keys are bindings | `test/audit.test.ts` > "secrets stay secret" (a full order + webhook + confirmation flow prints none); `test/telemetry.test.ts` |
| R7 | Flood of calls, or AI spend | Per-person token bucket for writes (step 11), `MCP_CALLS` 300/min and `SEARCH_CALLS` 30/min rate-limit bindings | `test/audit.test.ts` > "rate limits"; `test/write-limit.test.ts` |
| R8 | Over-broad OAuth client or an open redirect | Client metadata only from `/oauth/` documents on claude.ai and chatgpt.com; 304 passed through, real redirects refused | `test/hardening.test.ts` |
| R9 | Malformed or oversized input | Zod schemas with lengths, ranges, enums; server-side checks; SQL parameters everywhere | `test/hardening.test.ts`, `test/confirm.test.ts` (oversized fields), `test/injection.test.ts` (control characters) |
| R10 | The user's token is passed on to a third service | Webhook delivery uses the subscription's own sealed secret; no `Authorization` header leaves the Worker | `test/scopes.test.ts` > "no token passthrough" |

## Two guards for every permission

- **Scope** (what the client may do): `stockroom:read`, `stockroom:write`,
  `stockroom:admin`, mapped per tool in `src/scopes.ts`, announced in the
  protected-resource metadata and enforced with `requireScopes`.
- **Role** (what this person may do): read fresh from D1 on every request.

Both must say yes. A member whose client holds `stockroom:admin` is still
refused by the role check; an admin whose client only holds `stockroom:read`
cannot write. `test/scopes.test.ts` covers both directions.

## Audit log

`audit_log` in Neon records questions asked, confirmations, refusals and
changes with the acting user, tool, outcome, argument **names** and time —
never values. It is append-only for the Worker's role (UPDATE and DELETE are
refused by the database), company-scoped, and readable by admins through
`list_audit_log`. `test/audit.test.ts` proves the append-only rule, the
company scoping and the "who removed Ali?" question.

## Secrets and rotation

| Secret | Used by | Rotating it |
| --- | --- | --- |
| `BETTER_AUTH_SECRET` | Better Auth: sessions, OAuth tokens, signing keys | Rotate with care: every client signs in again. Re-issue, then remove the old value. |
| `CONFIRM_KEY` | Sealing confirmations (`src/confirm.ts`) | Safe to rotate anytime: only confirmations from the last 5 minutes are cancelled. |
| `WEBHOOK_SEAL_KEY` | Sealing the webhook secrets clients give us (`src/webhooks.ts`) | Rotating it makes stored webhook secrets unreadable; clients must re-subscribe. |

No secret is in source, `wrangler.jsonc`, logs or tool results;
`.dev.vars` and `.env` are gitignored (`SUBMITTING.md` only permits
`.dev.vars.example`).

## Residual risks (stated, not hidden)

- **The fallback is weaker than a form**: without elicitation support, the
  *model* relays the user's typed answer. The server still refuses a wrong,
  changed, expired or foreign confirmation, but it cannot prove who typed it.
- **Two extensions have thin client support**: few hosts implement Tasks or
  Events yet (see `NOTES.md`). The server degrades to step 13's `run_id` and
  `get_report_status`, so nothing is lost — the extension is opt-in.
- **The rate limits are per Cloudflare location**, so a distributed flood sees
  a higher effective ceiling than one IP.
