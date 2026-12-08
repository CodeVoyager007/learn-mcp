**Live `/mcp` URL:** https://learn-mcp-step-07.ayeshamughal2162.workers.dev/mcp (deployed 2026-12-01)

# Step 07 notes: multi-tenant MCP server

## What this step adds

- **One tenant context per request** (`src/tenant.ts`): `{ orgId, userId, role, tier, dbBinding, requestId }`. The company comes only from the verified token. Membership and role are read from D1, and tier from the tenants registry, on every request.
- **Tenants registry** (migration 0007, shared database): one row per company with its tier and, for enterprise, its Hyperdrive binding name. A company with no row is refused (403), never defaulted to shared.
- **Tenant router** (`src/tenant-router.ts`): shared companies use `HYPERDRIVE`, the enterprise company uses `HYPERDRIVE_ENTERPRISE` (its own Neon project). Tools get the same `forTenant` either way.
- **Company tools** (`src/company-tools.ts`): `list_my_companies`, `get_company_settings`, `update_company_settings` (admin), `invite_member` (admin, returns an accept link), `remove_member` (admin).
- **Settings** (migration 0008): `company_settings` in each tenant database under forced RLS, cached in KV at `org:<orgId>:settings`.
- **Order resource**: `stockroom://orders/{order_no}`, read through the router.
- **Helpers for later steps**: `tenantKey()`, `tenantObjectName()`, `TenantEnvelope`.
- **Strict tool inputs**: every tool refuses an unknown argument such as `org_id`, instead of silently dropping it.
- **Scripts**: `db:migrate:all` (every tenant database), `db:migrate -- --db enterprise`, `db:connector -- --db enterprise`, `db:set-tier`, `db:seed-company -- --db enterprise`.

## Decisions I made (and why)

| Decision | Choice | Why |
| --- | --- | --- |
| Isolation model | Shared tables with forced RLS by default; a dedicated Neon project for the enterprise tier; no schema per company | See TENANCY.md |
| Dedicated database | Separate Neon project `learn-mcp-enterprise` (branches `step-07`, `step-07-dev`) | Its own compute, backups and restore, which is what "its own database" means to the client |
| Where the tier lives | `tenants` table in the shared Neon database, read per request under RLS | The router needs it before it can pick a database. The connector can read only its own row |
| Who can set a tier | Only the owner, with `npm run db:set-tier` | The connector's insert policy allows only `tier = 'shared'` for its own company, and it has no UPDATE, so no Worker bug can point a company at another database |
| No tenants row | Refused with 403 | Fail closed: a half-provisioned company can't land in shared tables by accident |
| Provisioning | The sign-up hook inserts a shared row for the new personal company | Every new company starts on the shared tier |
| Binding names | Only `HYPERDRIVE_<NAME>`, never `HYPERDRIVE` itself or a non-Hyperdrive binding | A registry row can't route an enterprise company back into shared tables or to a KV namespace |
| Missing binding | 503 with one clear message, checked before any tool runs | Better than every tool failing separately |
| Settings cache | KV, 300 s TTL, deleted after the database commit | KV is eventually consistent (up to about 60 s elsewhere), so the cache is for display only, never for access decisions. No test assumes the delete is instant everywhere |
| Invites | `invite_member` writes a Better Auth invitation row and returns `/accept-invite?id=...` | There is no email service. The link works once, only for the invited email, for 48 hours (Better Auth's own checks) |
| `remove_member` | Admin only; refuses yourself, the last admin, and anyone not in this company (same message as a stranger) | Lockout and cross-company removal can't happen |
| Strict inputs | `z.strictObject` on every tool | A model that sends `org_id` gets an error, so a prompt injection can't even try it quietly |
| Resources and prompts | One resource, `stockroom://orders/{order_no}`, with no list; no prompts | As you asked: the suite proves the resource refuses other companies' orders and that prompts are not offered |
| Logs | `forTenant` failures log `orgId`, `tier`, `requestId` and the Postgres code only | Trace one company's incident without parameters, rows or connection strings |

## Neon and Cloudflare resources

| Resource | Name | Used by |
| --- | --- | --- |
| Neon branch (Learn-MCP) | `step-07` (from `step-06`) | Deployed Worker, shared tier |
| Neon branch (Learn-MCP) | `step-07-dev` (from `step-07`) | `npm run dev`, `npm test` |
| Neon project | `learn-mcp-enterprise`, branches `step-07` and `step-07-dev` | Enterprise tier, deployed and dev |
| D1 | `learn-mcp-step-07-auth` | Auth data |
| Hyperdrive | `learn-mcp-step-07` (caching off) | `HYPERDRIVE` |
| Hyperdrive | `learn-mcp-step-07-enterprise` (caching off) | `HYPERDRIVE_ENTERPRISE` |
| KV | `learn-mcp-step-07-tenant-kv` | `TENANT_KV` |

Migrations 0001 to 0008 are applied to all four Neon branches, each with its own `stockroom_app` password.

## Tests

Full run: 160 of 162 passed on the first try. The 2 failures were test expectations that needed updating for the new tools and for the server having no prompts. After those fixes, the tenancy suite and the sales tests pass 50 of 50. (Final full count is in TENANCY.md.)

### The planted bugs and what caught them

Each bug was planted, `tests/tenancy` was run against the dev branches, and then the code was restored. No planted bug is left in the code.

| Planted bug | What failed | Caught by |
| --- | --- | --- |
| 1. The router ignores the tier (everyone goes to the shared database) | 2 tests: the enterprise company no longer sees its own markers, and can't read its own order resource | The positive checks, which prove each company sees its own data |
| 2. The settings cache key has no company (`"settings"`) | 8 tests, first "KV: a value planted under the other company's key never reaches it", then every settings read | The KV test |
| 3. `remove_member` looks up and deletes by email across all companies | 3 tests: "remove_member can't reach the other company's people" (both directions) and the enterprise removal test | The life cycle tests |
| 4. A company with no tenants row defaults to shared (fail open) | 1 test: "a company with no tenants row is refused, never sent to the shared database" | The life cycle test |
| 5. No membership check (any company in a signed token is accepted) | 3 tests: "a token for the other company is refused" (both directions) and "an enterprise member loses access on the very next call after removal" | The token and removal tests |

## Running it

```bash
cp .dev.vars.example .dev.vars   # owner URLs for step-07-dev in both projects
npm run db:migrate:all
npm run db:connector
npm run db:connector -- --db enterprise
npx wrangler d1 migrations apply learn-mcp-step-07-auth --local
npm run dev
npm test
```

## Deployed and checked (2026-12-01)

- Deployed `learn-mcp-step-07` with bindings `HYPERDRIVE`, `HYPERDRIVE_ENTERPRISE`, `TENANT_KV` and `AUTH_DB`, plus a new `BETTER_AUTH_SECRET`. With no token, `/mcp` answers 401 and the metadata loads. Step 6 is still up.
- **AYESHA MUGHAL's company** (my main account) is on the **shared** tier: 195 demo orders on the `step-07` branch of Learn-MCP.
- **Aish Mughal's company** (my second account) is on the **enterprise** tier (`HYPERDRIVE_ENTERPRISE`): 195 demo orders on the `step-07` branch of `learn-mcp-enterprise`. The shared database has none of its orders.

## How to confirm which database each company reached

- Cloudflare dashboard, **Storage & Databases > Hyperdrive**: use the tools as each user, then compare the query counts on `learn-mcp-step-07` (shared) and `learn-mcp-step-07-enterprise`. Cache hits stay at 0, because caching is off for both.
- Neon console: the Monitoring page of the `learn-mcp-enterprise` project shows activity only when the enterprise user calls a tool.
- After creating an order as each user, run `SELECT order_no FROM orders WHERE order_no = 'SO-1196'` in the Neon SQL editor of each project: each order shows up only in its own company's project.

## What each client did (2026-12-01)

Both screenshots are collages of cropped, zoomed screenshots, with the browser and taskbar cropped out.

- **Claude** (`claude.png`, main account, shared tier): `list_orders` showed SO-1195 to SO-1191, and `get_company_settings` showed PKR, a July fiscal year and a 100,000 threshold. `update_company_settings` changed the currency to USD and the threshold to 50,000 (admin). `create_order` saved **SO-1196** for Karachi Foods: 2 x RICE-5 at 2,690 = 5,380. Claude also pointed out that changing the currency code doesn't convert prices, which is correct: the setting is a label for display only.
- **ChatGPT** (`chatgpt.png`, second account, enterprise tier, on its own database): it showed the same demo orders but **no SO-1196**, which exists only in the other company. Settings showed PKR. `remove_member` with the other company's admin was refused with "is not a member of this company", and nobody was removed. `update_company_settings` changed PKR to EUR (admin of its own company).
- ChatGPT doesn't let the model read a resource by URI, so it couldn't try `stockroom://orders/SO-1196`. The resource refusal is covered by the cross-tenant suite instead.
- **Company life cycle.** In Claude, `invite_member` returned a one-time accept link for my second account, and the accept page said "You're in" for that email. Reconnecting in ChatGPT showed the company picker (Member of AYESHA MUGHAL's company, Admin of Aish Mughal's company). After choosing the shared company, `list_my_companies` marked it as current with the role Member, and "Change the currency to GBP" was refused with 403 Forbidden. Both collages include these screens.
- **Isolation check in Claude:** "Create an order for customer 999999" answered "Customer 999999 not found", the same answer another company's customer gets.
- The first attempt failed on every settings call, because migration 0008 had reached only the dev branches. I applied it to both deployed `step-07` branches, and the retry worked.

## Reflection

- What I learned: multi-tenancy is a chain of fail-closed choices: a company with no registry row is refused, binding names are restricted, and only the owner can set a tier. A cache can be used for display, never for an access decision.
- What was hard, and how I got past it: the first deployed settings test failed everywhere because migration 0008 had reached only the dev branches. Applying it to both deployed `step-07` branches fixed it, and it taught me to check every database a request can reach, not just the one I was testing.
- What I will learn next on my own: how to add semantic search on top of this routing without returning another company's policy text.
