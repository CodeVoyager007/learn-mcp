# Distribution: directory checklist and submission materials

This file prepares the listing; nothing has been submitted.

## Plans, as shipped (src/plans.ts)

| Plan | Price | Units / month | Year-end reports / month |
| --- | --- | --- | --- |
| Free | $0 | 200 | 1 |
| Pro | $29 | 3,000 | 10 |
| Team | $99 | 15,000 | 50 |
| Enterprise | by contract (set by hand) | 100,000 | 500 |

Tools are priced in **units**, not calls: `start_sales_report` 20,
`add_policy_document` 5, `search_sales_policy` and `find_products` 2,
`bulk_import_orders` 1 per 50 CSV rows, everything else 1. Six tools are free:
`get_my_plan`, `upgrade_plan`, `get_report_status`, `get_import_status`,
`get_dashboard_panel`, `list_my_companies`. The month is the UTC calendar
month; a call that uses at least 10% of the month asks for confirmation first.

## Claude directory checklist

- [x] Remote MCP server with OAuth 2.1 (authorization code + PKCE), dynamic
      client registration, resource metadata at
      `/.well-known/oauth-protected-resource/mcp`.
- [x] Scopes explained on the consent page: `stockroom:read`,
      `stockroom:write`, `stockroom:admin`.
- [x] Clear tool names, descriptions and annotations (read-only hints; the
      contract test pins descriptions so a silent reword fails CI).
- [x] Privacy policy (draft below) linked from the connector page.
- [x] Terms of use (draft below).
- [x] Support contact: the account's email in the Cloudflare/Stripe settings.
- [ ] Custom domain (e.g. `mcp.<domain>`) with a valid TLS certificate.
      **Missing**: no domain is attached yet; the live URL is the
      `workers.dev` address.
- [ ] Logo (512×512 PNG) and a short description (≤ 200 characters).
      **Missing**: needs the design pass.
- [ ] Demo video (60–90 s) of a real session: sign-in → order → report
      approved → limit and upgrade.
- [x] Billing outside the chat: Stripe Checkout opened by URL-mode
      elicitation or a link; card details never pass through the model.
- [x] Test-mode Stripe only in this repo; a live key is never committed.

## ChatGPT plugin / connector checklist

- [x] Remote MCP server reachable over HTTPS with OAuth; no API key in
      headers.
- [x] `search`/`fetch`-style behaviour is covered by tools; no unbounded
      output (lists are paginated, imports capped at 1,000 rows / 100 KB).
- [x] Tool results are plain text or MCP Apps widgets, never raw HTML.
- [x] **No plan promotion in the listing build**: set `"BILLING_UPSELL":
      "off"` (wrangler var) so the server keeps plan limits but drops upgrade
      links and checkout, per OpenAI's plugin guidelines (5.1). This is a
      deploy-time switch, not a code fork.
- [x] Privacy policy and terms (below).
- [ ] Domain verification record and listing logo. **Missing** (same custom
      domain gap as above).
- [ ] Reviewer test account: see below.

## Reviewer test account plan

The deployed Worker already has two working test-mode companies that can be
renamed and repurposed for reviewers: `step20-demo@example.com` (seeded demo
bookstore, on Pro after a test purchase) and `step20-second@example.com` (the
isolation company used in ChatGPT). Their passwords live outside the repo and
would be handed over only in the submission form.

- [ ] A dedicated company, `Stockroom Review`, in the shared Neon database,
      seeded with the demo sales and the alpha policies.
- [ ] Two accounts: `reviewer-admin@<domain>` (admin) and
      `reviewer-member@<domain>` (member), both with a strong random password
      stored in the submission form only (never in the repo).
- [ ] A second company, `Reviewer Other`, to prove isolation (its admin sees
      nothing of `Stockroom Review`).
- [ ] Stripe test-mode instructions: use card `4242 4242 4242 4242`, any
      future expiry; the webhook updates the plan in under a minute.
- [ ] A short script: (1) connect, (2) `create_order`, (3) `start_sales_report`
      as admin, (4) `approve_report`, (5) `get_my_plan`, (6) reach the free
      limit with repeated drafts, (7) upgrade in test mode.

## Screenshots the directories need

1. The connector consent page showing the three scopes.
2. A tool call answered in the client (orders list).
3. A widget (dashboard or plan card) rendered inline.
4. An approval form (type the email to remove a member).
5. A plan limit reached, with the upgrade path.
6. `get_my_plan` after a test-mode upgrade.

Captured in this folder: `claude.png` (Free 200 of 200, then Pro 200 of 3,000
after a test-mode upgrade), `chatgpt.png` (Monthly limit reached, then Pro),
`cross-company-billing.png` (another company's billing link refused) and
`checkout-test-mode.png` (Stripe Checkout in Sandbox mode). The consent page,
tool call, widget and approval form shots live in the earlier step folders and
need a fresh pass before a real submission.

Crop emails, tokens and anything private before submitting.

## Privacy policy (draft)

> Stockroom stores the sales data you enter (orders, customers, products,
> policies) in a Postgres database dedicated to your company, and account data
> (name, email, company membership, OAuth client grants, audit log) in
> Cloudflare D1. Data is used only to answer your requests in the connected
> assistant. We do not sell data. Sub-processors: Cloudflare (Workers, D1,
> Queues, Workflows, Durable Objects, Workers AI) and Neon (Postgres), and
> Stripe for payments. You can request export or deletion of your company's
> data at the support address. Logs keep tool names, outcomes and timing, not
> arguments or tool output. Audit records are kept for the company's admins.

## Terms of use (draft)

> Stockroom is provided as-is for business use. You are responsible for the
> data you enter and for your team's accounts. Plans are billed monthly through
> Stripe; usage limits reset each UTC calendar month. Do not use the service to
> break the law or to attempt to reach another company's data. We may suspend
> accounts that attack the service. Liability is limited to the amount paid in
> the previous three months.

## Still missing before a real submission

- A custom domain with TLS (required by both directories' review).
- Logo and short/long descriptions; a 60–90 s demo video.
- A support email and a public docs page.
- Stripe **live** products and prices (this repo is test mode only), and the
  live webhook secret set with `wrangler secret put`.
- The reviewer accounts seeded and their credentials handed over in the
  submission form, never in the repo.
