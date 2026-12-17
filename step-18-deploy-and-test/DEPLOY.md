# Deploying step 18

Run everything from `step-18-deploy-and-test/`, in WSL (Ubuntu), on the Cloudflare account for steps 18 to 21 (your "c" account). First replace every `REPLACE-with-your-c-account-subdomain` in `wrangler.jsonc` with that account's workers.dev subdomain (`npx wrangler whoami` shows which account you're on). Nothing here commits or pushes.

Production keeps the old URL: the Worker is still named `learn-mcp-step-18`. Staging is a second Worker, `learn-mcp-step-18-staging`.

## 1. Start clean

Nothing from the old step 18 should carry over.

```bash
npm install
npx wrangler delete learn-mcp-step-18
npx wrangler d1 delete learn-mcp-step-18-auth
npx wrangler kv namespace list        # find the old step 18 TENANT_KV id
npx wrangler kv namespace delete --namespace-id <old-step-18-kv-id>
npx wrangler workflows delete learn-mcp-step-18-sales-report   # if it exists
for q in order-imports order-imports-dlq events events-dlq; do npx wrangler queues delete learn-mcp-step-18-$q; done   # ignore "not found"
```

## 2. Create each environment's resources

Copy each printed id into `wrangler.jsonc` at the matching `REPLACE-with-...` value (`env.staging` or `env.production`).

```bash
for e in staging production; do
  w=learn-mcp-step-18; [ "$e" = staging ] && w=learn-mcp-step-18-staging
  npx wrangler d1 create $w-auth                 # -> env.<e>.d1_databases[0].database_id
  npx wrangler kv namespace create $w-tenant     # -> env.<e>.kv_namespaces[0].id
  for q in order-imports order-imports-dlq events events-dlq; do npx wrangler queues create $w-$q; done
done
npx wrangler d1 migrations apply learn-mcp-step-18-staging-auth --env staging --remote
npx wrangler d1 migrations apply learn-mcp-step-18-auth --env production --remote
npm run check:environments            # proves the two share nothing
```

## 3. Neon: production reuses your step 18 databases, staging gets new ones

Production: copy `.dev.vars.example` to `.dev.vars.production` and fill in the owner URLs of your existing step 18 shared and enterprise databases, a new `BETTER_AUTH_SECRET` (`openssl rand -base64 32`) and a new `REQUEST_STATE_KEY` (`openssl rand -base64 48`).

Staging: create two empty databases on the same Neon branches (no new branch needed):

```bash
DEV_VARS_FILE=.dev.vars.production npm run db:create-database -- --name stockroom_step18_staging
OWNER_DATABASE_URL="<enterprise owner URL from .dev.vars.production>" npm run db:create-database -- --name stockroom_step18_indus_staging
```

Copy `.dev.vars.production` to `.dev.vars.staging`, change the database name at the end of both owner URLs to the new ones, and use different `BETTER_AUTH_SECRET` and `REQUEST_STATE_KEY` values.

Then for each environment (production wipes the old data first):

```bash
DEV_VARS_FILE=.dev.vars.production npm run db:wipe                     # only prints which database
DEV_VARS_FILE=.dev.vars.production npm run db:wipe -- --yes
DEV_VARS_FILE=.dev.vars.production npm run db:wipe -- --db enterprise --yes
for e in production staging; do
  DEV_VARS_FILE=.dev.vars.$e npm run db:migrate:all                    # 0001 to 0017 on both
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
npx wrangler hyperdrive list                          # update the two old step 18 configs for production:
npx wrangler hyperdrive update <shared-id> --connection-string "$(cat .hd-production-shared.txt)" --caching-disabled
npx wrangler hyperdrive update <enterprise-id> --connection-string "$(cat .hd-production-enterprise.txt)" --caching-disabled
npx wrangler hyperdrive create learn-mcp-step-18-staging --connection-string "$(cat .hd-staging-shared.txt)" --caching-disabled
npx wrangler hyperdrive create learn-mcp-step-18-staging-enterprise --connection-string "$(cat .hd-staging-enterprise.txt)" --caching-disabled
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
curl -s https://learn-mcp-step-18.<your-c-subdomain>.workers.dev/healthz
```

Your production `/mcp` URL is `https://learn-mcp-step-18.<your-c-subdomain>.workers.dev/mcp`. Put it on the first line of `NOTES.md`.

## 6. Your data

Add the production URL as a connector in Claude, sign up, then:

```bash
DEV_VARS_FILE=.dev.vars.production npm run db:seed-company -- --email <your sign-up email> --remote --env production
DEV_VARS_FILE=.dev.vars.production npm run embed
```

Do the same for a staging test account with `.dev.vars.staging` and `--env staging`.

## 7. Run the cross-client test plan

Work through `TEST-PLAN.md` in claude.ai, Claude Desktop and ChatGPT against production. Screenshot a few passing rows in Claude (`claude.png`) and ChatGPT (`chatgpt.png`).

## 8. CI/CD

1. Copy `ci/step-18-cicd.yml` to `.github/workflows/step-18-cicd.yml` at the repository root.
2. In GitHub, Settings, Environments: create `staging` and `production`. On `production`, add yourself under "Required reviewers".
3. Secrets on both environments: `CLOUDFLARE_API_TOKEN` (a Cloudflare API token with Workers, D1, Queues, KV and Hyperdrive edit on the c account), `CLOUDFLARE_ACCOUNT_ID`, and the four `STAGING_*_DATABASE_URL` values from `.dev.vars.staging` (owner and connector, shared and enterprise). On `production` also `PRODUCTION_OWNER_DATABASE_URL`, `PRODUCTION_ENTERPRISE_OWNER_DATABASE_URL`, `ANTHROPIC_API_KEY` and `EVAL_MCP_TOKEN` (a fresh staging token before each release, see step 17's DEPLOY.md, section 7).
4. Variables: `STAGING_URL` and `PRODUCTION_URL` (no `/mcp`).
5. Push to `main`: tests, then staging. Run the workflow by hand for production: it waits for your approval.

No Anthropic API credits? Remove the "Eval gate" step and do the manual pass from step 17 before each release instead; say so in NOTES.md.

## 9. Practice rollback

Follow "Practice rollback" in `RELEASE.md` and write the times in NOTES.md.
