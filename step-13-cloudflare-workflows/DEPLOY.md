# Deploying step 13

Run everything from `step-13-cloudflare-workflows/`, in WSL (Ubuntu), on the Cloudflare account for steps 13 to 17 (your "b" account). First replace `REPLACE-with-your-b-account-subdomain` in `wrangler.jsonc` (`BETTER_AUTH_URL`) with that account's workers.dev subdomain, which `npx wrangler whoami` or the dashboard's Workers page shows (`npx wrangler whoami` shows which one you're on). Nothing here commits or pushes.

## 1. Start clean: remove the old step 13 Worker and its resources

Nothing from the old step 13 (Durable Objects, users, cached settings, queued messages, old report runs) should carry over.

```bash
npm install
npx wrangler delete learn-mcp-step-13
npx wrangler d1 delete learn-mcp-step-13-auth
npx wrangler kv namespace list        # find the old step 13 TENANT_KV id
npx wrangler kv namespace delete --namespace-id <old-step-13-kv-id>
npx wrangler workflows delete learn-mcp-step-13-sales-report   # if it exists
npx wrangler queues delete learn-mcp-step-13-order-imports       # if it exists
npx wrangler queues delete learn-mcp-step-13-order-imports-dlq   # if it exists
```

Create fresh ones, and copy each printed id into `wrangler.jsonc` in place of the matching `REPLACE-with-...` value:

```bash
npx wrangler d1 create learn-mcp-step-13-auth               # -> d1_databases[0].database_id
npx wrangler kv namespace create learn-mcp-step-13-tenant   # -> kv_namespaces[0].id
npx wrangler d1 migrations apply learn-mcp-step-13-auth --remote
npx wrangler queues create learn-mcp-step-13-order-imports
npx wrangler queues create learn-mcp-step-13-order-imports-dlq
# The Workflow is created by the deploy itself.
```

## 2. Wipe and rebuild your step 13 Neon databases

Copy `.dev.vars.example` to `.dev.vars` and fill in:

- `OWNER_DATABASE_URL` and `ENTERPRISE_OWNER_DATABASE_URL`: the owner role on your existing step 13 shared and enterprise databases.
- `BETTER_AUTH_SECRET`: a new value from `openssl rand -base64 32`.

Check the targets first, then wipe and migrate. This deletes everything in those two databases.

```bash
npm run db:wipe                          # only prints which database
npm run db:wipe -- --yes
npm run db:wipe -- --db enterprise --yes
npm run db:migrate:all                   # 0001 to 0014 on both
npm run db:connector                     # new stockroom_app password -> .dev.vars
npm run db:connector -- --db enterprise
```

## 3. Point Hyperdrive at the rebuilt databases

The connector password changed, so update your two step 13 Hyperdrive configs (caching stays off):

```bash
npx wrangler hyperdrive list
npm run db:connector -- --out .hd-shared.txt
npm run db:connector -- --db enterprise --out .hd-enterprise.txt
npx wrangler hyperdrive update <shared-id> --connection-string "$(cat .hd-shared.txt)" --caching-disabled
npx wrangler hyperdrive update <enterprise-id> --connection-string "$(cat .hd-enterprise.txt)" --caching-disabled
rm .hd-shared.txt .hd-enterprise.txt
```

Put the two ids in `wrangler.jsonc` (`hyperdrive[0]` shared, `hyperdrive[1]` enterprise). No config yet? `npx wrangler hyperdrive create learn-mcp-step-13 --connection-string "$(cat .hd-shared.txt)" --caching-disabled` (and the same with `-enterprise` for the other).

## 4. Test, then deploy

```bash
npm run typecheck
npm test
npx wrangler secret put BETTER_AUTH_SECRET
npm run deploy
```

Your `/mcp` URL is `https://learn-mcp-step-13.<your-b-subdomain>.workers.dev/mcp`. Put it on the first line of `NOTES.md`.

## 5. Your data

1. Add the URL as a custom connector in Claude and sign up. That creates your company.
2. Load the demo sales and policies into it:

```bash
npm run db:seed-company -- --email <your sign-up email> --remote
npm run embed
```

Enterprise demo company (optional): sign up a second account, then `npm run db:set-tier -- --email <it> --tier enterprise --binding HYPERDRIVE_ENTERPRISE --remote`, `npm run db:seed-company -- --email <it> --remote --db enterprise`, and `npm run embed` again.

## 6. Prompts for the screenshots

Use the same prompts in Claude and in ChatGPT (ChatGPT: Settings, Apps, Developer mode, add the same `/mcp` URL).

1. "Start the 2026 sales report."
2. "Check on that report until it is waiting for approval, then show me its summary."
3. "Approve it." Then "Check it again" until it says published.

To show the approval check, connect a second account that is a member (not an admin) and ask it to approve: it is refused.

The runs: Cloudflare dashboard, Workers & Pages, Workflows, `learn-mcp-step-13-sales-report`. Each run shows its steps, and "wait for approval" stays open until you approve. A retried step shows its attempts there; the test `retries a failed step and carries on` proves it locally.
