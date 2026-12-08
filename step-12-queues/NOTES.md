Live MCP URL: https://learn-mcp-step-12.ayeshamughal2162.workers.dev/mcp

# Step 12 notes: background order imports with Cloudflare Queues

## What was built

Two tools and a queue consumer for the step 11 Worker.

- `bulk_import_orders` takes CSV text with the header `order_ref, order_date, customer_email, sku, quantity, unit_price`, validates the whole file (header, 1,000 rows and 100 KB at most, one quote per field), groups rows into whole orders and sends them to the queue. It answers at once with an import ID; nothing is written to Neon yet.
- The consumer runs in the same Worker's `queue()` handler. It receives up to five envelopes per batch, re-checks the tenant envelope against D1 (the person must still be an admin of that company), and writes each order in one transaction through the step 7 tenant router, so row-level security applies. A failed order rolls back to its savepoint; the rest of the envelope still saves.
- `get_import_status` reports orders imported, already imported, failed (with the kinds of failure and up to ten examples with file row numbers), refused and still waiting, plus whether the import is finished or stopped and why. It only shows imports the caller started in the current company.
- A dead-letter consumer records an envelope's orders as failed after every retry, so an import always reaches "finished" instead of waiting forever.

## Decisions I made (and why)

| Decision | Choice | Why |
| --- | --- | --- |
| Message size | Whole orders inside envelopes of at most 50 rows (about 5 KB), never split | A queue message may be 128 KB; keeping an order whole means it is saved completely or not at all. |
| Idempotency | `UNIQUE (org_id, source_ref)` on `orders`, plus an `import_outcomes` slip per order with `ON CONFLICT DO NOTHING` | At-least-once delivery can repeat an envelope. A retry, a duplicate delivery or the same file next week saves nothing new. |
| Import ID and row numbers | Every outcome records the import ID and the file rows it came from | `get_import_status` can point a person at the exact rows to fix. |
| Authority at consume time | The person who started the import must still be an admin; otherwise the remaining envelopes are marked refused and the import stops with a reason | A queue message can run minutes later. Step 4's rule is that authority is checked on every call, not carried in the message. |
| Error classes | SQLSTATE 22xxx/23xxx fails one order; anything else retries the envelope with a longer wait | Bad data will never succeed; a database blip might. Retrying the whole envelope is safe because writes are idempotent. |
| Write limit | Ten writes in a burst, refilled one every six seconds, at most 20 in any 60 seconds, per person in a company, in a Durable Object | A script cannot hammer Neon, and one person cannot block another rep. |
| Pages | `Load more` and all imports read through the same tenant router | There is no second database path that could skip row-level security. |

## Tenant isolation

- The tenant envelope (`orgId`, `userId`, `requestId`, tier) is the step 7 shape and comes only from the verified token when the tool runs. No tool takes a company or user ID.
- The consumer reads the import through the caller's company under forced row-level security. An envelope naming another company's import finds nothing and is dropped.
- Tests cover an envelope that names another company's import, a dedicated-tier company's import landing only in its own database, a change of role mid-import (the rest is refused and nothing more is written), and an import staying stopped even if the person is made admin again.
- `get_import_status` gives the same "no import" answer for another person's import in the same company as for an import that does not exist.

## Tests

`npm test` passed **240 of 240** in 23 files (320 s) against the step 12 dev Neon branches, on 5 December 2026. The new files are `test/import-start.test.ts`, `test/import-consumer.test.ts` and `test/write-limit.test.ts`; the step 11 suites still pass unchanged.

They cover: grouping rows into orders and keeping the file's price; columns in any order, quotes, CRLF and blank lines; refusing a bad header, too many rows, too large a file or an unclosed quote; failing only the order with a bad row; envelopes of whole orders; an admin-only producer; the immediate reply with an import ID and no order written yet; a failed queue send stopping the import instead of leaving it waiting; good orders saved at the file's prices and unknown customers/SKUs failed; a repeated delivery and two simultaneous copies saving each order once; the same file next week saving nothing new; role change mid-import; cross-company envelopes; the dedicated-tier database; retry with a longer wait on a database failure; the dead-letter path; status counts and a short failure list; only the starter's own imports; and the write-limit burst, sliding window, refill and per-person behaviour.

## Screenshots

Captured on 2026-12-06 against the live URL above, signed in as the demo account of this step's D1 and connected from both clients.

- `chatgpt-import-started.png`: the CSV accepted and queued with its import ID (nothing written yet).
- `chatgpt.png`: import #1 finished with 2 imported and 2 failed. IMP-2001 became SO-1173 (Al-Noor Mart) and IMP-2004 became SO-1174 (Capital Stores). Row 3 (IMP-2002) failed with "Customer bad-customer@example.com does not exist"; row 4 (IMP-2003) failed with "SKU NO-SUCH-SKU does not exist".
- `claude-import-started.png`: the same file accepted by Claude as import ID 2, queued with its CSV shown.
- `claude.png`: import 2 finished with 0 imported, 2 already imported (skipped) and 2 failed. The skipped orders are the same SO-1173 and SO-1174 from import 1, so re-running the file wrote nothing new; the two bad rows failed with the same row numbers and reasons.

Both clients' captures were checked against the company's Neon database (`stockroom_step10_indus_dev`, the dedicated tier): only two orders have an `IMP-%` source_ref (SO-1173 and SO-1174), and `import_outcomes` holds the four outcomes for import 1 and the four for import 2 exactly as shown.

## Limits and the file-upload extension

The CSV travels inside the tool call, so it passes through the model's context and has to stay at 100 KB. MCP's File Uploads extension (an experimental draft in November 2026) would let the server hand the client a pre-signed upload URL, typically to R2 under an `org:<orgId>:` key, so the bytes never reach the model. `bulk_import_orders` would then take an upload ID instead of CSV text; the queue, envelopes, idempotency and status tools would stay as they are. Claude has said it will support the extension soon, first with a few launch partners.

## Running it

```bash
npx wrangler queues create learn-mcp-step-12-order-imports
npx wrangler queues create learn-mcp-step-12-order-imports-dlq
npx wrangler d1 migrations apply learn-mcp-step-12-auth --local
npm run dev
npm test
```

The Worker is `learn-mcp-step-12`, with its own D1 (`learn-mcp-step-12-auth`) and the step 10 Hyperdrive configs and KV namespace (caching off).

## Reflection

- What I learned: a background job needs an idempotent unit of work, not just a queue. Keeping whole orders in an envelope and giving each order a unique `source_ref` made retries, duplicate deliveries and re-imports safe, and the dead-letter consumer is what makes "finished" mean finished.
- What was hard, and how I got past it: the consumer runs after the tool call, so it cannot trust the role it saw then. Re-reading membership and the import owner from D1 inside the consumer, and stopping the rest of the import when either is gone, closed the gap between starting a job and finishing it.
- What I will learn next on my own: how step 13 runs a multi-stage job that waits for a manager's approval without holding a Worker request open.
