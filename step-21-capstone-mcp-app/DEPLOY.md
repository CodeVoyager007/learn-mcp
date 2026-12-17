# Deploying Stockroom Inventory (step 21)

Run everything from `step-21-capstone-mcp-app/`, in WSL (Ubuntu), on the Cloudflare account for steps 18 to 21 (your "c" account). First replace every `REPLACE-with-your-c-account-subdomain` in `wrangler.jsonc` with that account's workers.dev subdomain.

Production keeps the old URL: the Worker is still named `learn-mcp-step-21`. **Deploy production only.** The c account is at Cloudflare's free limit of 10 Hyperdrive configs and the Neon project is at its branch limit, so this step creates **no new Hyperdrive config and no new Neon branch**. It reuses your existing step 21 shared database and its Hyperdrive config, wiped and rebuilt with the new schema. This product needs one database (no enterprise tier), so the old step 21 enterprise config is left alone (or used for staging, section 10).

Stripe runs in **test mode only**: the server refuses a live key and live-mode webhook events.

## 1. Start clean (the old Worker and its sign-in database)

The old step 21 Worker had other Durable Object classes, queues and a KV namespace. Deleting the Worker clears its Durable Objects so the new classes start fresh.

```bash
npm install
npx wrangler login                                   # the c account
npx wrangler delete learn-mcp-step-21                # the old Worker; the name and URL come back on deploy
npx wrangler d1 delete learn-mcp-step-21-auth        # if it exists; ignore "not found"
npx wrangler kv namespace list                       # if an old step 21 KV namespace is listed, delete it:
npx wrangler kv namespace delete --namespace-id <old-step-21-kv-id>
npx wrangler queues list                             # delete any learn-mcp-step-21-* queues listed:
npx wrangler queues delete <queue-name>
npx wrangler workflows list                          # delete any learn-mcp-step-21-* workflow listed
```

## 2. Create production's sign-in database

```bash
npx wrangler d1 create learn-mcp-step-21-auth        # -> env.production.d1_databases[0].database_id in wrangler.jsonc
npx wrangler d1 migrations apply learn-mcp-step-21-auth --env production --remote
```

## 3. Neon: wipe and migrate your existing step 21 database

Copy `.dev.vars.example` to `.dev.vars.production`. Fill in `OWNER_DATABASE_URL` with the owner URL of your **existing** step 21 shared database (the one your current step 21 shared Hyperdrive config points at), a new `BETTER_AUTH_SECRET` (`openssl rand -base64 32`), a new `REQUEST_STATE_KEY` (`openssl rand -base64 48`) and `BETTER_AUTH_URL=https://learn-mcp-step-21.<your-c-subdomain>.workers.dev`.

```bash
DEV_VARS_FILE=.dev.vars.production npm run db:wipe                 # only prints which database
DEV_VARS_FILE=.dev.vars.production npm run db:wipe -- --yes        # drops everything in it
DEV_VARS_FILE=.dev.vars.production npm run db:migrate:all          # 0001 to 0004
DEV_VARS_FILE=.dev.vars.production npm run db:connector -- --out .hd-shared.txt
```

## 4. Hyperdrive: update the step 21 config you already have

```bash
npx wrangler hyperdrive list            # find the existing step 21 shared config
npx wrangler hyperdrive update <step-21-shared-id> --connection-string "$(cat .hd-shared.txt)" --caching-disabled
rm .hd-shared.txt
```

Put that id in `wrangler.jsonc` at `env.production.hyperdrive[0].id`. Do not run `hyperdrive create`.

## 5. Stripe (test mode)

1. In the Stripe dashboard, turn on **Test mode**. Developers, API keys: copy the secret key (`sk_test_...`) into `.dev.vars.production` as `STRIPE_SECRET_KEY`.
2. Create the two plans and get their price ids (prints ids only, never the key):

   ```bash
   DEV_VARS_FILE=.dev.vars.production npm run stripe:setup
   ```

   Put the two printed `price_...` ids in `wrangler.jsonc` under `env.production.vars` (`STRIPE_PRICE_PRO`, `STRIPE_PRICE_TEAM`). You can reuse the step 20 prices if you made them in the same Stripe account.
3. Developers, Webhooks, **Add endpoint** (still in test mode): URL `https://learn-mcp-step-21.<your-c-subdomain>.workers.dev/stripe/webhook`, events `checkout.session.completed`, `customer.subscription.updated`, `customer.subscription.deleted`. Copy its signing secret (`whsec_...`) for the next section.

## 6. Test, set secrets, deploy

```bash
npm run typecheck && npm run check:architecture && npm run check:environments
npx wrangler secret put BETTER_AUTH_SECRET --env production
npx wrangler secret put REQUEST_STATE_KEY --env production
npx wrangler secret put STRIPE_SECRET_KEY --env production       # the sk_test_ key
npx wrangler secret put STRIPE_WEBHOOK_SECRET --env production   # the whsec_ signing secret
npm run deploy:production
curl -s https://learn-mcp-step-21.<your-c-subdomain>.workers.dev/healthz    # "environment":"production","version":"2.0.0"
```

Your `/mcp` URL is `https://learn-mcp-step-21.<your-c-subdomain>.workers.dev/mcp`. Put it on the first line of `NOTES.md`.

`npm test` needs a dev database in `.dev.vars` (a Postgres with the migrations applied). If you have none, CI runs the same suite on a throwaway Postgres (section 9).

## 7. Two sample companies with data

1. Add the URL as a connector in Claude and sign up with your main account. That makes your first company, with you as its manager.
2. Sign up again with a second account (another email) in a private window. That makes the second company.
3. Fill both with the demo stockroom:

```bash
DEV_VARS_FILE=.dev.vars.production npm run db:seed-company -- --email <first email> --env production --remote
DEV_VARS_FILE=.dev.vars.production npm run db:seed-company -- --email <second email> --env production --remote
```

4. For a staff account: from the first account ask Claude "Invite <third email> as staff", then accept the invite from that email.

## 8. Try it in Claude and ChatGPT

- "How's the stockroom?" opens the inventory dashboard.
- "What's running low?" opens the stock table.
- "What should we order this week?" opens the reorder form. Add a supplier's lines, then submit.
- "Show PO-0002" opens the purchase-order card. As the manager, "Approve PO-0002" asks for the order number first.
- "What's my plan?" opens the plan screen.

Screenshots for `claude.png` and `chatgpt.png`: at least three different screens from these, in each client.

## 9. CI/CD

Copy `ci/step-21-cicd.yml` to `.github/workflows/step-21-cicd.yml` at the repository root. Its test job needs no secrets and runs the whole suite on a local Postgres. The staging and production jobs need the secrets below and a staging environment (section 10); without staging, delete those two jobs before copying.

CI secrets (Settings, Environments): `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `STAGING_OWNER_DATABASE_URL`, `STAGING_APP_DATABASE_URL`, `PRODUCTION_OWNER_DATABASE_URL`, `ANTHROPIC_API_KEY`, `EVAL_MCP_TOKEN`; variables `STAGING_URL` and `PRODUCTION_URL`.

## 10. Staging (optional, still no new Hyperdrive or branch)

Staging can reuse the old step 21 **enterprise** Hyperdrive config, pointed at a new database on your existing step 21 branch:

```bash
DEV_VARS_FILE=.dev.vars.production npm run db:create-database -- --name stockroom_step21_staging
cp .dev.vars.production .dev.vars.staging    # then change OWNER_DATABASE_URL's database name to stockroom_step21_staging,
                                             # and BETTER_AUTH_URL to the -staging URL
DEV_VARS_FILE=.dev.vars.staging npm run db:migrate:all
DEV_VARS_FILE=.dev.vars.staging npm run db:connector -- --out .hd-staging.txt
npx wrangler hyperdrive update <old-step-21-enterprise-id> --connection-string "$(cat .hd-staging.txt)" --caching-disabled
rm .hd-staging.txt
npx wrangler d1 create learn-mcp-step-21-staging-auth     # -> env.staging.d1_databases[0].database_id
npx wrangler d1 migrations apply learn-mcp-step-21-staging-auth --env staging --remote
```

Put the enterprise config's id at `env.staging.hyperdrive[0].id`, set the staging secrets with `--env staging`, add a second Stripe webhook endpoint for the staging URL, and `npm run deploy:staging`.

## 11. For a ChatGPT directory listing

Set `"UPGRADE_LINKS": "hide"` in `env.production.vars` and deploy again: limits stay, upgrade links and `upgrade_plan` go (see `DISTRIBUTION.md`). Keep it on `"show"` for your grading screenshots.
