# Distribution: Claude's Connectors Directory and ChatGPT's plugin directory

This is the submission pack for Stockroom (step 20). Nothing here has been submitted; the step asks for the materials, not the submission. Facts below were checked against the build-mcp-app skill's directory checklist (in this repo, `.claude/skills/build-mcp-app/references/directory-checklist.md`) and against the docs linked in the step README. Re-read those pages before a real submission: review rules change.

## 1. Public listing or custom connector?

| Situation | Choice |
|---|---|
| Stockroom sold to many small shops | Public listing in both directories, so new customers can find it |
| One client company that wants it only for its own staff | A custom connector they add by URL, behind their own sign-in. No listing at all |

Stockroom as a product: list it publicly. A private build for one client: share the custom connector URL.

## 2. Claude Connectors Directory checklist

| Area | Requirement | Stockroom | Status |
|---|---|---|---|
| Auth | OAuth with dynamic client registration or CIMD, no static bearer tokens | Better Auth OAuth 2.1 with DCR and CIMD (steps 5 and 9) | Done |
| Tool annotations | Every tool has a title and the right hints (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) | All tools set them; a test checks each tool's hints (`test/sales.test.ts`); `upgrade_plan` is `openWorldHint: true` because it reaches Stripe | Done |
| Tool names | 64 characters or fewer, snake case | Longest is `update_company_playbook` | Done |
| Widget layout | Height up to 500px inline, no nested scrolling, 44pt touch targets, WCAG AA contrast in both themes | Widgets are single-column panels; the plans button is 44px; tables scroll only sideways | Check on a phone before submitting |
| Theming | Transparent background, `color-scheme: light dark`, host style variables | `widget.css` and every widget page do this (`useHostStyles`) | Done |
| External links | Open with `app.openLink`; list allowed link origins | The plan-usage widget opens `/billing` with `app.openLink`. Allowed link URI to declare: `https://learn-mcp-step-20.<your-c-subdomain>.workers.dev` | Declare at submission |
| Screenshots | 3 to 5 PNGs, at least 1000px wide, cropped to the app's response, no prompt text | See section 6 | To take |
| Privacy policy and terms | Public URLs | Drafts in sections 4 and 5; publish them (for example as pages on your portfolio site) before submitting | To publish |
| Test account | A working account reviewers can use | Section 3 | To create |
| Rate limits | Protection on the public endpoint | 120 calls a minute per user (step 16), 20 writes a minute per user (step 11), plus the monthly plan limits | Done |

## 3. Test account plan for reviewers

1. Sign up a dedicated account on the production URL, for example `review+stockroom@<your domain>`, with a long random password. Give the password only in the submission form, never in this repository.
2. Seed it with the demo data: `DEV_VARS_FILE=.dev.vars.production npm run db:seed-company -- --email <that email> --remote --env production`.
3. Put its company on **Team** so reviewers never hit a limit: run the owner-only SQL `INSERT INTO company_billing (org_id, plan_id) VALUES ('<org id>', 'team') ON CONFLICT (org_id) DO UPDATE SET plan_id = 'team'` on the shared database (the reviewers then still see `get_my_plan` work).
4. Write 5 to 8 example prompts in the submission, one per main tool group: "How did we do last quarter?", "Show me orders from Karachi Foods", "Take a new order for 3 bags of rice for Karachi Foods", "What's my plan?", "What's our return policy for damaged goods?".
5. After review, delete the account and its company's data.

## 4. Privacy policy (draft)

**Stockroom privacy policy.** Last updated: the date you publish it.

- **Who runs it.** Stockroom is run by Ayesha Mughal (contact: your public business email).
- **What we store.** Your name, email and password hash (to sign you in); your company's customers, products, orders and settings that you or your team enter; a record of which tool was called, by which user, when and how it ended (never the arguments or results); usage counts per month; your plan and Stripe's ids for your subscription.
- **What we don't store.** Card numbers or any payment details: payment happens on Stripe's own page, and Stripe's privacy policy covers it. We don't store your chats: Claude or ChatGPT sends us only the tool calls they make.
- **Who can see it.** Only members of your company, through their own sign-in. Each company's data is kept apart by row-level security in the database and checked by automated tests.
- **Where it lives.** Cloudflare (Workers, D1, Durable Objects, Queues, KV) and Neon (Postgres), both in the regions they choose; Stripe for payments.
- **How long.** As long as your account exists. Ask us to delete your company and we delete its data within 30 days.
- **Your rights.** Ask for a copy of your data, a correction or deletion by email.

## 5. Terms of service (draft)

- Stockroom is offered as is, on the Free, Pro or Team plan described at `/billing`.
- Paid plans are monthly subscriptions through Stripe; you can cancel at any time from Stripe's billing page, and the plan ends at the end of the paid period.
- Each plan has monthly usage units. When they run out, calls are refused until the next month or an upgrade. Nothing you stored is deleted.
- You are responsible for the data your company enters and for who you invite.
- Don't use Stockroom to break the law, to attack the service, or to get at another company's data.
- We may change these terms with 30 days' notice by email.

## 6. Screenshots each directory needs

Take them from the production URL with the reviewer account, cropped to Stockroom's response only:

1. The sales review widget ("How did we do last quarter?").
2. The orders table ("Show me orders from Karachi Foods").
3. The order form ("Take a new order...").
4. The plan-usage widget ("What's my plan?").
5. The KPI cards ("How are we doing this month?").

For grading this step you also need `claude.png` and `chatgpt.png`: a usage limit being reached, and `get_my_plan` after a test-mode upgrade.

## 7. ChatGPT's plugin directory

OpenAI's guidelines (Commerce and monetization) don't allow a listed plugin to show plans, promote upgrades or link to checkout. So a ChatGPT listing runs with **`UPGRADE_LINKS` set to `"hide"`** in `wrangler.jsonc`:

- Every plan limit still applies on every call.
- `upgrade_plan` is not registered at all.
- Limit messages and `get_my_plan` say how many units are used and when they reset, with no plans, prices or links.
- `/billing` shows no prices.

Two ways to run both listings: a second deployment (another Worker name) with `"hide"` for ChatGPT, or one deployment with `"hide"` everywhere and upgrades sold only outside the chat apps. The second deployment is cleaner, but needs its own Hyperdrive configs, which the c account has no room for right now.

Submission steps (from OpenAI's upload and submit page): create the plugin on your MCP server URL, add the same test account and example prompts, the privacy policy and terms URLs, and the screenshots.

## 8. What's still missing before a real submission

1. Published URLs for the privacy policy and terms.
2. The reviewer account, on Team, with its password in the form only.
3. The five screenshots, at least 1000px wide.
4. A phone check of each widget's height and touch targets.
5. A decision on the ChatGPT listing: a second deployment with `"hide"`, or `"hide"` everywhere.
6. Stripe in live mode, which this step deliberately doesn't do: a live key, live prices and a live webhook endpoint, and removing the server's test-mode-only checks.
