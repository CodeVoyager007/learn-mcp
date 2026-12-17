Live server: https://learn-mcp-step-21.ayeshamughal2162c.workers.dev/mcp

# Step 21: Stockroom Inventory, the capstone

Practice: 1 B, 2 C, 3 A, 4 D, 5 A, 6 B, 7 C, 8 D, 9 D, 10 A (score 10/10)

Defence video: see [Defence video](#defence-video) below.

## Demo video

https://drive.google.com/file/d/1AuU7_aVmIfscBhzfQr8JRD9XLRqqvyMW/view?usp=sharing

## The product

Stockroom's small distributors and retailers asked for inventory and purchasing next to their sales assistant. Stockroom Inventory lets their staff run the stockroom by asking Claude or ChatGPT: check stock, record what was sold or received, see what to reorder, build a purchase order over several messages, and have a manager approve it. The right screen appears in the chat.

Two roles: **staff** run the stockroom day to day; **managers** also approve or reject purchase orders, write off stock, add products and suppliers, and manage people, settings and the plan.

## Architecture

```mermaid
flowchart LR
  subgraph Clients
    C[Claude]:::c
    G[ChatGPT]:::c
  end
  C & G -- "OAuth 2.1 token" --> W
  subgraph Cloudflare["Cloudflare (one Worker)"]
    W["/mcp: Origin check, token, rate limit"] --> T["tool guard: scope, role, write limit, usage units, audit, log, trace"]
    T --> TOOLS["stock and purchasing tools + 5 screens"]
    W --> AUTH["/api/auth, sign-in, consent (Better Auth)"]
    W --> BILL["/billing, /stripe/webhook"]
    AUTH --> D1[("D1: users, companies, roles")]
    TOOLS --> US["UserState DO per user: PO draft, write limit, approvals"]
    T --> CU["CompanyUsage DO per company: monthly units"]
    TOOLS --> DB["inventory-db: one transaction, company set from the token"]
    BILL --> DB
  end
  DB -- Hyperdrive --> N[("Neon Postgres: products, stock movements, suppliers, purchase orders, billing, audit; forced row-level security")]
  BILL <--> S["Stripe Checkout (test mode)"]
  classDef c fill:#eef,stroke:#88a
```

### Core rows, and what meets each

| Requirement | Stockroom Inventory |
|---|---|
| Remote server, good tools | One Worker. 25 tools, each with a title, annotations (read-only, idempotent, destructive) and errors that say what to do next. |
| Sign-in, many companies | Better Auth + D1 with the organization plugin. Roles manager and staff, read from D1 on every call. |
| Tenant isolation everywhere | Shared tables with forced row-level security on `org_id`, composite foreign keys, Durable Object names that start with the company, no tool input that names a company. Proved by `tests/tenancy/cross-tenant.test.ts` and `test/data-matrix.test.ts`. |
| Business data | Suppliers, products, append-only stock movements, purchase orders and their lines, in 3NF (stock on hand is the sum of movements, never stored twice). |
| Screens in the chat | Stock table, reorder form, purchase-order card, inventory dashboard (plus the plan screen). Every tool still answers in plain text for a client without MCP Apps. |
| Safe against attack | SECURITY.md: twelve risks, each with a fix and a test, including an injection test on supplier terms and order notes. Typed approval before approving a purchase order, clearing the draft or removing a person. |
| Proven and observable | 190 tests in workerd against real Postgres, 25 eval prompts with expected tools and screens, structured logs and trace spans. |
| Production | dev, staging and production are separate environments in `wrangler.jsonc`, each with its own database ids. Only production is deployed: the free plan is at its limit of 10 Hyperdrive configs and the Neon project is at its branch limit, so staging and dev still hold placeholder ids (DEPLOY.md section 10 shows how to add staging). CI/CD in `ci/step-21-cicd.yml`, RELEASE.md with a gradual rollout and rollback. |
| A price | Below, and in CLIENT.md. |

### Extras chosen (three)

| Extra | Client need | Simpler choice and why not | Cost | Fallback |
|---|---|---|---|---|
| Durable Objects: the purchase-order draft and per-user limits | A purchase order is built over several messages ("add rice", "and 20 boxes", "OK send it") and must never be lost or doubled between them. | A draft row in Neon would work, but every message would need a transaction and a clean-up job; KV can lose a change between two quick messages. | One small SQLite object per active user, inside the Workers paid plan's included Durable Object requests. | None needed: the draft is server-side, so it works the same in every client. |
| Self-serve plans and billing | Stockroom sells this to many small shops, not one client, so each company needs a plan with limits checked on every call and a way to pay without a sales call. | Invoicing by hand works for one bespoke client, not for many small ones. | Two Durable Object calls and one Neon row per call; Stripe fees on paid plans only. | A client without URL-mode elicitation gets a plain checkout link. For a ChatGPT listing, `UPGRADE_LINKS=hide` keeps the limits and hides upgrades. |
| Directory listing | Customers should find the app in Claude's and ChatGPT's directories. | A custom connector URL shared by email, fine for one client but not for a product. | Writing only (DISTRIBUTION.md). | Shops can still add it by URL as a custom connector. |

### Extras left out, one line each

- **Resources and prompts:** staff ask in their own words; the reorder form already is the "weekly stock check", so a prompt would repeat it.
- **Company SSO:** the target shops use Google or email sign-in; no client asked for their own identity provider.
- **Enterprise tier:** no customer requires its own database; the tenant router keeps the door open if one does.
- **Search by meaning:** the app doesn't answer from documents; supplier terms are short and shown whole with list_suppliers.
- **Workers KV:** settings are read once per call from Neon; a cache would add a second store to keep apart per company for little gain.
- **Skills over MCP:** reordering follows the reorder points the shop sets, which suggest_reorders applies directly.
- **Queues (bulk import):** shops add tens of products, not thousands; add_product is enough until a client brings a big catalog.
- **Workflows:** approval is one decision by a manager; there is no delivery confirmation from suppliers to wait for.
- **Tasks:** no job runs longer than one call.
- **Events:** no client asked for alerts; the dashboard and the morning check cover "what's low".

## Evaluation results

The 25 prompts are in `evals/stockroom-prompts.json` (expected tool, arguments and screen for each). `npm run evals` runs them against staging; `evals/manual-pass.md` is the sheet for the run in each client.

| Client | Right tool (of 25) | Right screen (of 10) | Notes |
|---|---|---|---|
| claude.ai | 12 of 12 run | 6 of 6 run | Read-only prompts, on production, 14 December 2026, one shared chat |
| Claude Desktop | Not run | Not run |  |
| ChatGPT | 12 of 12 run | 6 of 6 run | Read-only prompts, on production, 14 December 2026 |

In ChatGPT the 12 read-only prompts passed, on production because staging is not deployed. The other 13 change data: Not run. In claude.ai the same 12 picked the right tool, but for stock history, suppliers, the audit log and members Claude could not answer in words: those tools put only a summary in the text and the rows only in structuredContent. That is a known gap to fix. There is no automated run (no Claude API key set up).

Seen working in screenshots with other wording: the stock table, the inventory dashboard and purchase order PO-0002, in Claude and ChatGPT.

Tenant tests against the real database (`tests/tenancy`): 20 of 20 passed. The first two runs failed on timeouts and a dropped connection, so the passing run used Neon's pooled address and longer timeouts.

## Setup

DEPLOY.md has every command. In short:

1. `npm install`, then delete the old step 21 Worker and sign-in database on the c account.
2. Create the D1 sign-in database and apply its migrations.
3. Wipe the step 21 Neon database (my original one, set up fresh for this rebuild), run the four migrations, set the connector password.
4. Point the step 21 Hyperdrive config at it (the free plan has no room for a new config).
5. Stripe test mode: the two prices and the webhook endpoint.
6. Set the four secrets, deploy production, check `/healthz`.
7. Sign up two accounts (two companies) and seed both with `npm run db:seed-company`.

## Known limits and fallbacks

- No MCP Apps in the client: every tool answers in plain text with the same numbers.
- No forms in the client (ChatGPT today): approvals use the two-call fallback with a confirmation token and a typed word.
- No URL-mode elicitation: upgrade_plan gives a plain checkout link.
- A purchase order is for one supplier; ordering from three suppliers means three drafts in a row.
- Receiving is all or nothing: a part delivery is recorded as a stock change with a note, and the order stays approved.
- The draft is kept for three days without use, then cleared.
- Stripe is test mode only.

## Demo script (three minutes)

1. (0:00) "Stockroom Inventory: the stockroom of a small shop, run from Claude." Show the connector added.
2. (0:15) As staff: "How's the stockroom?" The dashboard: stock value, 4 low, 1 order waiting.
3. (0:35) "What's running low?" The stock table, low items first.
4. (0:55) "What should we order this week?" The reorder form. Change a quantity, add Indus Grains' lines, submit. The purchase-order card appears, awaiting approval.
5. (1:35) Switch to the manager. "Approve PO-0003." It asks for the order number; type it. The card shows approved.
6. (2:05) As staff: "The rice arrived." record_po_receipt; stock goes up; the dashboard updates.
7. (2:25) Isolation in one line: sign in as the second company, "Show PO-0003": not found.
8. (2:40) The same "What's running low?" in ChatGPT, then close on the price.

## Price

**Pro, $20 a month per shop** (5,000 calls), Team $79 (25,000), Free 300 calls to try it.

What one shop costs to run, from Cloudflare's and Neon's pricing pages (read on Dec 11, 2026):

| Item | Price | One busy shop (about 3,000 calls a month) |
|---|---|---|
| Cloudflare Workers Paid | $5 a month per account, 10 million requests included | shared by all shops; under $0.25 per shop at 20 shops |
| Durable Objects | 1 million requests a month included, then $0.15 per million | inside the included amount |
| D1 (sign-in) | 25 billion rows read a month included | inside the included amount |
| Hyperdrive | included in the Workers plans | $0 |
| Neon Launch | $0.106 per CU-hour, $0.35 per GB-month, no minimum | about 50 CU-hours of a shared 0.25 CU compute across 20 shops is about $5.30, so about $0.30 per shop, plus well under 0.1 GB of storage |
| Stripe | its fee on each payment | about $0.88 on $20 (at a typical 2.9% + $0.30) |

So the running cost is about $1.50 a shop a month at 20 shops, and $20 leaves room for support, which is the real cost. A bespoke build for one client would be invoiced instead (CLIENT.md).

## Sell the work, not the software

The first service I would sell is "never run out of stock by surprise" for small wholesale suppliers in my area, like a poly bag supplier who sells to 20 or so shops and keeps stock in a paper register. I would not sell them an app. I would sell the result: their products and reorder points set up, their helpers recording sales from their phones, a warning 2 to 3 days before any item runs out, and no purchase without the owner's approval. The price is per result: a one-time $40 for each business I get set up and running, then $20 a month for as long as the warnings keep working. The first one is my family's poly bag business, where I waived the set-up fee in exchange for a trial and honest feedback (CLIENT.md).

## Screenshots

- `claude.png`: the stock table. `screenshots/` also has the inventory dashboard and purchase order PO-0002.
- `chatgpt.png`: the inventory dashboard. `screenshots/` also has the stock table, the dashboard and PO-0002.
- In the ChatGPT pictures I blacked out my sidebar and any email addresses.

## Defence video

https://drive.google.com/file/d/1ywPobNHvTtgJJk0Vd4XtGW-1YhAuABMV/view?usp=sharing

## Problems I hit

- **Hyperdrive limit.** A free Cloudflare account allows 10 Hyperdrive configs and mine was full, so I could not create new ones for the rebuild. I wiped my original step 21 database and Hyperdrive config and set them up fresh for this step only. Each step still has its own sign-in database and Hyperdrive config (see `wrangler.jsonc`), and nothing is shared with another step. I did not deploy a staging copy. I learned to plan around account limits early.
- **Seeding on Windows.** The seed script calls `npx` directly, which native Windows cannot launch this way. The way around it is to run the script with `npm.cmd` and pass `--org` with the company id. I learned that scripts need testing on the system that runs them.

## Reflection

- What I learned: Leaving things out is the hard design skill. The capstone keeps only what a small shop needs, and stock is the sum of movements, never a stored number.
- What was hard and how I got past it: Two bugs only showed up against real Postgres: an ORDER BY on a renamed column and a GROUP BY missing part of a key.
- What I will learn next on my own: Talk to a real shop owner and find out what I guessed wrong.
