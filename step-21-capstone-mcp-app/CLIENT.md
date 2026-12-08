# CLIENT.md: Ridgeline Supply

Ridgeline Supply is the demo client: a small plumbing and heating supply house
with six people, 62 stocked parts, six suppliers and about three thousand stock
movements a year. The company in the app is seeded from that picture. The demo
session is played by the repo owner, in Claude and in ChatGPT, against the live
Worker. Where a result says "Not run" or "Partly run", the rest is waiting for a
later session, and the result will be marked here, not invented.

## Discovery notes (30-minute interview)

What they use today:
- A spreadsheet per supplier and a whiteboard for "order on Monday".
- Deliveries arrive with a paper note; someone types the counts in at the end
  of the day, sometimes the next day.
- Reorder points live in one person's head. When they are on holiday, the shop
  over-orders the same three parts and runs out of the ones that matter.
- The owner approves anything over a few hundred dollars by phone or text.

What they said they want:
- "Ask it what is low" and get a straight list from their own numbers.
- The Monday review to follow their rules: which supplier for which brand,
  never order something already on a late PO.
- A double check before anything goes to a supplier. Their words: "nothing
  leaves this shop without my yes".
- Staff can count and receive; only the owner changes suppliers, buying rules
  and prices.
- Proof of who changed a count, in case two people disagree.

What they do not want:
- Another dashboard to babysit. They work in the chat they already have open.
- Moving their accounts software. That stays where it is.

Budget: they already pay for a spreadsheet tool and a card reader; they expect
this to cost less than a part-time afternoon of someone's week.

## Proposal (one page)

Scope, in:
- Stockroom Inventory as a remote MCP app for Claude and ChatGPT: check stock,
  adjust counts with a reason, save products and suppliers, review reorders
  against the company playbook, draft, submit, approve, send, receive and track
  purchase orders, a dashboard, CSV imports of price lists and stock counts,
  a stock movement history, and the company settings and member admin.
- Sign-in with their email, one company per account, row level security.
- Seeded with their catalog and their buying rules.

Out of scope:
- Accounting or till integration, EDI with suppliers, barcode hardware, payroll.
- A separate database per customer and single sign-on. Both are on the table
  for an enterprise contract, not for the first version.

How it runs:
- Free plan: 2 people, 100 stocked products, 2 imports a month.
- Inventory plan: $79 a month, 10 people, 10,000 products, 60 imports.
- Enterprise: by contract, 500 people, 200,000 products, 2,000 imports.

## Price and the costs behind it

$79 a month for the Inventory plan. The costs at Ridgeline's size, at list
prices (checked December 2026, and Stripe is in test mode in this repo):

| Cost | Roughly | Notes |
| --- | --- | --- |
| Cloudflare Workers paid plan | $5 a month, account-wide | One Worker; requests are far inside the included allowance |
| D1 (sign-in and audit) | under $1 | Small rows; free allowance covers most months |
| Queues (imports) | under $1 | A few operations per 100 rows |
| Neon Postgres | $19 a month for the shared database | Serves every company on the plan; RLS keeps them apart |
| Stripe | 2.9% + 30 cents per card charge | About $2.59 on $79 |
| Total at one to ten customers | around $26 to $30 a month, shared | Margin stays healthy well before twenty companies |

The price is deliberately small enough that a six-person shop says yes without
a meeting, and big enough that support and a seeded catalog are paid for. A
one-time onboarding fee is not charged in this version; the catalog import and
playbook setup are part of the first month.

## Demo notes (live session)

Session: 2026-12-07, live Worker at
`https://learn-mcp-step-21.ayeshamughal2162c.workers.dev/mcp`. Claude was
connected to the Ridgeline Supply catalog as `step21-ridgeline@example.com`;
ChatGPT was connected to the seeded Gulf Coast Pool Supply catalog through the
same connector. Played by the repo owner.

Claude:
- "What's low? Show me the stock table" gave the 16 products at or below
  reorder point and drew the stock table (`claude.png`).
- "Run the Monday review for Summit Pipe & Fitting" gave 4 lines, $1,863.00,
  meeting the minimum order and shipping free (`claude-2.png`).
- Drafting made PO-7 at $4,535.00 because it appended to Summit's open draft.
  Claude's own permission prompt stopped "submit it"; the order was submitted
  on a later call. Approval needed the confirmation form because the total is
  over $2,500 (`claude-4.png`), then PO-7 showed approved (`claude-3.png`).

ChatGPT:
- "What's low? Show me the stock table" gave 3 low products and the stock
  table (`chatgpt-2.png`).
- "Do the Monday review for Tidewater Pool Chemicals" gave 2 lines, $970.00,
  meeting the minimum, $230.00 short of free freight (`chatgpt.png`).
- "Draft that purchase order" made PO-4 and auto-approved it under the limit;
  Mark sent produced a due date and a printable link (`chatgpt-4.png`).
- The dashboard showed $17,053.50 stock value, 1 low product, 3 open POs and
  1 late (`chatgpt-3.png`).

What both showed: the screen follows the question, and the plain text answer is
a summary. In Claude the model could not repeat the 7 PO lines from the text
and said so; the lines are in the widget. Recorded in NOTES.md as a known
limit.

## Five acceptance tests, in the client's words

| # | The client says | How they try it | Result |
| --- | --- | --- | --- |
| 1 | "Ask it what is low and it answers from my own counts, not a guess." | "What's low?" then compare the condenser fan motor 1/4 hp 1075 rpm with the spreadsheet | Partly run: both clients answered from their own seeded counts and drew the stock table (Claude 16 under, ChatGPT 3 low); the named condenser fan motor comparison was not run |
| 2 | "My buying rules come up before it drafts anything for Monday." | "Do the Monday review for Summit" | Passed: Claude, Summit review, 4 lines, $1,863.00, meets the minimum and ships free; ChatGPT, Tidewater review, 2 lines, $970.00, meets the minimum |
| 3 | "Nothing goes to a supplier without my yes, and the yes needs the code it gives me." | Draft, submit, then approve as the owner | Passed: Claude, PO-7 at $4,535.00 went to approval and the confirmation form was required before it was approved; ChatGPT, PO-4 at $970.00 was auto-approved under the $2,500.00 limit by design, so no code was asked |
| 4 | "My staff can count and receive, but they cannot touch suppliers or approve over the limit." | Sign in as a staff member and try both | Not run: needs a member account; the server-side role checks are covered by the test suite |
| 5 | "I can see who changed a count, and no other shop's data ever appears." | Ask the stock history for the fan motor; then sign in as the other company and ask for a Ridgeline SKU | Partly run: the stock history was not asked; the cross-company half held, Claude saw only Ridgeline SKUs and ChatGPT only Gulf Coast SKUs on the same Worker |
