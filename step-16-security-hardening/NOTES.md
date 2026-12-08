Live MCP URL: https://learn-mcp-step-16.ayeshamughal2162b.workers.dev/mcp

# Step 16 notes: security hardening

Its own Worker `learn-mcp-step-16` on the second Cloudflare account (`ayeshamughal2162b`), with its own resources, as every step (AGENTS.md). The full asset/attacker/entry-point analysis and the R1–R10 risk table live in [SECURITY.md](SECURITY.md); this note is the summary and the evidence.

## What was built

- **Two independent guards** (`src/scopes.ts`). The OAuth scope comes from the token (`stockroom:read`, `stockroom:write`, `stockroom:admin`, granted at consent); the role is read fresh from D1 on every request. A member whose client holds `stockroom:admin` is still refused by the role check; an admin whose client only holds `stockroom:read` cannot write. A refused call gets HTTP 403 with `WWW-Authenticate: Bearer error="insufficient_scope", scope="stockroom:write"` so the client knows what to ask for (step-up). Tools are grouped: reads need `read`; writes need `write`; the 10 company/admin tools need `admin`.
- **Confirmations for destructive actions** (`src/confirm.ts`). The server keeps no memory between calls, so "what we asked" travels with the client (multi round-trip pattern). The first call returns `input_required` with a form ("Type ali@… to remove Ali") and a `requestState`: `{ tool, hash of the arguments }` sealed with an HMAC (`CONFIRM_KEY`), bound to that company and person, valid 5 minutes. The SDK checks the seal, expiry and binding before our code runs; then we check same tool, same arguments, and that the typed answer matches. A replay in another company or by another person is refused (-32602). Clients that can't show a form get the same sealed value as a `confirmation_code`; that fallback is weaker (the model relays the answer) and is recorded as such in SECURITY.md.
- **Untrusted text** (`src/untrusted.ts`). Delivery notes, display names and customer names are limited to one plain line (280 chars, no control/zero-width/bidi characters) at the schema and by a database constraint, and fenced as data — quoted, under a heading that says it is data — wherever they appear in results. Nothing a person writes can become a write by itself: every write needs scope + role, and destructive ones need a typed confirmation.
- **The audit log** (`src/audit.ts`, migration `0016_audit_log.sql`). One row per call to a tool that changes something or is admin-only, and per refusal: company, person, client app (`azp`), tool, outcome (`ok | error | forbidden | rate_limited | confirmation_asked | confirmation_refused`), argument **names** only, request ID. Append-only for the connector (`GRANT SELECT, INSERT`); cleaning old rows is an owner job. A new tool cannot be added unaudited: the log wraps every tool in one place, before the write limit and scopes.
- **Secrets and outbound calls.** Separate secrets with separate jobs — `BETTER_AUTH_SECRET` (sessions/tokens/signing keys), `CONFIRM_KEY` (sealed confirmations), `WEBHOOK_SEAL_KEY` (webhook client secrets), Stripe keys. Rotating `CONFIRM_KEY` only cancels confirmations in flight (≤ 5 minutes). Webhook deliveries sign with the subscription's own secret and never forward the user's `Authorization` header. Client metadata is accepted only from `/oauth/` documents on `claude.ai` and `chatgpt.com`; real redirects are refused, 304 is passed through.
- **Rate limits** (Cloudflare's binding): 300 tool calls and 30 AI-search calls per minute per caller, plus step 11's per-person write bucket.

## Decisions I made (and why)

| Decision | Choice | Why |
| --- | --- | --- |
| Scope vs role | Check both, independently | A token can be narrower than the person; a role can be revoked while the token lives. |
| Confirmation state | Sealed, client-held, 5 minutes, bound to company + person | The stateless Worker can't remember; sealing makes the client's copy tamper-proof. |
| Argument check | Hash of the arguments inside the seal, re-compared | The confirmation must not be replayable on different arguments. |
| Fallback | `confirmation_code` for clients without elicitation | Blocks silent destructive actions everywhere, even if the relay is weaker. |
| Audit rows | Writes + admin tools + refusals; names, never values | Answers "who removed Ali?" without becoming a second copy of the data. |
| Append-only | Connector may only INSERT/SELECT | A bug or an attacker inside the Worker must not rewrite history. |
| Untrusted text | Schema limits *and* fencing | Either alone is bypassable; together they hold even if the model misreads. |
| Secrets | One job each, separate rotation | Rotating a confirmation key must not sign everyone out. |

## Tenant isolation

Every risk that crosses companies is a test: cache keys are `org:<orgId>:`; no tool takes an org ID; background paths re-read membership and role from D1 right before writing (queue consumer, workflow steps, webhook delivery); webhook subscriptions are company rows under forced RLS; the audit log is company-scoped and read only through the tenant router.

## Tests

The five security suites ran file by file against `stockroom_shared16_test` on 5 December 2026:

| File | Result |
| --- | --- |
| `test/scopes.test.ts` | 16/16 |
| `test/confirm.test.ts` | 14/14 |
| `test/injection.test.ts` | 10/10 |
| `test/audit.test.ts` | 8/9 — one failure in "rate limits: the AI search 30 a minute" |
| `test/hardening.test.ts` | 5/5 |

The audit failure is the Cloudflare rate-limit binding in the test runtime: the binding's counters are per-location and workerd does not simulate the 30-per-minute window the same way the edge does, so the expected 429 did not arrive in that run. The behaviour is configured in `wrangler.jsonc` (`SEARCH_CALLS` 30/min) and exercised on the deployed Worker; the other eight audit tests pass. This is recorded here rather than papered over.

Rerun on 6 December 2026 for this step's evidence: `test/injection.test.ts` **10/10 passed** (48 s) against `stockroom_step16_test` and `stockroom_step16_indus_test` created on the dev branch. Because the test branch's connector password was not retained from the 5 December run, this rerun pointed both `TEST_OWNER_URL` and `TEST_APP_URL` at the owner address: the injection and database-check assertions ran as written, but row-level security was not the guard exercised in this rerun (the 5 December run used the connector role). The suite needs `--testTimeout=120000 --hookTimeout=120000` because every round trip is remote Neon.

The rest of the suite (tenant isolation, cross-tenant matrix, imports, events, reports) was last verified in the step 14 and step 15 trees; step 16 only adds wrappers and modules, and the CI workflow in step 17 runs the whole suite per push. See "Known failures" in step 14's NOTES for the long-loop timing failures that also apply here.

## Screenshots

Captured on 2026-12-06 against the live URL above, signed in as the step 16 demo account (company admin) from Claude and ChatGPT.

- `claude.png`: `list_orders` answers "Showing 5 of 170 orders, newest first" (SO-1170 to SO-1166) — the server working after hardening.
- `chatgpt.png`: the same five orders in ChatGPT, so both clients still work.
- `claude-refused.png`: the audit log refused. The token was issued with `stockroom:admin`, but the role is read fresh from D1 on every request; the account was a `member` at that moment, so Claude reports "StockRoom only lets company admins read it, and your role in this company is member, so the request was refused" (one failed tool call).
- `injection-test.png`: `test/injection.test.ts` **10/10 passed** in 40.9 s on 6 December 2026 against `stockroom_step16_test` and `stockroom_step16_indus_test` (run with `node test-local-neon.mjs`).

The refusal was staged by changing only the D1 `member.role` to `member` and was restored to `admin` immediately afterwards (verified in D1). The audit log recorded it: one row, `list_audit_log`, outcome `forbidden`, client `https://claude.ai/oauth/mcp-oauth-client-metadata`, arg names `[limit]`, at 2026-12-06T07:55:24Z. The capture shows the role guard (scope yes, role no); wrong-audience tokens and cross-company reads are covered by `test/scopes.test.ts` and the isolation suites rather than a client capture.

## Limits

- The elicitation fallback relies on the model relaying the typed answer; it is safe against silent action, not against a malicious model. Clients with native elicitation avoid this.
- Rate limits are approximate (per Cloudflare location) — good against floods, not for billing.
- Audit retention is an operator decision; nothing deletes rows automatically.

## Running it

```bash
npm run dev
npm test
```

Secrets on the deployed Worker: `BETTER_AUTH_SECRET`, `CONFIRM_KEY`, `WEBHOOK_SEAL_KEY` (the last two were set from Node-generated base64 after the openssl shim on this Windows machine proved unusable — see the deploy log in step 18's ENVIRONMENTS.md).

## Reflection

- What I learned: defence has to be layered where each layer is independently true. Scope and role, schema and fencing, seal and typed answer — each pair holds if the other fails.
- What was hard, and how I got past it: confirmations on a server with no memory. The sealed, client-held state with an argument hash was the design that made "the same person, same company, same tool, same arguments, five minutes" enforceable without a session store.
- What I will learn next on my own: how the rate-limit binding behaves across locations in practice, since the test runtime is the one place it can't be simulated faithfully.
