# Environments, releases and rollback

Three environments, each with its own Worker name, database and bindings. A
deploy to one never touches another.

| | Dev (`npm run dev`) | Staging (`--env staging`) | Production (default) |
| --- | --- | --- | --- |
| Worker | local `workerd` on `localhost:8787` | `learn-mcp-step-18-staging` | `learn-mcp-step-18` |
| Public URL | `http://localhost:8787/mcp` | `https://learn-mcp-step-18-staging.ayeshamughal2162c.workers.dev/mcp` | `https://learn-mcp-step-18.ayeshamughal2162c.workers.dev/mcp` |
| D1 | local, from `migrations/` | `learn-mcp-step-18-staging-auth` | `learn-mcp-step-18-auth` |
| Neon | local Postgres (`stockroom_step18_dev`) or a Neon dev branch | a staging Neon database (`stockroom_step18_staging_dev`) | `stockroom_step18_dev` + `stockroom_step18_indus_dev` |
| Queues | none (local) | `learn-mcp-step-18-staging-*` | `learn-mcp-step-18-*` |
| Workflow | local | `learn-mcp-step-18-staging-sales-report` | `learn-mcp-step-18-sales-report` |
| Durable Objects | local | staging's own objects | production's own objects |
| Secrets | `.dev.vars` (gitignored) | `wrangler secret put --env staging` | `wrangler secret put` |

Nothing is shared between staging and production: separate D1, separate Neon,
separate KV, separate queues, separate Workflows, separate DO namespaces. A
staging test can never see a customer row.

## Status on this machine (honest)

- **Production and staging are both deployed** and answer `401` with the correct
  OAuth metadata at `/mcp`; `scripts/smoke.ts` passes 4/4 on both.
- **Staging has its own resources**: D1 `learn-mcp-step-18-staging-auth`, the
  two staging Hyperdrive configs (`learn-mcp-step-18-staging`,
  `learn-mcp-step-18-staging-indus`), its own KV, queues and
  `learn-mcp-step-18-staging-sales-report` Workflow, plus all three secrets.
- **A custom domain is not attached**: none was available for this account, so
  the `workers.dev` address is the live URL. Adding one is a dashboard step
  (Workers → Custom Domains) and needs a zone on the same account.
- **Both environments hold seeded demo data** (170 orders, 18 products, 16
  customers). The production demo account is `ayesha.demo@example.com`; it and
  the owner's company each have the `alpha` policy documents (19 passages) and
  the 18 product descriptions embedded with `bge-m3`, generated through Workers
  AI on 2026-12-06 and verified with a live `search_sales_policy` /
  `find_products` call (NOTES.md, Evidence). Staging's login
  (`staging-demo@example.com`) has the same seeded data and embeddings.

## Commands

```bash
# Local
npm run dev

# Staging (builds the React pages and the widgets first)
npm run deploy:staging          # CLOUDFLARE_ENV=staging npm run build && wrangler deploy

# Production
npm run build && npx wrangler deploy

# Secrets, per environment
npx wrangler secret put BETTER_AUTH_SECRET
npx wrangler secret put CONFIRM_KEY
npx wrangler secret put WEBHOOK_SEAL_KEY
npx wrangler secret list
```

`npm run deploy` in this step targets staging on purpose: the release flow is
staging first, production second, and never the other way round.

## CI/CD

`.github/workflows/step-18-deploy.yml`:

1. **Tests** (every push and pull request touching this step): the step 17
   suite and `scripts/check-architecture.sh` against a pgvector Postgres
   service.
2. **Staging deploy** (pushes to `main`, after tests): `wrangler deploy
   --env staging`, then the cross-tenant suite against the staging Neon
   project. If either fails, the workflow stops.
3. **Production deploy** (manual `workflow_dispatch` with an approval
   environment named `production`): re-runs the automated eval pass-rate gate,
   then `wrangler deploy`. The job uses a GitHub Environment with required
   reviewers, so nothing reaches production without a human click.

Secrets used by CI: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, and (for
the eval gate) `ANTHROPIC_API_KEY` as a repository secret. Never in the repo.

## Release checklist

Before every production release:

- [ ] `npm test` green locally; the cross-tenant suite included.
- [ ] `bash scripts/check-architecture.sh` green.
- [ ] Staging deploy green and the cross-client test plan (TEST-PLAN.md) run
      against staging.
- [ ] Changelog entry: what changed, which tools' descriptions changed (the
      contract test in `test/contract.test.ts` fails on a silent wording
      change for that reason), migrations applied.
- [ ] Neon migrations applied to the production branches **before** the Worker
      deploy (`npm run db:migrate`), so the old Worker never sees a missing
      column.
- [ ] Deploy with a version: `npx wrangler versions upload`, then a gradual
      rollout (`npx wrangler versions deploy <version>@10%`), watching the
      `tool_call` lines' `outcome` and `durationMs` for one hour.

Rollback (practised in this step):

```bash
npx wrangler versions list
npx wrangler versions deploy <previous-version-id>@100%   # one step, no rebuild
```

The previous Version keeps its bindings; D1 and Neon migrations are additive,
so the old code keeps working against them. A breaking migration is deployed
behind a new column / dual write, never by dropping one first.

## After each release, watch

- Workers Logs: `"tool_call"` lines with `outcome` other than `ok`, and their
  `durationMs` against the day before.
- Traces: the `neon transaction` span's share of each tool's time.
- Workflows: runs stuck in `wait for approval` longer than expected, and
  `report_refused` lines.
- Queues: `learn-mcp-step-18-order-imports` backlog and DLQ depth.
- D1: auth errors (401/403) in the log lines.
