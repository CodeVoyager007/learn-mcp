Live server: https://learn-mcp-step-12.ayeshamughal2162d.workers.dev/mcp

# Step 12: Background work with Queues

## What this step adds

- `bulk_import_orders` (`src/order-imports.ts`): takes CSV text (`customer_id,sku,quantity,ordered_on`, up to 500 rows), checks the header and size, records the import in Neon, puts the rows on `learn-mcp-step-12-order-imports` in messages of 50, and returns an `import_id` straight away. Admins only.
- The queue consumer (`src/import-consumer.ts`), in the same Worker as `/mcp` (`queue()` in `src/index.ts`).
- A consumer for `learn-mcp-step-12-order-imports-dlq`, which records the rows of a message that ran out of retries as failed, so the import still finishes.
- `get_import_status`: rows created, rows failed with reasons grouped and counted, rows still waiting, and whether it finished. Only the caller's own imports.
- Migration `0013`: `order_imports` and `order_import_rows`, forced row-level security, no DELETE or TRUNCATE.

## Decisions

- **Idempotent consumer.** Queues deliver at least once. Each row's order and its `order_import_rows` record go in one transaction, keyed by (company, import, line number). A row that already has a record is skipped, so a repeated message never doubles an order.
- **What retries.** Database and sign-in database errors are retried (with a growing delay), then go to the dead-letter queue. A bad row (unknown SKU or customer, a typo) is recorded with a reason and never retried, because it won't get better.
- **Authority at run time.** Before writing each message, the consumer reads the user's membership from D1 again. If they were removed, or are no longer an admin, the import is stopped with that reason and every unwritten row is marked failed. The role in the message is never trusted.
- **Tenant envelope.** Each message carries `orgId`, `userId` and `requestId`. The consumer routes to that company's database through the step 7 tenant router, so row-level security applies, and a row is only written for an import that exists in that company and was started by that user.
- **Why admins only:** a bulk import makes hundreds of orders at once. Single orders still go through `create_order` or the draft.
- **Batch settings.** Up to 4 messages (200 rows) per `queue()` call or 3 seconds, 3 retries, then the dead-letter queue. One message at a time inside a call, so each is acknowledged or retried on its own.
- **Line numbers.** Rows are numbered by their line in the file (header = line 1), so "line 7" points to the right line in the user's spreadsheet.

## File uploads later

Today the CSV passes through the model's context as text, so the 500-row limit stays. With MCP's File Uploads extension, `bulk_import_orders` would hand the client a pre-signed upload URL for Cloudflare R2 under an `org:<orgId>:imports/<importId>.csv` key, the client would send the file there directly, and the tool would queue the file's key instead of its rows. The consumer would read rows from R2. The company in the key would come from the token, like every other name.

## Tenant isolation

`test/order-imports.test.ts`: a message naming another company's import id writes nothing there, the status tool shows only the caller's own imports, and the cross-tenant suite still passes.

## Authority at run time

The same file removes the user between two messages (the second message's rows are refused, no orders written) and demotes them from admin (same result, with its own reason).

## Tests

`npm test`: 223 of 223 passed in 15 files (local Postgres 16 with pgvector standing in for Neon).

## Screenshots

- `claude.png`: Claude queues an import and reports 3 orders created and 2 rows failed (unknown SKUs).
- `chatgpt.png`: ChatGPT shows a finished import of 7 rows: 4 created, 3 failed, with the line and reason for each.
- `screenshots/chatgpt-import-queued.png`: the same import right after it was queued.

## Defence video

Not needed for this step. Defences are for the milestone steps (15, 18 and 21 here).

## Problems I hit

- **A regex leaked into my tool schema.** A Zod `.regex` with `\p{Cc}` in `src/playbook.ts` was published in the tool's JSON Schema, which some clients can reject. I replaced it with `.refine`, which runs only on my server. I learned that the schema a client sees has to stay simple.
- **Neon branch limit.** A Neon project allows 10 branches and I ran out, so this step uses a new Neon project. I learned to check free plan limits before planning a branch per step.
- **No tools in ChatGPT on the new database.** My company had no row in the `tenants` table, so I seeded the company and added the row. I learned that a new database needs the tenant record, not only the tables.
- **Role check passed.** I checked the database role in the Neon SQL editor for this step (main branch). `stockroom_app` has `rolsuper` false and `rolbypassrls` false, so row-level security still applies to it.

## Reflection

- What I learned: Queues can deliver the same message twice, so every write has to be safe to repeat. One transaction per row did it.
- What was hard and how I got past it: The database helper refuses any query without the company filter, so the import row insert had to be rewritten as INSERT ... SELECT with `org_id = $1`.
- What I will learn next on my own: Real file uploads with R2, so a CSV does not have to go through the chat as text.
