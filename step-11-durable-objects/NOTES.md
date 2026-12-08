Live MCP URL: https://learn-mcp-step-11.ayeshamughal2162.workers.dev/mcp

# Step 11 notes: per-user state with Durable Objects

## What was built

Two pieces of short-lived state that must be exact, both kept in a `UserState` Durable Object named `org:<orgId>:user:<userId>`:

- A draft order (`add_to_order_draft`, `view_order_draft`, `clear_order_draft`, `submit_order_draft`) built over several calls, which `submit_order_draft` writes to Neon as one ordinary order through the same `create_order` path as every other write.
- A token bucket of 10 tokens that refills one token every 6 seconds, checked once for every tool not marked `readOnlyHint: true`. That allows a burst of 10 and at most 20 writes in any 60 seconds, which is Stockroom's "20 a minute" exactly, and the refusal names the wait.

The object also sets an alarm. It deletes a draft left untouched for 24 hours, keeps a bucket until it would be full again, and calls `deleteAll()` when there is nothing left, so idle objects cost nothing.

Nothing in the object is a business record. Orders, customers and products stay in Neon. The object is only reached through `src/user-state.ts`, which takes the resolved tenant context, so no tool can pass in an org or user id.

## Build and deploy

- The Worker is `learn-mcp-step-11`, with its own D1 database `learn-mcp-step-11-auth`, the shared Hyperdrive configs and KV namespace from step 10 (earlier steps are not graded, and the free plan limits how many configs I can hold), and the `AI` binding for embeddings.
- New bindings: the `USER_STATE` Durable Object namespace in `wrangler.jsonc`, with `class_name: "UserState"` and a `new_sqlite_classes` migration. `src/index.ts` re-exports the class so Cloudflare can find it.
- `BETTER_AUTH_SECRET` was set with `wrangler secret put` before the first deploy.
- Without a token, `GET https://learn-mcp-step-11.ayeshamughal2162.workers.dev/mcp` returns 401, and the web root returns 200.

## Tests

`npm test` on Windows passed 216 of 216 in 21 files, with no retries. The full run takes about three minutes because the sales databases are on Neon.

- `test/draft.test.ts` covers the pure draft rule, building a draft across calls, `set` and `0`, unknown products and customers, the "which customer?" answer, submitting, a product deleted between draft and submit, and a line added while the submit was in flight.
- `test/write-limit.test.ts` covers the bucket on its own, the per-person scope, 15 truly simultaneous calls letting exactly 10 through, and a guard that fails if any write tool is registered without the check.
- `test/cleanup.test.ts` fires the alarm with `runDurableObjectAlarm`: a fresh draft moves the alarm, a stale draft is deleted, a refilling bucket is kept, and an object with nothing left is emptied.
- `test/tenancy/user-state.test.ts` and `test/tenancy/cross-tenant.test.ts` still pass unchanged, so one company's draft and tokens are never reachable from another.

Two timeouts were raised for the Windows run against Neon: 60 s per test and 120 s per hook in `vitest.config.ts`, and 600 s for the 200-transaction pooling test in `test/data-matrix.test.ts`. They are network waits, not slow code.

## Screenshots

Captured on 2026-12-06 against the live URL above, signed in as the demo account of this step's D1 and connected from both clients.

- `claude-draft.png` and `claude.png`: a draft built over four messages (2 Sella Rice, 1 Basmati Rice, 3 Canola Oil), shown priced at today's list prices, then submitted. The order is `SO-1171`, verified in the company's Neon database. A second submit with the same contents returned `duplicate: true` instead of writing a second order.
- `chatgpt-draft.png` and `chatgpt.png`: the same draft flow in ChatGPT, ending in `SO-1172` (also verified in the database; the draft is shared by the Durable Object, so both clients see the same draft for the same person).
- `claude-rate-limit.png` and `chatgpt-rate-limit.png`: a burst of 30 `add_to_order_draft` calls. The first 10 pass, then the 429 refusal ("20 changes a minute, in bursts of up to 10") appears. The Worker log captured four `rate_limited` events for `add_to_order_draft` with `retryAfterSeconds` 2-4, which is the same refusal seen in the clients.

The screenshots are full-window captures; nothing private is visible in them (the account email is not shown in the conversations).

## Reflection

I learned why a Worker cannot keep a draft in a variable: the next call may land on a different copy, so the state has to live in one named place that every copy reaches.
The hard part was the write limit, because a read-then-write in KV can lose a token when two calls arrive together; the Durable Object's input gates made the count exact.
Next I want to see how step 12 moves slow work out of the request with Queues, so a tool can answer before the job is finished.
