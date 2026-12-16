Live server: https://learn-mcp-step-11.ayeshamughal2162d.workers.dev/mcp

# Step 11: Per-user state with Durable Objects

## What this step adds

- `UserState` (`src/user-state.ts`): one Durable Object per user per company, with its own SQLite storage. It keeps the user's draft order and their recent write calls.
- Four draft tools (`src/draft-tools.ts`): `add_to_draft`, `view_draft`, `clear_draft` and `submit_draft`. The draft survives between messages. Only `submit_draft` writes to Neon.
- A write limit: at most 20 write-tool calls per user per minute (`src/write-limit.ts`).
- An alarm that clears a draft nobody has touched for 24 hours.
- Migration `0012`: `orders.draft_id`, with a unique index per company.

## Decisions

- **Object name.** `tenantObjectName()` from step 7, so `org:<orgId>:user:<userId>`, built from the verified token. No tool takes a user or company id, so a draft can only ever be the caller's own. The same person in two companies gets two objects.
- **Stateless handler.** `/mcp` still builds a new `McpServer` per request. The object holds application state, not an MCP session (the old `McpAgent` pattern kept one object per session; this keeps one per user, and only for data that must be exact).
- **Exact limit.** `checkWrite()` deletes old calls, counts and records in one synchronous step inside the object, so of 35 calls sent at the same moment exactly 20 pass. A sliding 60-second window, not a fixed minute, so there is no burst at the minute boundary.
- **Every write tool counts.** Instead of adding a check to each tool, `limitWriteTools()` wraps `registerTool`: any tool with `readOnlyHint: false` gets the check first. A new write tool can't be forgotten. Read tools are never counted.
- **The error the model gets** says the limit, how many seconds to wait, that retrying sooner fails the same way, and that nothing changed.
- **Submit once.** The draft's id is saved with the order. Under the company lock, `submit_draft` looks for an order with that draft id first, so a retry after a dropped connection returns the same order instead of a second one. The unique index backs this up. The draft is cleared only after the order is saved, and only if it is still the same draft.
- **`create_order` and `submit_draft` share `recordOrder()`**, so pricing, checks and order numbers stay the same.
- **Why not the Cloudflare rate-limiting binding:** its counts are approximate and per location, and the ask was an exact per-user limit.
- **When the object is idle** it is evicted from memory and costs nothing. Its storage stays until the alarm (or the next call) wakes it.

`compatibility_date` is 2026-12-04, the newest the installed local runtime accepts (the same as step 10).

## Tenant isolation

`test/user-state.test.ts`: the same user id in two companies never shares a draft (through the object and through `/mcp` with two tokens), and tool input with `org_id` or `user_id` is refused. The cross-tenant suite from step 7 still passes.

## Tests

`npm test`: 210 of 210 passed in 14 files (run against local Postgres 16 with pgvector, standing in for Neon).

## Screenshots

- `claude.png`: Claude records SO-1197 for Lahore Mart from the draft (PKR 13,740), and the draft is cleared. `screenshots/claude-draft.png` shows the draft before submitting.
- `chatgpt.png`: ChatGPT shows order SO-1196 for Karachi Foods, submitted from the draft.
- `screenshots/chatgpt-draft.png` and `screenshots/chatgpt-rate-limit.png`: the draft, and the write limit (20 of 25 adds went through, 5 were blocked).
- `screenshots/claude-rate-limit.png`: Claude is refused with the same limit (5 of 10 adds). ChatGPT was adding to the same draft at the same time, because Claude alone calls too slowly to pass 20 a minute. Claude first says 4 refused, then corrects itself to 5.

## Defence video

Not needed for this step. Defences are for the milestone steps (15, 18 and 21 here).

## Problems I hit

- **Four Cloudflare accounts.** A free account has a small Hyperdrive limit, so my steps are spread over four accounts. From this step my Workers are on a new one. I learned to plan accounts and limits before deploying.

## Reflection

- What I learned: A Durable Object can make a limit exact, because it counts and records with no await in between. 35 calls at once, only 20 got through.
- What was hard and how I got past it: The draft tests kept failing on my own 20 per minute limit because one user did everything. A second user fixed it.
- What I will learn next on my own: Durable Object alarms properly, and how to test them without waiting a day.
