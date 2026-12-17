Live server: https://learn-mcp-step-20.ayeshamughal2162c.workers.dev/mcp

# Step 20: Billing and distribution

Practice: 1 D, 2 B, 3 A, 4 C, 5 B, 6 A, 7 C, 8 D, 9 D, 10 A (score 10/10)

## Plan design

The cost that grows with use is one tool call: a Worker request, a Durable Object call and a short Neon transaction through Hyperdrive. So the plans count **units**, where one call is one unit, and the heavy jobs cost more:

| Plan | Price | Units a month | Meant for |
|---|---|---|---|
| Free | $0 | 300 | Trying Stockroom |
| Pro | $19 a month | 5,000 | One busy shop |
| Team | $79 a month | 25,000 | A sales team |

- A yearly sales report: 50 units per year covered (it reads every order in pages and keeps a Workflow alive).
- A bulk import: 1 unit per 10 rows (one order written per row).
- Every other call: 1 unit. `get_my_plan` and `upgrade_plan` never count, so a company at its limit can always see its plan and upgrade.
- Usage resets on the first day of each month (UTC).
- An action that uses 10% or more of the monthly units asks first (on Free, a yearly report: 50 of 300).

The plans live in Neon (`billing_plans`, migration 0018). `src/plans.ts` keeps the same three rows for the public `/billing` page, and a test checks that they match.

## Where each check happens

| Question | Where it's answered |
|---|---|
| Which plan is this company on? | Neon, `company_billing` in the shared database, read on every call |
| How many units has it used? | The company's `CompanyUsage` Durable Object, named `org:<orgId>`, one call at a time |
| May this call run? | The tool guard (`src/tool-guard.ts`) runs the meter (`src/billing-tools.ts`) before every tool, so no tool can skip it |
| Who pays, and how? | Stripe Checkout, on Stripe's page, never in the chat or a widget |
| When does the plan change? | Only when Stripe's signed webhook (`POST /stripe/webhook`) says the payment went through |

## What changed

- **Migration 0018**: `billing_plans`, `company_billing`, `checkout_sessions`, `stripe_events`, all with forced row-level security. The webhook arrives with no signed-in user, so it finds the company through one narrow lookup: a select-only policy that shows the one session row whose id matches the signed event, and nothing else. `tool_audit` gets an `over_limit` outcome.
- **Usage meter**: `src/company-usage.ts` (Durable Object) and the meter in `src/billing-tools.ts`. A call that only asks the user (input required) or returns an error gets its units back, so a two-round confirmation is charged once.
- **Stripe**: `src/stripe.ts` creates Checkout sessions over Stripe's REST API and checks webhook signatures; a live key is refused before any call. `src/stripe-webhook.ts` handles `checkout.session.completed`, `customer.subscription.updated` and `customer.subscription.deleted`.
- **Tools**: `get_my_plan` (widget `plan-usage`: plan, usage meter, plans list, a link that opens outside the chat) and `upgrade_plan` (owners and admins; URL-mode elicitation to Stripe Checkout, or a plain link).
- **Cost confirmation**: `generate_sales_report` and `start_sales_report` ask with a form (or the two-call fallback) when the report is 10% or more of the plan, stating the units and the share.
- **Cancellation stops queued work**: imports and report runs remember the plan they started on (`startedOnPlan`), and the import consumer and the report Workflow check it at run time.
- **Pages**: `/billing` (plans, no checkout) and `/billing/done` (after paying; changes nothing).
- **ChatGPT listing**: `UPGRADE_LINKS: "hide"` keeps every limit but drops upgrade links and the upgrade tool (`DISTRIBUTION.md`, section 7).
- `npm run stripe:setup` creates the two prices in Stripe test mode and prints their ids.

## Billing attack tests

`test/billing.test.ts` (20 tests):

| Attack | Result |
|---|---|
| A member who isn't an owner or admin tries to upgrade | Refused (403), no Checkout session created |
| A webhook for company A's session names company B in its metadata | Only A changes, to the plan A's session was recorded for |
| The same event delivered twice, at the same moment | Applied once, the other copy is "duplicate"; `plan_changes` is 1 |
| An older event arrives after a newer one | Recorded as "older_than_applied"; the newer change stands |
| Twenty tool calls at once with 5 units left | Exactly 5 run, 15 are refused, usage ends at the limit |
| The subscription is cancelled while an import is queued | The import stops at its run-time check, no orders written |

Also: unsigned, wrongly signed, stale and live-mode webhooks are refused; the URL-mode upgrade flow, the link fallback and a forged state; the limit message with its link while `get_my_plan` still works; each company's usage counted on its own; cost confirmation stating the share.

## Distribution

`DISTRIBUTION.md`: public listing or custom connector, the Claude directory checklist with Stockroom's status for each item, a reviewer test account plan, privacy policy and terms drafts, the screenshots each directory needs, the ChatGPT setting, and what's still missing before a real submission.

## Tests

`npm test`: 319 of 319 passed in 24 files locally.

Tenant tests against the real databases (`tests/tenancy`): 43 of 43 passed on the first try.

## Screenshots

- `claude.png`: `get_my_plan` on Pro after the test upgrade: 257 of 5,000 units used.
- `chatgpt.png`: Pro confirmed, 4,743 units left.
- `screenshots/`: in ChatGPT, the Free plan and a yearly report refused at the limit (255 of 300 used, 50 needed).
- `screenshots/claude-limit-reached.png`: in Claude, on a Free plan company, the sixth yearly report is refused at the limit (251 of 300 used, 50 needed).
- In the ChatGPT pictures I blacked out my sidebar and any email addresses.

## Problems I hit

- **A regex leaked into my tool schema.** A Zod `.regex` with `\p{Cc}` in `src/playbook.ts` was published in the tool's JSON Schema, which some clients can reject. I replaced it with `.refine`, which runs only on my server. I learned that the schema a client sees has to stay simple.
- **Hyperdrive limit.** A free Cloudflare account allows 10 Hyperdrive configs and mine was full, so I could not create new ones for the rebuild. I wiped my original step 20 database and Hyperdrive config and set them up fresh for this step only. Each step still has its own sign-in database and Hyperdrive config (see `wrangler.jsonc`), and nothing is shared with another step. I did not deploy a staging copy. I learned to plan around account limits early.
- **Step 20 would not respond in Claude.** After I signed in with my second account, claude.ai showed the server as not responding. That company had no row in the `tenants` table. The row was restored and the server answers. I learned that signing up is not enough, the company also needs its tenant record.
- **Stripe webhook had an extra `/api`.** The endpoint URL in Stripe was wrong, so the plan did not change. I fixed the URL, resent the event, got 200 OK, and ChatGPT then showed Pro. I learned to check the exact webhook path first.

## Reflection

- What I learned: A plan limit only holds if one place counts. One Durable Object per company let exactly 5 of 20 calls through when 5 units were left.
- What was hard and how I got past it: The Stripe webhook has no signed-in user, so row-level security hid its own row. A narrow read-only policy fixed it without weakening anything else.
- What I will learn next on my own: What live billing needs beyond test mode: refunds, failed payments and receipts.
