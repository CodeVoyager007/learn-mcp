Live server: https://learn-mcp-step-15.ayeshamughal2162b.workers.dev/mcp

# Step 15: Events

## What this step adds

- Two events (`src/events.ts`): `order.created` (order id and number, date, customer name, total) and `sales.threshold_reached` (month, total, threshold). No email, phone or address in any payload.
- A transactional outbox (migration `0016`, `event_outbox`): every event is written in the same transaction as the order that caused it, from `create_order`, `submit_draft` and bulk imports alike.
- Publishing through the `learn-mcp-step-15-events` queue (`src/event-publisher.ts`), with a dead-letter queue.
- The Events extension (`src/event-tools.ts`): `events/list`, `events/poll` (cursor = the outbox position) and `events/subscribe` / `events/unsubscribe` for signed webhooks.
- `CompanyEvents` (`src/company-events.ts`): one Durable Object per company (`org:<orgId>`) holding webhook subscriptions and which event went to which subscription.
- `list_recent_events`: the same events as a plain read-only tool, for Claude and ChatGPT today.

## Decisions

- **Outbox.** An order that commits always has its events; an order that rolls back never does. A failed send after the commit loses nothing, because the rows wait in Neon until a publish marks them sent.
- **Queue.** `create_order` only sends a small "publish this company" message after it commits, so a slow subscriber never holds up a tool call.
- **Where subscriptions live: one object per company, not per user.** Both events are company-wide. With subscriptions in each user's `UserState`, every event would need a search for every subscribed user. One company object is one place to fan out. The cost is that it holds every member's subscriptions, so each one records its user, only that user can remove it, and the user's membership is checked again at every delivery (a removed user's subscription ends).
- **Sent once.** `sales.threshold_reached` is keyed by month in a unique index, written in the order's transaction, so crossing the threshold is recorded once per month even if two orders race. That replaces "last threshold sent" state elsewhere. The threshold is the company's `sales_threshold` setting from step 7.
- **No copies.** Each event has an `eventId` (also the `webhook-id` header). The company object claims each (subscription, event) pair before sending, so a retried publish skips what already went out.
- **Webhook safety, checked in our code.** https only, the default port, no user name or password, no IP in a private, loopback or link-local range, no local-only names, redirects never followed, a 5-second timeout. A new endpoint must echo a signed verification challenge first. Deliveries are signed with Standard Webhooks HMAC (`webhook-signature`).
- **Push isn't offered** (`delivery: ["poll", "webhook"]`): it needs a long-lived connection, which a stateless Worker doesn't hold.
- **Payloads are data.** The customer name came from outside; the tool and event descriptions say to treat it as data.

## From an event to a task or a widget

`sales.threshold_reached` for `2026-11` arrives (by webhook, poll, or `list_recent_events`). The model offers "Your November sales passed the threshold; shall I build the 2026 report?" and calls `generate_sales_report` with `first_year: 2026` (a task where supported, otherwise a run with the progress widget), or `get_sales_summary` grouped by month, which shows the sales chart widget. The event itself never authorizes an action: the follow-up tools run under the normal sign-in and checks.

## Client support

The MCP client support matrix (https://modelcontextprotocol.io/extensions/client-matrix, read 2026-12-11) shows no Events support for Claude (web), Claude Desktop or Claude Code, and webhook delivery only for ChatGPT. In Claude, `list_recent_events` shows the events.

## Tenant isolation

`test/events.test.ts`: company B's poll, its webhook and its `list_recent_events` never see company A's events; one company can't remove another's subscription; events take no arguments, so no company id can be passed in. The cross-tenant suite still passes.

## Tests

`npm test`: run once against the step 15 Neon databases (remote): 253 of 255 passed in 18 files; the two failures were one 30 second timeout and one `Connection terminated unexpectedly`, with no assertion failures (remote Neon flakiness also seen in steps 13 and 14). Webhooks go to a stand-in receiver at `https://hooks.test` defined in `vitest.config.ts`.

## Screenshots

- `claude.png`: Claude lists recent events: two new orders and the sales threshold being crossed.
- `chatgpt.png`: ChatGPT builds the 2026 report after the threshold event.
- `screenshots/`: the `order.created` and `sales.threshold_reached` events in ChatGPT.
- In the ChatGPT pictures I blacked out my sidebar and any email addresses.

## Defence video

https://drive.google.com/file/d/1mGZRyrOLe8sG0ij8luTScecUpLEQSYX2/view?usp=sharing

## Problems I hit

- **A regex leaked into my tool schema.** A Zod `.regex` with `\p{Cc}` in `src/playbook.ts` was published in the tool's JSON Schema, which some clients can reject. I replaced it with `.refine`, which runs only on my server. I learned that the schema a client sees has to stay simple.

## Reflection

- What I learned: An outbox writes the event in the same transaction as the order, so a failed order can never leave an event behind.
- What was hard and how I got past it: Events came back in the order 8, 16, 15 because the query was sorting text and not numbers. Renaming the column fixed it.
- What I will learn next on my own: Webhooks end to end with a real receiver instead of the test one.
