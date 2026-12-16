# Deploying step 11

Run everything from `step-11-durable-objects/`, in WSL (Ubuntu), on the Cloudflare account that holds steps 10 to 12 (`npx wrangler whoami` shows it). Nothing here commits or pushes.

## 1. Start clean: remove the old step 11 Worker, sign-in database and cache

The old Worker's Durable Objects, users and cached settings must not carry over.

```bash
npm install
npx wrangler delete learn-mcp-step-11            # the old Worker and its Durable Objects
npx wrangler d1 delete learn-mcp-step-11-auth    # the old sign-in database
npx wrangler kv namespace list                   # find the old step 11 TENANT_KV namespace id
npx wrangler kv namespace delete --namespace-id <old-step-11-kv-id>
```

Then create fresh ones and copy each printed id into `wrangler.jsonc` (replace the `REPLACE-with-...` values):

```bash
npx wrangler d1 create learn-mcp-step-11-auth             # -> d1_databases[0].database_id
npx wrangler kv namespace create learn-mcp-step-11-tenant # -> kv_namespaces[0].id
npx wrangler d1 migrations apply learn-mcp-step-11-auth --remote
```

## 2. Wipe and rebuild your step 11 Neon databases

Put your existing step 11 databases in `.dev.vars` (copy `.dev.vars.example` to `.dev.vars` first):

- `OWNER_DATABASE_URL` and `ENTERPRISE_OWNER_DATABASE_URL`: the owner role on your step 11 shared and enterprise databases.
- `BETTER_AUTH_SECRET`: a new one from `openssl rand -base64 32`.

Check the targets, then wipe and migrate (this deletes all data in those two databases):

```bash
npm run db:wipe                      # prints which database, changes nothing
npm run db:wipe -- --yes
npm run db:wipe -- --db enterprise --yes
npm run db:migrate:all               # 0001 to 0012, on both databases
npm run db:connector                 # new stockroom_app password -> APP_DATABASE_URL in .dev.vars
npm run db:connector -- --db enterprise
```

## 3. Point Hyperdrive at the rebuilt databases

`db:connector` changed the connector password, so update your existing step 11 Hyperdrive configs (caching stays off):

```bash
npx wrangler hyperdrive list   # find the two step 11 configs
npm run db:connector -- --out .hd-shared.txt
npm run db:connector -- --db enterprise --out .hd-enterprise.txt
npx wrangler hyperdrive update <shared-id> --connection-string "$(cat .hd-shared.txt)" --caching-disabled
npx wrangler hyperdrive update <enterprise-id> --connection-string "$(cat .hd-enterprise.txt)" --caching-disabled
rm .hd-shared.txt .hd-enterprise.txt
```

Copy the two ids into `wrangler.jsonc` (`hyperdrive[0].id` shared, `hyperdrive[1].id` enterprise). If you have no step 11 config, create one with `npx wrangler hyperdrive create learn-mcp-step-11 --connection-string "$(cat .hd-shared.txt)" --caching-disabled`.

## 4. Test, then deploy

```bash
npm run typecheck
npm test                 # needs the .dev.vars above
npx wrangler secret put BETTER_AUTH_SECRET
npm run deploy
```

The `/mcp` URL: `https://learn-mcp-step-11.ayeshamughal2162.workers.dev/mcp`. Put it on the first line of `NOTES.md`.

## 5. Your data

1. Connect the URL in Claude (Settings, Connectors, Add custom connector) and sign up. That creates your company.
2. Load the demo sales and the policies into it:

```bash
npm run db:seed-company -- --email <your sign-up email> --remote
npm run embed
```

For the enterprise demo company, sign up a second account, then `npm run db:set-tier -- --email <it> --tier enterprise --binding HYPERDRIVE_ENTERPRISE --remote` and `npm run db:seed-company -- --email <it> --remote --db enterprise`, then `npm run embed` again.

## 6. Prompts for the screenshots

Run the same in Claude and ChatGPT (ChatGPT: Settings, Apps, Developer mode, add the same `/mcp` URL).

1. "Start a draft order for Karachi Foods with 3 RICE-5." (new message) "Add 4 MASALA-50 to my draft." (new message) "Show my draft."
2. "Submit my draft." Then "List my latest orders" to show the new SO- number.
3. Rate limit: "Call clear_draft 25 times in a row, one call at a time, and tell me what the last calls returned." The calls after the 20th in one minute come back with "Rate limit reached ... Wait N second(s)". Screenshot that message.

The Durable Objects: Cloudflare dashboard, Workers & Pages, learn-mcp-step-11, Durable Objects tab, `UserState`.
