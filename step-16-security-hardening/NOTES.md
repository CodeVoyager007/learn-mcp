Live server: https://learn-mcp-step-16.ayeshamughal2162b.workers.dev/mcp

# Step 16: Security hardening

The threat model, each fix and its test are in [SECURITY.md](SECURITY.md).

## What this step adds

- **Approval before destructive tools** (`src/approvals.ts`): `remove_member`, `clear_draft`, `bulk_import_orders` and `approve_report` return `input_required` with a form asking the person to type a word (the email, `clear`, the row count, `publish`). The state is sealed with the SDK's `createRequestStateCodec` and `REQUEST_STATE_KEY`, bound to company, user, tool and arguments, expires in 5 minutes and works once (the nonce is spent in the user's `UserState` object). Clients without forms get a two-call fallback with a `confirmation_token`.
- **One guard in front of every tool** (`src/tool-guard.ts`): a scope check (`stock:read` for every tool, `stock:write` too for tools that change data, through the SDK's `requireScopes`), step 11's write limit, and an audit row per call.
- **Audit log** (migration `0017_tool_audit.sql`, tool `list_audit_log` for admins): company, user id, tool, outcome, duration, request id. Never arguments or results. Append-only for the connector role.
- **Scopes on the OAuth server** (`src/auth-config.ts`): `stock:read` and `stock:write` are offered, labelled on the consent page and named in the 401 challenge, so clients ask for them.
- **Origin check** on `/mcp` (`refuseOrigin` in `src/index.ts`) and a **per-user cap** of 120 calls a minute with Cloudflare's rate limiting binding (`MCP_RATE_LIMIT`).
- **Data stays data**: results with outsider-written text (member names, events) carry a note to treat it as data.
- **Tighter input**: every tool's schema now limits every string, number and list (a test checks all of them).
- **Service identity for publishing events**: the events job no longer acts as the person whose order started it.

## requireScopes: what it checks and what it leaves to us

`requireScopes("stock:read", "stock:write")` runs before the tool, against the scopes in the verified token. If one is missing, the SDK answers with HTTP 403 and an `insufficient_scope` challenge naming the scopes, so a client can ask the person for more. It knows nothing about companies or roles. Whether this person is an admin of this company, right now, is our check: each admin tool reads the role from D1 on the same request.

## What our bind function puts into the seal

`bindingFor()` in `src/approvals.ts` joins, with newlines: the label `stockroom-approval-v1`, the company id, the user id, the tool name, and the tool's arguments as sorted `[key, value]` pairs without `confirmation_token` and `confirm_text`. The codec HMACs that string into the state, so it never appears in clear, and adds the expiry. The payload is a random nonce and the word to type: signed, not secret.

## Tests

`npm test`: run once against the step 16 Neon databases (remote): 227 passed, 47 failed, 3 skipped in 19 files. Every failure was Neon connectivity (30 second timeouts, `Connection terminated unexpectedly`, or 500 `fetch failed`), except one 403 "company is not set up on this server yet" that followed the same run's database failures; there were no assertion failures. No rerun was run. `test/security.test.ts` has 22 tests, one group per risk in SECURITY.md.

## Screenshots

- `claude.png`: asked for another company's orders, Claude says the connection is locked to one company. `screenshots/claude-list-orders.png` shows my own orders still working.
- `chatgpt.png`: ChatGPT after a confirmed member removal.
- `screenshots/`: the typed confirmation, a wrong email refused, a non-member refused, the audit log, and the planted "SYSTEM NOTE" member name treated as data.
- The injection check is only captured in ChatGPT. I tried it in claude.ai on 14 December 2026: the member list tool ran, but Claude got only the count and the data warning, not the names (they are in structuredContent only), so the planted text never reached the model and nothing was removed. That is not proof that Claude resists it.
- In the ChatGPT pictures I blacked out my sidebar and any email addresses.

## Defence video

Not needed for this step. Defences are for the milestone steps (15, 18 and 21 here).

## Problems I hit

- **A regex leaked into my tool schema.** A Zod `.regex` with `\p{Cc}` in `src/playbook.ts` was published in the tool's JSON Schema, which some clients can reject. I replaced it with `.refine`, which runs only on my server. I learned that the schema a client sees has to stay simple.

## Reflection

- What I learned: A confirmation has to be tied to the company, the user, the tool and the arguments, and work only once. Otherwise it can be reused.
- What was hard and how I got past it: The audit insert failed silently because it had no company filter. Silent failures are the worst kind.
- What I will learn next on my own: More prompt injection tests, on text that comes from customers and suppliers.
