Live server: https://learn-mcp-step-18.ayeshamughal2162c.workers.dev/mcp

# Step 18: Deploy and test

## What this step adds

- **Three environments** in `wrangler.jsonc`: dev (top level, local only, used by `npm run dev` and the tests), `env.staging` (`learn-mcp-step-18-staging`) and `env.production` (`learn-mcp-step-18`, the same URL as before). Each has its own D1, KV, Hyperdrive pair, Neon databases, queues and dead-letter queues, Workflow, rate-limit namespace and Durable Objects (each Worker has its own). Wrangler doesn't pass bindings down to an environment, so each one lists them all.
- **`npm run check:environments`** (`scripts/check-environments.mjs`): fails if any database, namespace, queue, Workflow or Worker name appears in two environments, or a binding is missing, or `BETTER_AUTH_URL` and `ENVIRONMENT` don't match. Runs in CI before any deploy.
- **Deploy scripts**: `deploy:staging`, `deploy:production`, `release:upload` (for a gradual rollout). `npm run deploy` goes to staging, never production.
- **Per-environment database scripts**: `DEV_VARS_FILE=.dev.vars.staging npm run db:migrate:all` and the like; `--env staging|production` for the seed and tier scripts; `db:create-database` makes the staging databases on the existing Neon branches.
- **`/healthz`**: the environment and the release, with no token or database. `src/release.ts` holds the release, which a test keeps equal to `package.json`.
- **CI/CD** (`ci/step-18-cicd.yml`): tests on every push; on `main`, the cross-tenant suite against the staging databases, migrations and a staging deploy; production by hand, after the cross-tenant suite against staging, the eval gate (`npm run evals:gate`, thresholds in `evals/gate.json`) and your approval on the GitHub `production` environment.
- **TEST-PLAN.md** (every tool, widget, resource, prompt and skill in claude.ai, Claude Desktop and ChatGPT), **RELEASE.md** (versioning, gradual rollout, what to watch, rollback, practice rollback) and **CHANGELOG.md**.

## Decisions

- **Production keeps the old Worker name**, so the URL graders have stays valid. Staging is the new Worker.
- **Staging databases are new databases on the same Neon branches**, not new branches, because of the branch limit. They share nothing with production: other database, other roles' passwords, other Hyperdrive configs.
- **No custom domain**: the workers.dev URL is the production URL. `wrangler.jsonc` shows where a custom domain would go and why every connector would have to reconnect (tokens are issued for one URL).
- **Migrations only add**, so a rollback (which moves only the Worker code) still works on the migrated database.
- **The eval gate's token is a secret, not a workflow input**, because workflow inputs show in the run's page on a public repository.

## Cross-client test plan results

Partly run. Details are in TEST-PLAN.md.

- `/healthz` on production: `environment` is `production`, version 1.0.0 (matches CHANGELOG.md). Checked 14 December.
- `/mcp` with no token or a made-up token: 401. Checked 14 December.
- ChatGPT: `get_sales_summary` (chart), `list_orders` (table) and `list_company_members` worked, seen in the screenshots.
- claude.ai, 14 December 2026: 16 read-only prompts on production in one shared chat, connector named in the first message. 13 passed. Failed: revenue by month (Claude used answer_business_question and drew its own chart instead of the sales-chart widget), bulk discount policy, and tea for gifting. For the member list the right tool ran but Claude got only a count. Claude Desktop: Not run.
- ChatGPT, 14 December 2026: the read tools `list_my_companies`, `get_company_settings`, `describe_schema`, `answer_business_question`, `compare_designs`, `prepare_order`, `view_draft`, `get_import_status`, `get_report_status`, `list_recent_events` and `list_audit_log` answered.
- `search_sales_policy` and `find_products` did not find their data in production: it said no discount policy is documented and returned no gifting tea. Cause: `npm run embed` had not been run on the production databases. I ran it on 15 December 2026 (16 passages and 12 products with bge-m3), and then in claude.ai `search_sales_policy` returned the 3% volume discount rule with its limits and `find_products` returned TEA-950 Black Tea 950g.
- Everything else: Not run. The write rows change production data.

## Practice rollback

Done on 15 December 2026 (UTC), from this folder, on production (`learn-mcp-step-18`).

1. I changed the version to 1.0.1 in `package.json` and `src/release.ts` and added a CHANGELOG line "practice release".
2. `npm run deploy:production` ran from 06:38:31 to 06:39:55. It created version e7875a32. `/healthz` then said `"version":"1.0.1"`.
3. `npx wrangler rollback --env production` ran from 06:40:08 to 06:40:43. It put version 806d07bd, the earlier one, back on 100% of traffic.
4. `/healthz` then said `"version":"1.0.0"` again.
5. I put the version files back to 1.0.0 (the changes are not in the folder any more).

The rollback moves only the Worker code. The databases were not touched.

## Tests

`npm test`: 290 of 290 passed in 22 files locally. `npm run check:architecture` and `npm run check:environments` pass. `wrangler deploy --dry-run` succeeds for both staging and production. Against the remote step 18 Neon databases, one background run passed 262 of 290 in 13 of 22 files: 22 failures were Neon connectivity (30 second timeouts, `Connection terminated unexpectedly`, one Workflow timeout) and 6 were `password authentication failed for user 'stockroom_app'`, because the connector password on the shared branch was rotated for step 19 while this run was in progress. There were no assertion failures and no rerun.

## Defence video

https://drive.google.com/file/d/17FAMZgrjLlpe818yooWo65IyMzFR369I/view?usp=sharing

## Screenshots

- `claude.png`: revenue by month on the production server. `screenshots/` also has the order list and the member list.
- `chatgpt.png`: Karachi Foods' orders. `screenshots/` also has revenue by month and the member list.
- In the ChatGPT pictures I blacked out my sidebar and any email addresses.

## Problems I hit

- **A regex leaked into my tool schema.** A Zod `.regex` with `\p{Cc}` in `src/playbook.ts` was published in the tool's JSON Schema, which some clients can reject. I replaced it with `.refine`, which runs only on my server. I learned that the schema a client sees has to stay simple.
- **Four Cloudflare accounts.** A free account has a small Hyperdrive limit, so my steps are spread over four accounts. From this step my Workers are on a new one. I learned to plan accounts and limits before deploying.
- **Searches found nothing in production.** `search_sales_policy` and `find_products` said they had no data. I had not loaded the policies and product embeddings into the production databases. I ran `npm run embed` against production by setting the database variables myself, because the script reads only `.dev.vars` for the account id. After that both tools returned results. I learned that a deploy does not load the data a tool needs.

## Reflection

- What I learned: Wrangler does not pass bindings down to environments. Staging and production each need everything written out.
- What was hard and how I got past it: A background test run failed because the connector password was changed for step 19 while step 18 was still testing on the same branch.
- What I will learn next on my own: A real gradual rollout, and reading the logs while it happens.
