# Tenancy decision record (step 07)

Stockroom sells to many small distributors on a shared plan, and to one large retailer that insists on its own database. One deployment of this MCP server must serve all of them, and no company may ever see another's data.

## The three isolation models

| | Shared schema with RLS (pool) | Schema per company (bridge) | Database or Neon project per company (silo) |
| --- | --- | --- | --- |
| **How it works** | One set of tables. Every row has `org_id`. Forced row-level security filters by the company set for the transaction. | One Postgres schema per company (`tenant_abc.orders`), the same tables in each. The connection sets `search_path`. | Each company gets its own database, or its own Neon project with its own compute. |
| **Isolation** | Logical. One missing policy or one role with `BYPASSRLS` leaks everything, so it needs RLS forced, a connector role without `BYPASSRLS`, and tests. | Logical. A wrong `search_path` or a query that names another schema leaks. RLS is usually dropped, so there is one wall, not two. | Physical. A bug in one company's query can't reach another's rows, because they are not in that database at all. |
| **Cost** | Lowest. One compute, one set of connections, one Hyperdrive config. | Low. Same compute, but the catalog grows with every company. | Highest per company: a database, a connector role, a Hyperdrive config and (as a project) its own compute. Neon's scale to zero keeps an idle one cheap. |
| **Migrations** | Run once. | Run once per schema. Thousands of schemas make each migration slow and partial failures likely. | Run once per database. Needs a script that loops over every tenant database and records where it got to. |
| **Noisy neighbours** | All companies share one compute. One heavy company slows everyone; per-company limits (step 20) are the fix. | Same as pool: shared compute. | None between companies: each project has its own compute and its own limits. |
| **Backups and restore** | One backup. Restoring one company means copying its rows out of a restored branch. | Per-schema dump is possible, but restore is still manual. | Per company. Point-in-time restore of one company never touches another. |
| **Compliance** | Hard to promise "your data is in its own store", or a region per company. | Slightly easier to export or delete one company. | Easy: its own database, its own region if needed, delete the project to close the company. |
| **Fits** | Many small companies on the shared plan. | Rarely the best choice on Neon: it carries the migration cost of a silo without its isolation. | A few large or regulated companies that pay for it. |

## Decision

- **Shared tier (default): shared schema with forced row-level security**, as built in step 6. Every new company starts here.
- **Enterprise tier: a dedicated Neon database** for a company that pays for it or must comply. It runs the same numbered migrations, has its own `stockroom_app` connector role (created in SQL, no `BYPASSRLS`, no superuser membership) and keeps forced RLS on, so a dedicated company still has two walls inside its own database. It is reached through its own Hyperdrive config, with caching off.
- **Schema per company: not used.** On Neon it gives most of the migration cost of a silo with no extra isolation over pool.
- **One tenant router** turns the tenant context into the right database connection. Tools get the same `forTenant` function on both tiers and never learn which tier they are on.

## Where the server touches company data, and how each gets the tenant

The tenant context `{ orgId, userId, role, tier, requestId }` is resolved once in `/mcp`, from the verified token plus a fresh membership and tier lookup, and handed to the server factory. Nothing below reads a company or user from tool input.

| Place | Today (step 6) | Step 7 |
| --- | --- | --- |
| `describe_schema`, `answer_business_question`, `compare_designs` | `forTenant` on the shared Hyperdrive | `forTenant` from the tenant router, so shared or dedicated without the tool knowing |
| `list_orders`, `get_sales_summary`, `create_order` | same | same |
| `list_company_members` (D1) | `WHERE organizationId = tenant.orgId`, admin check from the per-request role | unchanged |
| New: `list_my_companies` (D1) | n/a | the caller's own memberships only, by `tenant.userId` |
| New: `get_company_settings`, `update_company_settings` | n/a | Neon `company_settings` under RLS in the company's own database, cached in KV at `org:<orgId>:settings` |
| New: `invite_member`, `remove_member` | n/a | Better Auth organization API, always with `tenant.orgId`, admin only |
| New: resources `stockroom://company/settings` and `stockroom://orders/{order_no}` | none in step 6 | read through the same tenant router, so another company's order number reads as "not found" |
| New: prompt `monthly_sales_review` | none in step 6 | its text is built from the caller's own company settings only |
| KV | none in step 6 | every key built by `tenantKey(ctx, ...)`, so it starts with `org:<orgId>:` |
| Logs | Postgres code and message only | plus `orgId` and `requestId`, never rows, parameters or connection strings |
| Later steps | n/a | `tenantObjectName(ctx)` for Durable Objects and `TenantEnvelope` for queues, Workflows, tasks and events

## Cross-tenant test results

Run on 2026-12-01 against the `step-07-dev` branches of both Neon projects: **162 of 162 tests pass** (10 files, typecheck clean). The 107 tests from step 6 still pass.

`tests/tenancy/cross-tenant.test.ts` (23 tests) uses two companies: one shared tier, one enterprise tier on its own database. Each gets the demo sales plus markers only it has (a customer, product, order and settings value). Then it runs in both directions:

| Attempt | Result |
| --- | --- |
| Every read tool (describe_schema, all 10 questions, all 5 comparisons, 4 list_orders filter sets, 3 summaries, members, my companies, settings) | No marker of the other company appears |
| The order resource with the other company's order number | Not found, same as a missing order |
| create_order with the other company's customer id or SKU | Not found, nothing written |
| A signed token naming the other company | 403 |
| remove_member with the other company's admin | "Not a member of this company", nothing removed |
| A value planted in KV under the other company's key | Never served to this company |
| A connector query with no WHERE clause, shared database | Only the company that is set |
| The shared company routed to the enterprise database | Sees 0 rows (RLS in the dedicated database too) |
| No company set, either database | Sees 0 rows |
| An enterprise member removed, an enterprise admin demoted | Refused on the very next call |
| A company with no tenants row | 403, never sent to shared |
| Tool inputs naming a company or user, extra keys | None exist, extra keys refused |
| Prompts | Not offered (-32601) |

Positive checks prove each company sees its own markers, so a leak would show.

**Planted bugs (5 of 5 caught):** router ignores the tier; cache key without the company; remove_member across companies; no tenants row defaults to shared; no membership check. See NOTES.md for which tests caught each.
