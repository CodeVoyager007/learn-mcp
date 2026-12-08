Production MCP URL: https://learn-mcp-step-20.ayeshamughal2162c.workers.dev/mcp

# Step 20 notes: billing and distribution

Worker `learn-mcp-step-20`, Cloudflare account C, live version
`f887ed94-eb44-436d-bfa9-c08dce170e23` (deployed 6 December 2026). `/mcp`
answers 401 without a token and points at this Worker's own metadata; the
protected-resource document names the `/mcp` resource and the `/api/auth`
authorization server.

## What was built

- **Plans as code** (`src/plans.ts`): Free (200 units, 1 report a month), Pro
  ($29, 3,000, 10) and Team ($99, 15,000, 50), plus an Enterprise tier set by
  hand (100,000, 500). Stripe only says which paid plan a company bought.
- **Usage in units, not calls**: `start_sales_report` 20, `add_policy_document`
  5, `search_sales_policy` and `find_products` 2, `bulk_import_orders` 1 per 50
  CSV rows, everything else 1. Six tools are free, including `get_my_plan`,
  `upgrade_plan` and the status polls.
- **A meter per company** (`src/usage.ts`): one `CompanyUsage` Durable Object
  per company, named `org:<orgId>`, so usage is counted and limited per company
  and one company's traffic can never move another's counter. Charges are
  serialized inside the object, so concurrent calls are counted one at a time.
  The period is the UTC calendar month.
- **A check on every tool call** (`src/tools/meter.ts` wraps the tool set):
  the plan and the month's usage are read at the start of each call; an
  over-limit call is refused with the numbers, the reset date and an upgrade
  link. A call that would use at least 10% of the month's units asks first
  with a form-mode elicitation that states the cost.
- **`get_my_plan` and `upgrade_plan`** (`src/tools/billing.ts`): the plan
  widget shows plan, units used, reports used and an "opens in your browser"
  billing link. `upgrade_plan` answers with a URL-mode elicitation to Stripe
  Checkout when the client supports it, and with the plain link when it does
  not (the README's fallback). No widget ever holds a checkout.
- **Checkout created on the server**: `/api/billing/checkout` takes a plan,
  refuses anyone who is not the company's owner or admin, creates the Stripe
  Checkout session for the signed-in company and records the session ID
  against that company in D1 (`billing_checkouts`).
- **Webhook** (`src/billing-routes.ts`): `/api/stripe/webhook` verifies the
  Stripe signature, finds the company only through the stored session row
  (never metadata or anything the client sent), sets the tenant with the step 6
  helper, and changes the plan. Each event ID is stored so a repeat is
  processed once, and an event older than the plan change already applied is
  ignored. Unknown event types answer 200.
- **`BILLING_UPSELL` switch**: `"on"` here. `"off"` keeps every plan check and
  limit but drops plan promotion and upgrade links, for a ChatGPT listing,
  whose guidelines forbid upsells.
- **`DISTRIBUTION.md`**: directory checklists for Claude and ChatGPT, the test
  account plan, privacy policy and terms drafts, and the missing items.

## Decisions

- **Charge for work, not for messages**: a report costs a Workflow, a search
  costs an embedding, a list costs one small query. Units keep the pricing
  honest against Cloudflare and Neon costs.
- **The server decides, not the model or the screen**: the check sits in the
  tool wrapper, so a client cannot skip it, and the widget only displays what
  `get_my_plan` returns.
- **Payment stays outside the chat**: the model can ask the server for a
  Checkout link, but card details are entered on Stripe's page. The plan
  changes only when the webhook says so.
- **One company, one meter**: naming the Durable Object from the company ID
  makes isolation structural, not a query filter someone can forget.
- **Elicitation first, link fallback second**: Claude Desktop timed out the
  URL-mode elicitation, so the link fallback is what actually carried the
  upgrade there. The server keeps both.
- **Test mode only**: every Stripe key in this build is a test key, held as a
  Wrangler secret and in `.dev.vars` (git-ignored). No key or webhook secret is
  in the repo.

## Tests (6 December 2026)

The suite needs Postgres. It ran against two Neon `_test` databases on the
step 20 endpoints, rebuilt by `test/global-setup.ts`, as the real
`stockroom_app` connector role (NOBYPASSRLS). `npm test` cannot spawn `npx` on
this Windows machine, so Vitest ran directly, as in step 19.

`test/billing.test.ts`, `test/billing-attacks.test.ts` and `test/usage.test.ts`:
3 files, 44 tests, 44 passed, 279.5 s. No network drops; each file rebuilt its
schema before running.

What they prove, matching the README's list:

- A member who is not owner or admin is refused when trying to upgrade.
- A Checkout session recorded against company A cannot change company B's
  plan, even when the payload names B.
- The same event delivered twice changes the plan once.
- An older event arriving after a newer one does not undo it.
- Twenty tool calls at once cannot pass the usage limit; the Durable Object
  counts them one at a time.
- A cancellation while a report or import is queued stops the work at its next
  run-time check.
- Usage is per company: time spent in one company leaves the other's counter
  untouched, and `get_my_plan` reports each company's own plan and numbers.

## Live test-mode purchases

Two companies bought Pro with test card `4242 4242 4242 4242` on Stripe's
Sandbox page. The first Checkout attempt failed with "No such price": the live
Worker still held price IDs that belonged to a different Stripe account. The
fix was running `scripts/stripe-setup.ts` in account `acct_1QjI6IKvKPK96hsC`
and redeploying (version above). Checkout opened after that.

- **Company 1**, `step20-demo@example.com` (`pdJFQjJ9pWJcvtjmmM0kpc6vGLv9Dj6C`),
  the seeded demo bookstore (170 orders, products, policies embedded). Its 199
  units were spent on purpose so the demo could hit the limit; the 200th call
  was the over-limit one. It upgraded to Pro and `get_my_plan` now shows 200 of
  3,000.
- **Company 2**, `step20-second@example.com`
  (`OH05dU3qmM0NwcSOfCDrLZZyxe6zcack`), a separate company created for
  ChatGPT. It reached 200 of 200 too, was refused, upgraded and now shows Pro,
  200 of 3,000. Company 1's units never appeared in its counter.
- **Cross-company check**: the Gmail account
  `ayeshamughal2162009@gmail.com` (its own company, `DIIr0kl0...`) opened
  Company 1's billing link and was refused: "This link is for a company that
  ayeshamughal2162009@gmail.com doesn't belong to."
- **Stripe events**: `stripe_events` holds four rows, `subscription.created` and
  `checkout.session.completed` for each purchase, each processed once.

## What each client did

- **Claude Desktop** (signed in as Company 1, `claude.png`): with the Free
  limit reached, `get_my_plan` showed Free, 200 of 200 units and the "Plans and
  billing" button. The over-limit order call was answered by the server with a
  URL-mode elicitation, which Claude Desktop timed out; the client displayed
  "Failed" instead of the refusal text. The upgrade then went through the
  billing page and the link fallback, and the second panel of `claude.png`
  shows `get_my_plan` after the test upgrade: Pro, 200 of 3,000, 0 of 10
  reports. Claude badges the connector's tools "Unverified"; that is its label
  for a custom connector.
- **ChatGPT** (signed in as Company 2, `chatgpt.png`): "Show me the latest 5
  orders." was refused with "Monthly limit reached", Usage 200 / 200 units,
  Plan Free, resets 1 January 2027, and a link to the billing page. After the
  test upgrade, `get_my_plan` showed Pro, 200 of 3,000 and the active plan card.
- **Extras**: `cross-company-billing.png` is the wrong-company refusal above,
  with the billing URL for Company 1 visible. `checkout-test-mode.png` is
  Stripe Checkout in Sandbox mode for Stockroom Pro, card form ready for the
  test card.

## Honest notes

- The 199 units on Company 1 were spent on purpose, with repeated small tool
  calls, so the limit demo would be real rather than staged. Company 2 was
  spent the same way.
- Claude Desktop cannot show the server's refusal text for a URL-mode
  elicitation it does not support; it shows "Failed". The refusal is real and
  ChatGPT renders it in full. The upgrade in Claude went through the billing
  link from `get_my_plan`.
- This build has no email verification; the test companies use `example.com`
  addresses.
- The repository is local only. Nothing has been pushed, the step 17 and 18
  GitHub Actions workflows have never run, and no tag exists.
- `npm run deploy` in this step still targets staging, whose ids are
  placeholders, so deployment used `npm run deploy:production` (build, then
  `wrangler deploy`) against the account C credentials.
- There is no custom domain; the live URL is the `workers.dev` address.
  Reviewer accounts, logo, descriptions and a demo video are still open in
  `DISTRIBUTION.md`; the two test-mode companies above can become the reviewer
  accounts.
- The Stripe dashboard's own webhook endpoint is
  `https://learn-mcp-step-20.ayeshamughal2162c.workers.dev/api/stripe/webhook`,
  subscribed to checkout and subscription events; its signing secret lives in
  Wrangler secrets and `.dev.vars`, never in the repo.

## Reflection

- i learned that the server is the one that checks the plan and counts the units on every call, and payment always happens on stripe outside the chat.
- the hard part was stripe saying no such price and claude showing failed instead of the limit message, we got past it by redeploying with the new price ids and using the billing link.
- next i want to learn step 21 and build the full app on my own without asking for every single step.
