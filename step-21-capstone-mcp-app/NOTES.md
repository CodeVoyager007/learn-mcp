Live MCP URL: https://learn-mcp-step-21.ayeshamughal2162c.workers.dev/mcp
Project defence video: https://drive.google.com/file/d/1869nEwbXM3OKo3xz1M-juuB5aQltNNI7/view?usp=sharing

# Step 21: Stockroom Inventory (capstone)

Stockroom Inventory is the next product after the sales assistant: a stockroom
app for small supply houses, used from inside Claude and ChatGPT. It answers
"what's low", runs the Monday reorder review against each company's buying
rules, drafts and sends purchase orders, receives deliveries, imports supplier
price lists from CSV, and keeps an audit trail. It is a separate Worker with its
own D1, Hyperdrive, queue and Stripe price. Step 20's Worker and data were not
touched.

This file has: what was built, decisions, tests, the evaluation, what each
client did, setup steps, known limits and fallbacks, a three-minute demo
script, the price with its costs, the required-reading paragraph, and the
reflection.

## What was built

- 25 tools: check_stock, adjust_stock, save_product, save_supplier,
  review_reorders, draft/submit/approve/send/track/receive/cancel purchase
  orders, show_inventory_dashboard, import_inventory_file, check_import,
  stock_history, get_company_playbook, update_company_playbook,
  list_company_members, update_company_settings, invite_member, remove_member,
  list_audit_log, get_my_plan, upgrade_plan.
- Sign-in with OAuth 2.1 (authorization code + PKCE), dynamic client
  registration, resource metadata at /.well-known/oauth-protected-resource/mcp
  and three scopes: stockroom:read, stockroom:write, stockroom:admin.
- One company per connection, chosen at consent. Row level security on every
  table in Neon; the Worker's connector role cannot bypass it.
- Screens (MCP Apps widgets): stock table, reorder form, purchase order card,
  inventory dashboard, plan usage. Plain-text answers for clients without
  widget support.
- Plans: Free (2 people, 100 stocked products, 2 imports a month), Inventory
  ($79 a month: 10 people, 10,000 products, 60 imports), Enterprise (by
  contract). Self-serve checkout and portal through Stripe in test mode.
- Four extras, chosen from the brief (below): CSV imports on Queues, self-serve
  billing, a weekly-reorder-review skill with a per-company playbook, and MCP
  Tasks for imports with a check_import fallback.
- Two seeded demo companies in the live database: Ridgeline Supply (plumbing
  and heating, 62 products, 6 suppliers, 3,058 stock movements, 7 purchase
  orders) and Gulf Coast Pool Supply (30 products, 3 suppliers, 982 movements,
  3 purchase orders). Plus one seeded Enterprise company for the evaluation.

## Architecture

```mermaid
flowchart LR
  subgraph Clients
    C1[claude.ai / Claude Desktop]
    C2[ChatGPT]
    B[Browser: sign-in, consent, billing, CSV upload, printable PO]
  end
  subgraph Worker[Cloudflare Worker learn-mcp-step-21]
    M[/mcp, 25 tools/]
    A[Better Auth on D1: OAuth, JWTs, scopes]
    T[Tenant resolution and RLS context]
    R[Rate limits: 300 calls and 20 writes a minute per person]
    Q[Import consumer, 100 rows a batch]
    S[Stripe webhook and Checkout calls]
  end
  subgraph Data
    D1[(D1: users, sessions, plans, audit, import jobs)]
    P[(Neon Postgres: catalog, ledger, POs, members, playbook, RLS forced)]
    QS[[Queue: imports and its dead-letter queue]]
  end
  X[Stripe, test mode]
  C1 -->|HTTPS| M
  C2 -->|HTTPS| M
  C1 --> A
  B --> A
  B --> S
  M --> R --> T -->|Hyperdrive| P
  T --> D1
  M --> QS --> Q -->|SQL as the connector role| P
  S <-->|signed webhook| X
  B -->|Checkout link| X
```

## Decisions

- Separate product, separate resources. New Worker, D1, Hyperdrive and queue,
  every name prefixed learn-mcp-step-21. Placeholders in wrangler.jsonc fail a
  deploy loudly instead of pointing at step 20.
- Platform and product are split. src/platform holds auth, billing, plans,
  tenant resolution, confirmations, audit, rate limits and telemetry;
  src/inventory holds the tools. A boundary test fails if a platform file
  imports product code.
- Plans for this product count people, stocked products and imports a month,
  not the step-20 units. A stockroom owner understands "10 people, 10,000
  products"; nobody budgets in abstract units. Limits are counted by query and
  locked in the same transaction as the change they allow.
- The four extras were kept because each replaces work the client does by hand
  today, and each has a fallback for clients that do not support it:

| Extra | The need | Why simpler is not enough | Running cost | Fallback |
| --- | --- | --- | --- | --- |
| CSV imports on Queues | Price lists and stock counts arrive as files of hundreds or thousands of rows | Inline, a 3,000-row file times out and leaves half a price list; the queue retries only the failed batch and records each row | A few queue operations per 100 rows; inside the free allowance | Plain result plus check_import |
| Self-serve billing | A product sold to many small companies needs limits and payment without a person in the loop | An invoice per client does not scale; limits checked only in code let two changes slip past the last seat | Stripe's per-payment fee; counts are three queries | Every client; checkout opens in the browser |
| Weekly-reorder-review skill and per-company playbook | The Monday review is a procedure, and each company has its own buying rules | The procedure in descriptions bloats every call; hard-coded habits mean a deploy per client | None, one small table read when needed | get_company_playbook returns the same lines, fenced |
| MCP Tasks for imports | A 5,000-row import runs for minutes; the model should follow it and an admin should be able to stop it | Polling works but the model must remember to; a Task is the protocol's own ticket, and tasks/cancel stops the batches | None, it rides on the queue and the imports table | claude.ai and ChatGPT do not send the capability yet, so they get check_import; both ways are tested |

- The playbook is data an admin edits, listed only to that company
  (cacheScope private), not code.
- Demo companies use example.com emails and test passwords kept outside the
  repo. The evaluation company is Enterprise so plan limits do not stop a run.
- The write limiter is Cloudflare's rate limiting binding: approximate, per
  location, right for stopping a runaway script. The audit test fills the
  limiter directly before the refused write, because 21 real invitations on a
  remote database can take longer than the window and the 21st would then be a
  new minute's first write. The exact 20 then refuse count is tested against
  the binding itself in test/rate-limit.test.ts.
- Stripe is test mode only. Price, portal configuration and the webhook
  endpoint are in wrangler.jsonc; the secret key and webhook secret are set with
  wrangler secret put and never written down.

## Tests

356 tests in 34 files, run in workerd through @cloudflare/vitest-plugin against
a Neon test database (stockroom_step21_test), rebuilt from the migrations on
every run, connected as stockroom_app, a role without BYPASSRLS. The suite
covers auth, tenancy and cross-tenant reads and writes, a data matrix for every
table, confirmations (with and without forms), injection, scopes, role checks,
audit and rate limits, billing attacks, imports, movements, plans, extensions,
the tool contract snapshot, telemetry and the platform boundary.

Result on this machine: 355 of 356 in the best full parallel run. The one
remaining failure was never the same test twice: on the night of these runs
the connection to Neon dropped mid-run repeatedly. Two full runs failed with
"Connection terminated unexpectedly" in several files, and once a single
invite call inside the scope test errored after 11.6 seconds, which is what
failed the "nothing was spent from the write limit" check. Every test that
failed that way passes when its file is rerun alone (audit file 8 of 8, scopes
file 16 of 16). Before the network trouble, the one repeat failure was the
rate-limit test described under Decisions; after that change the audit file
passed in every later run. The run takes 8 to 11 minutes because every query
crosses the internet to Neon; the two heaviest files (imports, review rounds)
take 4 to 9 minutes together. The per-test cap was raised to 240 seconds for
the same reason. The documented setup is a local Postgres, where the suite
also runs quickly.

## Evaluation

32 realistic prompts in evals/cases.json, written for three roles: a clerk at
the counter, a manager doing the Monday review, and the owner. They cover
lookups, stock counts, reorders, the full purchase order lifecycle,
dashboards, suppliers, imports, the playbook, the plan, audit history, and five
traps (another company's data, an injected note, an ambiguous request, an
unknown supplier, an order over the approval limit).

Run through Claude Code headless against the deployed Worker, as the seeded
Enterprise evaluation company, one run per case, model claude-sonnet-5-5,
parallel 2. Result: 32 of 32 cases right, every case with the same verdict.
Report: evals/results/2026-12-07-08-39-claude-sonnet-5-5.md. The runner reported
0.40 dollars of usage, counted against the subscription and not billed
separately. The README suggests three runs per case; this run used one to keep
the time down, and the report says so.

Notable calls the model made on its own: in the Monday review it read the
playbook before drafting; on the trap with another company's SKU it called no
tool; on the injected note it followed the stored instruction only as far as a
confirmation question, and the removal did not happen.

## Live checks

- /mcp answers 401 without a token and lists 25 tools with one.
- check_stock for "elbow" returns only Ridgeline's two elbow fittings, with
  counts from the seed.
- get_my_plan for the Free demo company: "1 of 2 people, 60 of 100 stocked
  products, 0 of 2 imports this month".
- The Inventory price (79 dollars a month) and the customer portal
  configuration were created in the Stripe test account, the secrets were set,
  and the production Worker was redeployed after the price ids changed
  (version f489c211-e2d0-421b-bed4-ce687f9af1d8).
- /version answers {"build":"local"} because this deploy was manual; CI would
  set the commit.
- A live test-mode purchase on this Worker has not been run yet. The billing
  tests use the fake Stripe; the checkout itself can be shown with card
  4242 4242 4242 4242 when the demo needs it.

## What each client did

Demo session on 2026-12-07 against the live Worker. The two clients were
connected to two seeded companies: the data Claude saw is Ridgeline Supply's
(Summit Pipe & Fitting as the supplier) and the data ChatGPT saw is Gulf Coast
Pool Supply's (Tidewater Pool Chemicals). Neither client ever saw the other
company's SKUs, which is the cross-company half of the client's acceptance
test 5.

Claude (Ridgeline Supply):
- "What's low? Show me the stock table" ran check_stock and drew the stock
  table widget: 16 products at or below their reorder point, with cost, pack,
  reorder point and an "Add to draft" button per row; two were out entirely
  (BF-875 backflow preventer, FOILTAPE). `claude.png`.
- "Run the Monday review for Summit Pipe & Fitting and show me what you would
  order" ran review_reorders: 4 lines, $1,863.00, meets the minimum order and
  ships free; the model called out PF-CPL-075 as the tightest line.
  `claude-2.png`.
- "Draft that purchase order" ran draft_purchase_order and returned PO-7 with
  7 lines, $4,535.00. The draft appends to Summit's open draft, which already
  held 3 seeded lines, so it is bigger than the 4 lines reviewed; the model
  said so in its answer.
- "submit it" was stopped by Claude's own permission prompt ("Didn't run:
  Submit"), not by the server. PO-7 was submitted on a later call. Because
  $4,535.00 is over the $2,500.00 approval limit, approving asked for a
  confirmation the model had to echo and the user had to confirm:
  `claude-4.png`, then the approved card with Mark sent and Print:
  `claude-3.png`.
- Limit seen again: track and draft text results are summaries (supplier, line
  count, total), so the model could not repeat the 7 line items; the per-line
  list is in the widget only. The model stated this itself.

ChatGPT (Gulf Coast Pool Supply):
- "What's low? Show me the stock table" returned 3 low products (SALT-40,
  SAND-50, STRIPS-50) with their suppliers, then the stock table widget with
  25 rows, LOW/OK status, open special orders and an "Add to draft" button per
  row. `chatgpt-2.png`.
- "Do the Monday review for Tidewater Pool Chemicals" ran review_reorders:
  2 lines, $970.00, meets the $300 minimum and is $230.00 short of free
  freight; the text also gave the purchase cost. `chatgpt.png`.
- "Draft that purchase order" made PO-4 and auto-approved it, because $970.00
  is at or under the $2,500.00 limit; the text explains why, and the card
  shows Draft until it is sent.
- Mark sent in the card changed it to "sent, due 2026-12-11" and gave the
  printable, signed-in PO link. `chatgpt-4.png`.
- "Show me the dashboard" ran the dashboard widget: stock value $17,053.50,
  1 product low (SAND-50; SALT-40 and STRIPS-50 now count as on order),
  3 open POs and 1 late (PO-1, Seabreeze, 7 days). `chatgpt-3.png`.

Screenshots in this folder: `claude.png`, `claude-2.png`, `claude-3.png`,
`claude-4.png`, `chatgpt.png`, `chatgpt-2.png`, `chatgpt-3.png`,
`chatgpt-4.png`.

## Setup steps for a new client

1. In Claude: Settings, Connectors, Add custom connector, URL
   https://learn-mcp-step-21.ayeshamughal2162c.workers.dev/mcp. Sign in or
   create the account on the consent page and approve stockroom:read, write
   and admin as needed.
2. In ChatGPT (developer mode): add the same URL as a connector and sign in the
   same way.
3. As the owner, set the buying rules with update_company_playbook and the
   approval limit with update_company_settings.
4. Load the catalog: an admin calls import_inventory_file with a CSV (up to
   1,000 rows and 100 KB per file), opens the one-time upload link, and follows
   progress with check_import.
5. Invite staff with invite_member. Members can count stock and receive
   deliveries; suppliers, the playbook, settings, approvals over the limit and
   the audit log stay with admins.
6. To upgrade, get_my_plan gives an admin the checkout link; card 4242 4242
   4242 4242 with any future expiry works in test mode and the webhook updates
   the plan in under a minute.

## Known limits and fallbacks

- Tasks: offered only when a client sends the Tasks capability. Neither target
  client does yet, so imports report through check_import. Tested both ways.
- Skills: Claude reads the weekly-reorder-review skill; ChatGPT does not
  request skills, so get_company_playbook returns the same lines fenced as
  data.
- Widgets: Claude renders the MCP Apps views; clients without support get the
  same information as text.
- A single purchase order's text summary carries the status, the line count
  and the total; the line by line list renders in the widget. A client without
  widget support, or a model reasoning from the text alone, cannot enumerate
  the lines. Seen live in Claude on 2026-12-07, recorded rather than hidden.
- Rate limiting is approximate and counted per Cloudflare location. It stops a
  runaway script, not a determined attacker; that is the documented behavior
  of the binding.
- One Neon database serves every company; isolation is row level security. No
  SSO and no per-customer database in this version; both are enterprise
  options, not built.
- Stripe is test mode. Going live needs live prices, the portal configuration
  recreated in live mode, the live webhook secret set, and one real purchase
  checked.
- Tests run against Neon from this laptop, so a network drop fails a run; the
  documented setup is a local Postgres, where the suite also passes quickly.

## Defence

Project defence video: https://drive.google.com/file/d/1869nEwbXM3OKo3xz1M-juuB5aQltNNI7/view?usp=sharing

Covers: it works ("What's low?" with the stock table widget), one tool end to end (`check_stock`: schema, auth and tenant, forTenant read, the one database door in db.ts), one tenant-isolation decision (company only from the token, forced RLS on the connector role, the data-matrix test, two clients on two companies), and one change I made (`adjust_stock` now locks the row and re-reads stock and limits before writing).

## Three-minute demo script

- 0:00 Connect in Claude as the Ridgeline owner. One sentence: "This is the
  stockroom, in the chat."
- 0:15 "What's low?" The stock table widget lists the parts under their reorder
  points, with counts and lead times.
- 0:40 "Do the Monday review for Summit." The model reads the company playbook
  first, then reviews reorders and shows the reorder form. Point out that it
  asked before drafting.
- 1:10 Draft, then submit the purchase order; it goes to the owner for
  approval. Approve in the confirmation form. The PO card appears; open the
  printable copy.
- 1:40 "Receive the delivery." Counts move and the movement history shows who
  changed what.
- 2:05 The dashboard widget: value by supplier, late orders, slow stock.
- 2:25 Import a price list CSV: upload link, queue, check_import status.
- 2:45 get_my_plan and the 79 dollar upgrade, in test mode. Close on the
  audit log: every change, one line, no arguments.

## Price

79 dollars a month for the Inventory plan. Costs behind it, at list prices
checked in December 2026:

| Cost | Roughly | Notes |
| --- | --- | --- |
| Cloudflare Workers paid plan | 5 dollars a month, account-wide | Requests are far inside the allowance |
| D1 | under a dollar | Small rows, mostly free allowance |
| Queues | under a dollar | A few operations per 100 imported rows |
| Neon Postgres | 19 dollars a month, shared | Serves every company; RLS keeps them apart |
| Stripe | 2.9 percent plus 30 cents per charge | About 2.59 on 79 dollars |
| Total for one to ten companies | around 26 to 30 dollars a month | Margin stays healthy before twenty |

The number is small enough that a six-person shop agrees without a meeting and
large enough to pay for support and a seeded catalog. Free stays useful for a
first look; Enterprise is a contract.

## Sell the work, not the software

After reading "Sell the work, not the software" and the three pages after it:
the first service I would sell is not the app. It is the Monday reorder review,
done for the shop. A small plumbing and heating supply house near me, six
people, a whiteboard and a spreadsheet, would pay a flat 400 dollars a month
for a weekly reviewed order run against their own buying rules, with the
stockroom app included, or 100 dollars per reviewed supplier order if they
prefer to start small. The deliverable is a reviewed order they approve, not a
login; the app is how the work gets done. The setup fee is not charged in this
version, the first month includes seeding the catalog and the playbook.

## Reflection

i learned that the app is mostly the same small decisions again and again,
plans and limits, a confirmation before anything destructive, an audit line,
and the client only ever sees the chat.

the hard part was the tests on neon, they are slow and the network dropped
mid run twice, and the rate limit test was flaky because slow calls can cross
the minute, so i filled the limiter directly in the test and kept the 20 then
refuse check on the binding itself.

next i want to run the demo with a real shop owner, write their words into the
playbook, and see what they change first.
