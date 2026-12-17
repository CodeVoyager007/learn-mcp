# Deploying step 20

Run everything from `step-20-billing-and-distribution/`, in WSL (Ubuntu), on the Cloudflare account for steps 18 to 21 (your "c" account). First replace every `REPLACE-with-your-c-account-subdomain` in `wrangler.jsonc` with that account's workers.dev subdomain (`npx wrangler whoami` shows which account you're on). Nothing here commits or pushes.

Production keeps the old URL: the Worker is still named `learn-mcp-step-20`. **Deploy production only.** The c account is at Cloudflare's free limit of 10 Hyperdrive configs and the Neon project is at its branch limit, so this step creates no new Hyperdrive config, no new Neon branch and no staging copy. It reuses and updates your existing step 20 Hyperdrive configs and Neon databases. Skip `env.staging` entirely.

Stripe runs in **test mode only**: the server refuses a live key, and refuses live-mode webhook events.

## 1. Start clean (Worker, D1, KV, queues)

```bash
npm install
npx wrangler delete learn-mcp-step-20                  # the old Worker; the name and URL come back on deploy
npx wrangler d1 delete learn-mcp-step-20-auth
npx wrangler kv namespace list                         # find the old step 20 TENANT_KV id
npx wrangler kv namespace delete --namespace-id <old-step-20-kv-id>
npx wrangler workflows delete learn-mcp-step-20-sales-report   # if it exists
for q in order-imports order-imports-dlq events events-dlq; do npx wrangler queues delete learn-mcp-step-20-$q; done   # ignore "not found"
```

## 2. Create production's own resources

Copy each printed id into `wrangler.jsonc` at the matching `REPLACE-with-...` value under `env.production`.

```bash
npx wrangler d1 create learn-mcp-step-20-auth             # -> env.production.d1_databases[0].database_id
npx wrangler kv namespace create learn-mcp-step-20-tenant # -> env.production.kv_namespaces[0].id
for q in order-imports order-imports-dlq events events-dlq; do npx wrangler queues create learn-mcp-step-20-$q; done
npx wrangler d1 migrations apply learn-mcp-step-20-auth --env production --remote
```

## 3. Neon: wipe and migrate your existing step 20 databases

Copy `.dev.vars.example` to `.dev.vars.production` and fill in the owner URLs of your **existing** step 20 shared and enterprise databases (the ones your current step 20 Hyperdrive configs point at), a new `BETTER_AUTH_SECRET` (`openssl rand -base64 32`) and a new `REQUEST_STATE_KEY` (`openssl rand -base64 48`). Stripe values come in section 5.

```bash
DEV_VARS_FILE=.dev.vars.production npm run db:wipe                     # only prints which database
DEV_VARS_FILE=.dev.vars.production npm run db:wipe -- --yes
DEV_VARS_FILE=.dev.vars.production npm run db:wipe -- --db enterprise --yes
DEV_VARS_FILE=.dev.vars.production npm run db:migrate:all              # 0001 to 0018 on both (0018 is billing)
DEV_VARS_FILE=.dev.vars.production npm run db:connector
DEV_VARS_FILE=.dev.vars.production npm run db:connector -- --db enterprise
```

## 4. Hyperdrive: update the two step 20 configs you already have

```bash
DEV_VARS_FILE=.dev.vars.production npm run db:connector -- --out .hd-shared.txt
DEV_VARS_FILE=.dev.vars.production npm run db:connector -- --db enterprise --out .hd-enterprise.txt
npx wrangler hyperdrive list            # find the existing step 20 shared and enterprise configs
npx wrangler hyperdrive update <step-20-shared-id> --connection-string "$(cat .hd-shared.txt)" --caching-disabled
npx wrangler hyperdrive update <step-20-enterprise-id> --connection-string "$(cat .hd-enterprise.txt)" --caching-disabled
rm .hd-*.txt
```

Put the two ids in `wrangler.jsonc` under `env.production.hyperdrive`. Do not run `hyperdrive create`.

## 5. Stripe (test mode)

1. In the Stripe dashboard, turn on **Test mode**. Developers, API keys: copy the secret key (`sk_test_...`). Put it in `.dev.vars.production` as `STRIPE_SECRET_KEY`.
2. Create the two plans and get their price ids (prints ids only, never the key):

   ```bash
   DEV_VARS_FILE=.dev.vars.production npm run stripe:setup
   ```

   Put the two printed `price_...` ids in `wrangler.jsonc` under `env.production.vars` (`STRIPE_PRICE_PRO`, `STRIPE_PRICE_TEAM`).
3. Developers, Webhooks, **Add endpoint** (still in test mode): URL `https://learn-mcp-step-20.<your-c-subdomain>.workers.dev/stripe/webhook`, events `checkout.session.completed`, `customer.subscription.updated`, `customer.subscription.deleted`. Copy its **signing secret** (`whsec_...`).

## 6. Test, set secrets, deploy

```bash
npm run typecheck && npm test && npm run check:architecture
npx wrangler secret put BETTER_AUTH_SECRET --env production
npx wrangler secret put REQUEST_STATE_KEY --env production
npx wrangler secret put STRIPE_SECRET_KEY --env production       # the sk_test_ key
npx wrangler secret put STRIPE_WEBHOOK_SECRET --env production   # the whsec_ signing secret
npm run deploy:production
curl -s https://learn-mcp-step-20.<your-c-subdomain>.workers.dev/healthz    # version 1.2.0
```

Your `/mcp` URL is `https://learn-mcp-step-20.<your-c-subdomain>.workers.dev/mcp`. Put it on the first line of `NOTES.md`.

## 7. Your data

Add the URL as a connector in Claude, sign up, then:

```bash
DEV_VARS_FILE=.dev.vars.production npm run db:seed-company -- --email <your sign-up email> --remote --env production
DEV_VARS_FILE=.dev.vars.production npm run embed
```

## 8. Try the billing in Claude and ChatGPT

1. Ask "What's my plan?": `get_my_plan` shows Free, 300 units.
2. Hit the limit quickly: ask for a sales report for last year. On Free it asks you to confirm 50 units; confirm a few, or make several calls. When the units run out, the next call says "Monthly limit reached" with the plans link.
3. Ask "Upgrade to Pro". In Claude this opens Stripe Checkout in your browser (URL-mode elicitation); in ChatGPT you get the link. Pay with Stripe's test card `4242 4242 4242 4242`, any future date, any CVC.
4. Ask "What's my plan?" again: Pro, 5,000 units.

Screenshots for `claude.png` and `chatgpt.png`: the limit message, and `get_my_plan` after the test upgrade.

## 9. For a ChatGPT directory listing

Set `"UPGRADE_LINKS": "hide"` in `env.production.vars` and deploy again: limits stay, upgrade links and `upgrade_plan` go (see `DISTRIBUTION.md`). Keep it on `"show"` for your grading screenshots.

## 10. CI/CD (optional)

`ci/step-20-cicd.yml` works as in step 18. Copy it to `.github/workflows/`. Its staging job needs staging resources, which this step doesn't create, so run only its test job (or delete the staging and production jobs before copying).
