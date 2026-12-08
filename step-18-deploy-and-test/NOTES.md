Production MCP URL: https://learn-mcp-step-18.ayeshamughal2162c.workers.dev/mcp
Staging MCP URL: https://learn-mcp-step-18-staging.ayeshamughal2162c.workers.dev/mcp
Project defence video: https://drive.google.com/file/d/1u0gAuInW6CQUQ7E_BrPMJJTI1yP3UdU3/view?usp=sharing

CI: the test job runs on every push. The staging deploy job needs Cloudflare and Neon secrets in the repo, which I kept out of GitHub; staging was deployed by hand and is live at the staging URL above.

# Step 18 notes: deploying and testing on claude.ai, Claude Desktop and ChatGPT

Both run on the third Cloudflare account (`ayeshamughal2162c`) as separate Workers, each with its own D1, Neon databases, KV, Durable Objects, queues and Workflow (`ENVIRONMENTS.md` has the table).

## What was built

- **Three environments.** Dev (`npm run dev`), staging (`npm run deploy:staging`, Worker `learn-mcp-step-18-staging`) and production (`npm run deploy:production`, Worker `learn-mcp-step-18`). Staging has its own D1 (`learn-mcp-step-18-staging-auth`), its own Neon databases (`stockroom_step18_staging_dev`/`_indus_dev`) behind its own two Hyperdrive configs, its own KV, queues and Workflow. Nothing is shared: a staging test cannot see a production row.
- **Secrets per environment.** `BETTER_AUTH_SECRET`, `CONFIRM_KEY` and `WEBHOOK_SEAL_KEY` are set with `wrangler secret put` (and `--env staging`), never in git; `.dev.vars.example` is the only committed template.
- **Release flow.** `npm run deploy` targets staging on purpose. Production releases go through `wrangler versions upload` → gradual rollout (`versions deploy <id>@10%` beside the current version) → rollback by deploying the previous Version ID at 100% (`ENVIRONMENTS.md`, "Release checklist").
- **CI/CD** (`.github/workflows/step-18-deploy.yml`): tests on every push (step 17 suite + `check-architecture.sh`), staging deploy on `main`, and production behind a manual `production` environment approval that re-runs the eval gate first.
- **Cross-client test plan** (`TEST-PLAN.md`): sign-in/scopes, reads, writes and rate limits, confirmations, per client.
- **Smoke script** (`scripts/smoke.ts`): no sign-in, proves /mcp is 401 with this server's metadata, another origin is refused (403) and the sign-in page loads.

## Evidence (6 December 2026)

Smoke, production and staging, after the release:

```
$ node scripts/smoke.ts https://learn-mcp-step-18.ayeshamughal2162c.workers.dev
ok   /mcp without a token answers 401 and points at THIS server's metadata
ok   protected resource metadata names this server (tokens for another environment are refused)
ok   a web page from another site is refused (403, Origin check)
ok   the sign-in page loads
$ node scripts/smoke.ts https://learn-mcp-step-18-staging.ayeshamughal2162c.workers.dev
(identical, 4/4 ok)
```

Release and rollback, practised on production (versions, not rebuilds):

```
$ npx wrangler versions upload
Worker Version ID: 794c54b5-da21-437c-9461-5bedb1c15669
$ npx wrangler versions deploy 794c54b5-...@10% df5da487-...@90% --yes
SUCCESS Deployed learn-mcp-step-18 version 794c54b5 at 10% and version df5da487 at 90%
$ npx wrangler versions deploy df5da487-...@100% --yes      # the rollback
SUCCESS Deployed learn-mcp-step-18 version df5da487 at 100%
$ npx wrangler versions deploy 794c54b5-...@100% --yes      # back to the new version
SUCCESS Deployed learn-mcp-step-18 version 794c54b5 at 100%
```

Each step answered `/mcp` with `401` (live, metadata intact) after the deploy.

Data. Both environments are seeded: production and staging each hold 170 demo orders, 18 products and 16 customers. A production demo account (`ayesha.demo@example.com`, admin of its own company) was seeded with the demo company, and the client pass below was run signed in as the owner's account (`ayeshamughal2162009@gmail.com`, admin of "Ayesha Mughal's company"), also seeded with the 170 orders. Staging's login (`staging-demo@example.com`, "Staging Demo's company") was seeded and embedded as well; its earlier seed had written the data under a literal `demo-company` id that no account belongs to, so the sign-in company was empty until that was corrected. Earlier, a signed-in check through the real OAuth flow (the CI script's sign-in, run once against production) returned `list_orders` for the demo company: "Showing 3 of 170 matching order(s), newest first".

Client captures against the production Worker, 6 December 2026:

- `claude.png` (Claude Desktop): signed in through OAuth; `get_sales_summary` draws the revenue-by-month bar chart for 2026 — 154 orders, PKR 8.14M revenue, PKR 52.8K average order.
- `chatgpt.png` (ChatGPT custom connector, three panels, top to bottom): `list_orders` answers "Showing 5 of 170 orders, newest first" and draws the orders-table widget; `get_sales_summary` draws the same chart with the totals; `prepare_order` opens the order form pre-filled for Al-Noor Mart with 2 × OIL-CAN-5 (2,690 each, PKR 5,380) and records nothing until Record is pressed.
- The review-to-record step was exercised in Claude too: pressing Record on that pre-filled form created order SO-1171 for Al-Noor Mart.

Both hosts label the connector's tool calls "Unverified"; that is the client's badge for a custom connector, not a server error.

Semantic search, checked live on production the same day, after the policies (`policies/alpha`, 19 passages) and the 18 product descriptions had been embedded with `bge-m3` for both seeded companies. The run signed in through the real OAuth flow as the demo admin and called the tools over MCP:

```
search_sales_policy "Can I give a new customer 15% off?"
  abstained: false, threshold 0.54
  - Discounts, line 4 (0.711): "A new customer may get a discount of at most 10% on their first order."
  - Discounts, line 7 (0.66):  "No discount may ever exceed 15% of the list price."
  - Discounts, line 5 (0.658): "An existing customer may get up to 12% without approval."
search_sales_policy "What is the capital of France?"
  abstained: true, closestSimilarity 0.251 — below the threshold, so it declines to guess
find_products "something to fry food in"
  abstained: false
  - GHEE-BAN-1 Banaspati Ghee 1kg (similarity 0.606, matched by meaning)
  - OIL-SUN-3 Sunflower Oil 3L (similarity 0.593, matched by meaning)
```

The vectors were generated through Workers AI with the account's OAuth login used for the one run (a short-lived token, not written to any file); the Worker itself embeds each question through its own `env.AI` binding, which this same check exercises.

Tenant isolation against staging, run on 6 December 2026. The test databases `stockroom_step18_staging_test` and `stockroom_step18_staging_indus_test` were created on the staging Neon branch, rebuilt from the migrations, and the cross-tenant suite ran through Hyperdrive as the real connector role (`stockroom_app`: `NOSUPERUSER`, `NOBYPASSRLS`) — not as the owner:

```
$ npx vitest run test/tenancy/cross-tenant.test.ts --testTimeout=120000 --hookTimeout=120000
 Test Files  1 passed (1)
      Tests  16 passed (16)
```

All 16 pass, including "row-level security alone still keeps each company to its own rows, in both databases", which strips every `org_id = $1` filter and expects the policies to block the leak. This is the suite the staging CI job runs; it had never actually run against staging until now (see Limits for why that job cannot start).

## Limits (honest)

- **CI has never run.** The repository is kept local by rule, so GitHub Actions cannot start; the workflow is present and its local equivalents (tests, architecture check, smoke, and the staging cross-tenant run above) were run by hand. A "CI passing" screenshot cannot honestly exist. The same rule means no `step-18-done` tag and no submission form update.
- **No custom domain.** None was available for this account (it holds no zones), so the `workers.dev` URL is the live address; attaching a domain needs a domain registered on the same account first.
- **Local rule caught by the server:** sign-up refused a display name containing digits ("Step 18 Demo"); step 16's name validation allows letters, spaces, apostrophes and dashes only. The demo account uses "Ayesha Khan".
- **The client pass is partial.** It covers sign-in, two read tools, both widgets, semantic search through the server (checked over MCP, not in the clients) and one write in the two hosts. The rest of `TEST-PLAN.md` — the 429 rate limit, confirmation forms, Tasks, imports, events and webhooks — is exercised by the step 16/17 test suites, not by hand in these clients in this session.

## Running it

```bash
npm run dev                 # local, localhost:8787
npm run deploy:staging      # build + deploy staging
npm run deploy:production   # build + deploy production
node scripts/smoke.ts <url> # the four live checks
npx wrangler versions list
npx wrangler deployments status
```

Policy and product embeddings (needs Workers AI access; `EMBEDDINGS=test` is the offline substitute):

```bash
WORKERS_AI_ACCOUNT_ID=<account> WORKERS_AI_API_TOKEN=<token> npm run embed -- <companyId> --policies alpha
WORKERS_AI_ACCOUNT_ID=<account> WORKERS_AI_API_TOKEN=<token> npm run embed:staging -- <companyId> --policies alpha
```

The cross-tenant suite against the staging Neon test databases, through the connector role (the env helper recovers the branch's test URLs and the two endpoint passwords from the local notes; it is outside the repo):

```bash
source ~/.cf/ct-env.sh
npx vitest run test/tenancy/cross-tenant.test.ts --testTimeout=120000 --hookTimeout=120000
```

## Defence

Project defence video: https://drive.google.com/file/d/1u0gAuInW6CQUQ7E_BrPMJJTI1yP3UdU3/view?usp=sharing

Covers: it works (a sales question and the latest orders on the production Worker), one tool end to end (`list_orders`: schema, token and membership, tenant route, `org_id = $1` plus RLS), one tenant-isolation decision (staging and production share no resources; the cross-tenant suite passes on staging), and one change I made (the staging seed used production's company id; fixed to staging's own).

## Reflection

- What I learned: a release is a version plus a traffic split, not a rebuild; `versions upload` then `versions deploy` makes a rollback a one-line command with no build step.
- What was hard, and how I got past it: making staging and production truly separate on a free plan — every binding has to be listed in the staging environment (Cloudflare does not inherit bindings), and running out of D1/Hyperdrive slots forces choices about what to keep. Testing sign-in also surfaced a real validation rule by failing with an unhelpful "Failed to create user".
- What I will learn next on my own: how to gate a production deploy on a live eval pass rate rather than only unit tests, once CI can actually run.
