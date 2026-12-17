# Release checklist

## Before the release

- [ ] All changes merged to `main`; CI is green (tests, architecture check, environments check).
- [ ] Version bumped in `package.json` and `src/release.ts` (same value), with a CHANGELOG.md entry. Patch for fixes, minor for new tools or fields, major for a change that breaks a client (renamed tool, removed argument).
- [ ] New migrations reviewed: they only add (new tables, columns, indexes), so the previous release still works on the migrated database during the rollout and after a rollback.
- [ ] Staging deployed by CI from `main`; `/healthz` on staging shows the new version.
- [ ] The cross-tenant suite passed against the staging database (CI does this before staging and again before production).
- [ ] `EVAL_MCP_TOKEN` (production GitHub environment secret) refreshed with a new staging token, then the production workflow run started; the eval gate passed.
- [ ] The manual pass on staging in Claude and ChatGPT (`evals/manual-pass.md`), at least the screen rows, with the totals in NOTES.md.

## The release: gradual rollout

CI's production job deploys straight to 100%. For a riskier release, do it by hand in stages instead:

```bash
npm run release:upload                          # uploads the new version without serving it; note its version id
npx wrangler versions list --env production     # the old and the new version ids
npx wrangler versions deploy <new-id>@10% <old-id>@90% --env production
# watch for 15 minutes (below), then
npx wrangler versions deploy <new-id>@50% <old-id>@50% --env production
npx wrangler versions deploy <new-id>@100% --env production
```

Durable Objects keep one class per Worker, so the two versions share them during the rollout: the release must not change a Durable Object's stored data in a way the old version can't read.

## What to watch after each stage

- Workers Logs: `event = tool_call` with `outcome = failed`, and any `tenant transaction failed` lines. A rise compared with before the release means stop.
- Traces: the slowest requests; a new slow `db.transaction` or `mcp.tool` span.
- Metrics: error rate and CPU time.
- Billing: `stripe event failed` and `stripe webhook refused` lines, and Stripe's own webhook page (test mode) for failed deliveries.
- `/healthz`: which version answers.

## Rollback

```bash
npx wrangler rollback --env production          # back to the previous version, at once
# or, during a gradual rollout:
npx wrangler versions deploy <old-id>@100% --env production
```

Then check `/healthz` shows the old version. A rollback moves only the Worker code: database migrations stay, which is why they must only add. Write what happened in CHANGELOG.md.

## Practice rollback (once, before the first real release)

1. Bump to 2.0.1 (a CHANGELOG line "practice release"), deploy to production.
2. `curl <production>/healthz` shows 2.0.1.
3. `npx wrangler rollback --env production`.
4. `curl <production>/healthz` shows 2.0.0 again. Note the times in NOTES.md.
