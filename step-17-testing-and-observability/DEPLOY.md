# Deploying step 17

Run everything from `step-17-testing-and-observability/`, in WSL (Ubuntu), on the Cloudflare account for steps 13 to 17 (your "b" account). First replace `REPLACE-with-your-b-account-subdomain` in `wrangler.jsonc` (`BETTER_AUTH_URL`) with that account's workers.dev subdomain (`npx wrangler whoami` shows which one you're on). Nothing here commits or pushes.

## 1. Start clean: remove the old step 17 Worker and its resources

Nothing from the old step 17 (Durable Objects, users, cached settings, queued messages, old report runs, old subscriptions) should carry over.

```bash
npm install
npx wrangler delete learn-mcp-step-17
npx wrangler d1 delete learn-mcp-step-17-auth
npx wrangler kv namespace list        # find the old step 17 TENANT_KV id
npx wrangler kv namespace delete --namespace-id <old-step-17-kv-id>
npx wrangler workflows delete learn-mcp-step-17-sales-report   # if it exists
for q in order-imports order-imports-dlq events events-dlq; do npx wrangler queues delete learn-mcp-step-17-$q; done   # ignore "not found"
```

Create fresh ones, and copy each printed id into `wrangler.jsonc` in place of the matching `REPLACE-with-...` value:

```bash
npx wrangler d1 create learn-mcp-step-17-auth               # -> d1_databases[0].database_id
npx wrangler kv namespace create learn-mcp-step-17-tenant   # -> kv_namespaces[0].id
npx wrangler d1 migrations apply learn-mcp-step-17-auth --remote
for q in order-imports order-imports-dlq events events-dlq; do npx wrangler queues create learn-mcp-step-17-$q; done
```

## 2. Wipe and rebuild your step 17 Neon databases

Copy `.dev.vars.example` to `.dev.vars` and fill in:

- `OWNER_DATABASE_URL` and `ENTERPRISE_OWNER_DATABASE_URL`: the owner role on your existing step 17 shared and enterprise databases.
- `BETTER_AUTH_SECRET`: a new value from `openssl rand -base64 32`.
- `REQUEST_STATE_KEY`: another new value, from `openssl rand -base64 48` (it seals the confirmation forms; at least 32 characters).

Check the targets first, then wipe and migrate. This deletes everything in those two databases.

```bash
npm run db:wipe                          # only prints which database
npm run db:wipe -- --yes
npm run db:wipe -- --db enterprise --yes
npm run db:migrate:all                   # 0001 to 0017 on both
npm run db:connector                     # new stockroom_app password -> .dev.vars
npm run db:connector -- --db enterprise
```

## 3. Point Hyperdrive at the rebuilt databases

The connector password changed, so update your two step 17 Hyperdrive configs (caching stays off):

```bash
npx wrangler hyperdrive list
npm run db:connector -- --out .hd-shared.txt
npm run db:connector -- --db enterprise --out .hd-enterprise.txt
npx wrangler hyperdrive update <shared-id> --connection-string "$(cat .hd-shared.txt)" --caching-disabled
npx wrangler hyperdrive update <enterprise-id> --connection-string "$(cat .hd-enterprise.txt)" --caching-disabled
rm .hd-shared.txt .hd-enterprise.txt
```

Put the two ids in `wrangler.jsonc` (`hyperdrive[0]` shared, `hyperdrive[1]` enterprise). No config yet? `npx wrangler hyperdrive create learn-mcp-step-17 --connection-string "$(cat .hd-shared.txt)" --caching-disabled` (and the same with `-enterprise` for the other).

## 4. Test, then deploy

```bash
npm run typecheck
npm test
npx wrangler secret put BETTER_AUTH_SECRET
npx wrangler secret put REQUEST_STATE_KEY   # paste the same value as in .dev.vars
npm run deploy
```

Your `/mcp` URL is `https://learn-mcp-step-17.<your-b-subdomain>.workers.dev/mcp`. Put it on the first line of `NOTES.md`.

## 5. Your data

1. Add the URL as a custom connector in Claude and sign up. That creates your company.
2. Load the demo sales and policies into it:

```bash
npm run db:seed-company -- --email <your sign-up email> --remote
npm run embed
```

Enterprise demo company (optional): sign up a second account, then `npm run db:set-tier -- --email <it> --tier enterprise --binding HYPERDRIVE_ENTERPRISE --remote`, `npm run db:seed-company -- --email <it> --remote --db enterprise`, and `npm run embed` again.

## 6. CI

Copy `ci/step-17-ci.yml` to `.github/workflows/step-17-ci.yml` at the repository root, commit and push. Open the Actions tab: the "step-17 tests" run should go green. That is the CI screenshot.

## 7. Evals

1. Sign up a test account on the step 17 server and load the demo data into it (section 5).
2. Get an access token: `npx @modelcontextprotocol/inspector`, connect to the `/mcp` URL with OAuth, sign in as the test account, copy the access token from the Auth tab into `EVAL_MCP_TOKEN` in `.dev.vars`, and set `EVAL_MCP_URL`.
3. Claude API credentials: `ant auth login` (or set `ANTHROPIC_API_KEY` in `.dev.vars`). The run is about 40 short requests.
4. `npm run evals`. The table goes to `evals/results/api-<date>.md`; screenshot it.
5. Manual pass: fill in `evals/manual-pass.md` in claude.ai and ChatGPT.

No API credits? The checklist accepts a complete manual pass of all 30 prompts in both clients instead; say so in NOTES.md.

## 8. Logs, a trace and metrics

Ask Claude "What were our top products this year?" and ChatGPT the same. Then in the Cloudflare dashboard, Workers & Pages, `learn-mcp-step-17`: Logs (filter `event = tool_call`), Traces (open the newest; the `mcp.tool` and `db.transaction` spans are ours) and Metrics. Screenshot the trace.

## 9. Rotating the secrets

As in step 16: `npx wrangler secret put BETTER_AUTH_SECRET`, `npx wrangler secret put REQUEST_STATE_KEY`, and `npm run db:connector` plus the Hyperdrive update for the connector password.
