# Deploying step 19

Run everything from `step-19-generative-ui-dashboard/`, in WSL (Ubuntu), on the Cloudflare account for steps 18 to 21 (your "c" account). First replace every `REPLACE-with-your-c-account-subdomain` in `wrangler.jsonc` with that account's workers.dev subdomain (`npx wrangler whoami` shows which account you're on). Nothing here commits or pushes.

Production keeps the old URL: the Worker is still named `learn-mcp-step-19`. Staging (`learn-mcp-step-19-staging`) is optional for this step: to deploy only what is graded, skip every staging line below.

## 1. Start clean

Nothing from the old step 19 should carry over.

```bash
npm install
npx wrangler delete learn-mcp-step-19
npx wrangler d1 delete learn-mcp-step-19-auth
npx wrangler kv namespace list        # find the old step 19 TENANT_KV id
npx wrangler kv namespace delete --namespace-id <old-step-19-kv-id>
npx wrangler workflows delete learn-mcp-step-19-sales-report   # if it exists
for q in order-imports order-imports-dlq events events-dlq; do npx wrangler queues delete learn-mcp-step-19-$q; done   # ignore "not found"
```

## 2. Create each environment's resources

Copy each printed id into `wrangler.jsonc` at the matching `REPLACE-with-...` value (`env.staging` or `env.production`).

```bash
for e in staging production; do
  w=learn-mcp-step-19; [ "$e" = staging ] && w=learn-mcp-step-19-staging
  npx wrangler d1 create $w-auth                 # -> env.<e>.d1_databases[0].database_id
  npx wrangler kv namespace create $w-tenant     # -> env.<e>.kv_namespaces[0].id
  for q in order-imports order-imports-dlq events events-dlq; do npx wrangler queues create $w-$q; done
done
npx wrangler d1 migrations apply learn-mcp-step-19-staging-auth --env staging --remote
npx wrangler d1 migrations apply learn-mcp-step-19-auth --env production --remote
npm run check:environments            # proves the two share nothing
```

## 3. Neon: production reuses your step 19 databases, staging gets new ones

Production: copy `.dev.vars.example` to `.dev.vars.production` and fill in the owner URLs of your existing step 19 shared and enterprise databases, a new `BETTER_AUTH_SECRET` (`openssl rand -base64 32`) and a new `REQUEST_STATE_KEY` (`openssl rand -base64 48`).

Staging: create two empty databases on the same Neon branches (no new branch needed):

```bash
DEV_VARS_FILE=.dev.vars.production npm run db:create-database -- --name stockroom_step19_staging
OWNER_DATABASE_URL="<enterprise owner URL from .dev.vars.production>" npm run db:create-database -- --name stockroom_step19_indus_staging
```

Copy `.dev.vars.production` to `.dev.vars.staging`, change the database name at the end of both owner URLs to the new ones, and use different `BETTER_AUTH_SECRET` and `REQUEST_STATE_KEY` values.

Then for each environment (production wipes the old data first):

```bash
DEV_VARS_FILE=.dev.vars.production npm run db:wipe                     # only prints which database
DEV_VARS_FILE=.dev.vars.production npm run db:wipe -- --yes
DEV_VARS_FILE=.dev.vars.production npm run db:wipe -- --db enterprise --yes
for e in production staging; do
  DEV_VARS_FILE=.dev.vars.$e npm run db:migrate:all                    # 0001 to 0017 on both (step 19 adds no migration)
  DEV_VARS_FILE=.dev.vars.$e npm run db:connector
  DEV_VARS_FILE=.dev.vars.$e npm run db:connector -- --db enterprise
done
```

## 4. Hyperdrive, one pair per environment (caching off)

```bash
for e in production staging; do
  DEV_VARS_FILE=.dev.vars.$e npm run db:connector -- --out .hd-$e-shared.txt
  DEV_VARS_FILE=.dev.vars.$e npm run db:connector -- --db enterprise --out .hd-$e-enterprise.txt
done
npx wrangler hyperdrive list                          # update the two old step 19 configs for production:
npx wrangler hyperdrive update <shared-id> --connection-string "$(cat .hd-production-shared.txt)" --caching-disabled
npx wrangler hyperdrive update <enterprise-id> --connection-string "$(cat .hd-production-enterprise.txt)" --caching-disabled
npx wrangler hyperdrive create learn-mcp-step-19-staging --connection-string "$(cat .hd-staging-shared.txt)" --caching-disabled
npx wrangler hyperdrive create learn-mcp-step-19-staging-enterprise --connection-string "$(cat .hd-staging-enterprise.txt)" --caching-disabled
rm .hd-*.txt
```

Put the four ids in `wrangler.jsonc` (`env.<e>.hyperdrive`).

## 5. Test, set secrets, deploy

```bash
npm run typecheck && npm test && npm run check:architecture && npm run check:environments
for e in staging production; do
  npx wrangler secret put BETTER_AUTH_SECRET --env $e     # the value from .dev.vars.$e
  npx wrangler secret put REQUEST_STATE_KEY --env $e
done
npm run deploy:staging
npm run deploy:production
curl -s https://learn-mcp-step-19.<your-c-subdomain>.workers.dev/healthz
```

Your production `/mcp` URL is `https://learn-mcp-step-19.<your-c-subdomain>.workers.dev/mcp`. Put it on the first line of `NOTES.md`.

## 6. Your data

Add the production URL as a connector in Claude, sign up, then:

```bash
DEV_VARS_FILE=.dev.vars.production npm run db:seed-company -- --email <your sign-up email> --remote --env production
DEV_VARS_FILE=.dev.vars.production npm run embed
```

Do the same for a staging test account with `.dev.vars.staging` and `--env staging`.

## 7. Screenshots

In Claude and in ChatGPT, ask two different intents that produce two different widgets, for example "How did we do last quarter?" (the sales review) and "How are we doing this month?" (the KPI cards). Save them as `claude.png` and `chatgpt.png` (more files if needed).

## 8. Evals

`npm run evals -- --set dashboard` runs the 20 dashboard intents (needs `EVAL_MCP_URL`, `EVAL_MCP_TOKEN` and Claude API credentials, as in step 17). Record the manual pass in `evals/dashboard-manual.md`.

## 9. CI/CD (optional for this step)

`ci/step-19-cicd.yml` works as in step 18 (copy it to `.github/workflows/`, environments and secrets as in step 18's DEPLOY.md, section 8).
