Live MCP URL: https://learn-mcp-step-15.ayeshamughal2162b.workers.dev/mcp
Project defence video: https://drive.google.com/file/d/13OMMfCBsJ5x_FXoWMcJTIAWX5loGaNj-/view?usp=sharing

# Step 15 notes: events and webhook delivery

Its own Worker `learn-mcp-step-15` on the second Cloudflare account (`ayeshamughal2162b`), with its own D1, Neon databases, KV, queues and Workflow; step 15 adds events and webhooks to step 14's code.

## What was built

The MCP Events extension (`io.modelcontextprotocol/events`, Beta) — the server saying "this just happened" instead of the model asking.

- **The outbox.** `create_order` (and the order form and `submit_order_draft`) write the `orders` row and an `events` row in the **same transaction**. An order never exists without its announcement, and an announcement never exists for an order that rolled back. The `events` table (migration `0014_events.sql`) is per company under forced row-level security; `event_id` is `evt_<uuid>`, `seq` is the company's stream position, and `once_key` makes "only once" events (`threshold:<YYYY-MM>`) unique.
- **Two event types.** `order.created` (business name, order number, date, total, currency — no emails or phone numbers) and `sales.threshold_reached` (this month reached the company's monthly revenue target; written once per company per month by the unique `once_key`, so two orders crossing the target at the same moment still make one event). Bulk imports deliberately emit nothing: hundreds of year-old "new order" bells would be noise.
- **Reading.** `events/list` describes the two event types; `events/poll` answers "anything after my cursor?" with no server-side state (the cursor is the company's `seq`, wrapped so a client can't guess another company's position); the `list_recent_events` tool shows the latest events with a `next_action` hint. `events/stream` (push over the MCP connection) is not offered and answers `Unsupported` rather than pretending.
- **Webhooks.** `events/subscribe` takes an https URL and a client-made `whsec_...` secret; the server verifies the URL (https, public host name, no credentials, no redirects — SSRF checks), runs the spec's one-time challenge handshake, then stores the subscription with the secret **sealed** (AES-GCM under a key derived from `BETTER_AUTH_SECRET` with its own HKDF label, so a copy of the table cannot forge deliveries and no new secret is needed). `events/unsubscribe` removes it. Subscriptions expire at `refresh_before`; subscribing again with the same person, URL and event refreshes the same row (the spec's subscription key).
- **Delivery.** After commit, the tool puts one `fanout` message on `stockroom-mcp-events`; the queue consumer fans it out to one `deliver` message per subscription, so a receiver that is down is retried on its own. Every delivery is signed (Standard Webhooks: HMAC-SHA256 over `<webhook-id>.<timestamp>.<body>`) and every retry of one event carries the same `webhook-id` and `eventId`. Delivery re-checks at run time that the subscriber is still in the company; if not, it deletes the subscription and stops. The DLQ consumer only logs, because the subscription row already records `last_error` and `failed_since` for the client.
- **The queue settings** are step 18's wrangler.jsonc: batches of 10, up to 4 retries 60/120/180/240 seconds apart (about the spec's 10-minute window), then the DLQ.

## Decisions I made (and why)

| Decision | Choice | Why |
| --- | --- | --- |
| Where events are written | In the order's transaction (outbox) | At-least-once delivery afterwards is safe; a lost event or a phantom event is not. |
| One message after commit | A `fanout` message per tool call | The tool stays fast; delivery failures never fail the order. |
| Fan-out | One `deliver` message per subscription | One dead receiver cannot delay the others, and retries are per receiver. |
| Subscription storage | A company table, not the Durable Object | Delivery asks "who in this company wants this event?" — one query under RLS. |
| Client secret | Encrypted at rest (key derived from `BETTER_AUTH_SECRET`) | The table alone must not be enough to forge a delivery to the client, and no extra secret has to be managed. |
| Stream | Not offered yet (`Unsupported`) | Long-lived streams need their own design; answering "unsupported" is honest and is what the spec allows. |
| Imports | No `order.created` for bulk imports | Those are past orders; the bell would be noise. |
| Threshold | `UNIQUE (org_id, once_key)` | Two simultaneous orders crossing the target still make one event. |

## Tenant isolation

- Every message carries the step 7 tenant envelope; the consumer reads the event through the tenant router with forced row-level security. An envelope naming another company's event finds nothing.
- The publisher's company always comes from the verified token; no tool takes a company ID.
- Cross-tier tests: Indus (dedicated database) events stay in Indus's Neon project.
- A company passing another company's cursor sees nothing; a subscriber in B never receives A's events; another company cannot unsubscribe (or even find) your subscription; a subscriber removed from the company receives nothing more and the row is deleted at the next delivery.
- Tests cover the queue running the same message twice: the receiver sees one event per `webhook-id`, and the threshold row is written once.

## Tests

`test/event-flow.test.ts` 3/3, `test/events.test.ts` 22/22 and `test/events-isolation.test.ts` 9/9 passed against `stockroom_shared15_test` on 5 December 2026 (one file at a time, `--hookTimeout=120000`). The step 14 suites pass unchanged against the same code (step 14's NOTES lists them); step 15 changes only add modules, the event inserts in order tools, and the queue consumer.

What the suites prove: the event is written in the same transaction as the order and is absent when the order fails; payloads carry no personal data; `events/list` describes both types; paging with cursors never skips an event committed late; the challenge handshake refuses a URL that echoes the wrong token; deliveries are signed and the signature verifies with the client's secret; a down receiver is retried and then recorded with `last_error`; a subscriber who left gets nothing; the threshold event is written once per month under two simultaneous crossings; and the DLQ path leaves the subscription row marked failed.

Environment note: an early targeted run hit two failures (a 10 s hook timeout and a proxy error) while other suites were running against the same Neon branch. The clean per-file run above is the result; see step 13's NOTES for the same pattern.

## Screenshots

Captured on 2026-12-06 against the live URL above, signed in as the step 15 demo account (the company's admin) from ChatGPT (web). No published client declares the Beta Events extension (see Limits), so these show the path that works everywhere: the `list_recent_events` tool.

- `chatgpt-created.png`: the order form records an order for Al-Noor Mart, Karachi — 1 × Sella Rice 10kg and 2 × Canola Oil 5L — as **SO-1171**, total PKR 8,980. The exact names were not catalogue matches, so the form offered the product list and the order was placed from it; the order tool then answered `Saved successfully`.
- `chatgpt.png`: `list_recent_events` answers "1 event found": New order created **SO-1171**, Al-Noor Mart · Karachi, 6 December 2026 12:30 PM PKT, PKR 8,980, with "No monthly sales-target events appeared in this result" (revenue did not cross the company's monthly target, so no `sales.threshold_reached`).
- `claude.png`: in Claude (desktop), `list_recent_events` showed the same order event, SO-1171 for Al-Noor Mart, placed 6 December 2026, PKR 8,980.

Cross-check in `stockroom_step15_dev`: one `events` row — `seq` 1, `event_id` `evt_a3d5bc88-7df2-4ab8-bb42-378bd22bea89`, `name` `order.created`, `occurred_at` 2026-12-06T07:30:57.492Z, `data` `{order_number: SO-1171, order_date: 2026-12-06, total: 8980, currency: PKR, customer: Al-Noor Mart}`. The payload carries no email or phone number, and the count matches the client's "1 event found".

## Limits

- Client support (checked 5 December 2026): most clients don't speak the Beta extension yet. ChatGPT can receive webhooks; OpenCode and fast-agent support push or poll; Claude web/Desktop lists no Events support. The server answers `Unsupported` cleanly where the client is silent, and `list_recent_events` is the plain-tool fallback that works everywhere.
- Webhook delivery is outbound-only and retried for about 10 minutes; a receiver down longer must catch up by polling.
- `events/stream` is not implemented.

## Running it

```bash
npx wrangler queues create learn-mcp-step-15-events
npx wrangler queues create learn-mcp-step-15-events-dlq
npx wrangler secret put BETTER_AUTH_SECRET   # already required for auth; it also keys the webhook-secret seal
npm run dev
npm test
```

## Defence

Project defence video: https://drive.google.com/file/d/13OMMfCBsJ5x_FXoWMcJTIAWX5loGaNj-/view?usp=sharing

Covers: it works (an order for Al-Noor Mart, then its event in list_recent_events), one tool end to end (`create_order` and the outbox: order, lines and event in one transaction), one tenant-isolation decision (company envelope on every queue message and a membership re-check at delivery), and one change I made (authority checked again at delivery time).

## Reflection

- What I learned: the outbox is the whole lesson. Once the event and the order commit together, "at least once" delivery becomes a retry detail instead of a correctness problem.
- What was hard, and how I got past it: making delivery safe on a server many companies share. Sealing the client secret, re-checking membership inside the consumer rather than trusting the message, and the same `webhook-id` on every retry were what made a webhook endpoint safe to expose.
- What I will learn next on my own: how clients that do support push (ChatGPT, OpenCode) actually behave in the wild — retries, duplicate handling, and what a real receiver should log.
