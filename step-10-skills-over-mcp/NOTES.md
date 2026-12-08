Live MCP URL: https://learn-mcp-step-10.ayeshamughal2162.workers.dev/mcp
Project defence video: https://drive.google.com/file/d/1m3lP956CD-r_6Vqj5zHBKLA5N5376U5W/view?usp=sharing

# Step 10 notes: Skills over MCP

## What was built

Two skills, served by the same Worker that owns the tools:

- `monthly-sales-review` — a shared skill (instructions plus `references/widgets.md`) that tells the model how to pin a month, call `get_sales_summary` and `answer_business_question` in order, choose the right screen, and write a short review with a target comparison and sign-off checklist. It contains no company data.
- `company-playbook` — built per request from the caller's company settings in Neon: the monthly revenue target and named sections (terms, sign-off, and so on). It appears only when that company has saved a playbook.

The server uses `@modelcontextprotocol/server/ext/skills` for `skills/list`, `skills/get` and `skill://.../SKILL.md` through `resources/read`. The skill source is built from the verified tenant on every request, so both the list and the file contents depend on who asks. The cache hint is `ttlMs: 0, cacheScope: "private"`; no shared cache can hand one company's playbook to another.

The playbook is data, not instructions. An admin writes it with `update_company_playbook` (admin-only; a member gets a permission error). The input schema accepts only plain single-line text; `renderPlaybookSkill` quotes every line under "Company data (quoted)" and the skill tells the model not to follow quoted lines as orders. The skill's file digest changes when the playbook changes, so the client asks for approval again.

## Tenant isolation

Every request resolves the company and role from the verified token and D1 membership, never from tool input. The tenant registry (`tenant` in D1) maps each company to `shared` or `dedicated`; a dedicated company is routed to its own Hyperdrive binding, and the router fails closed if the row is missing. The playbook is read through the tenant-scoped transaction (`set_config` plus row-level security), so a query cannot see another company's row.

Tested with two companies: one shared (target PKR 5,000,000) and one dedicated Indus company (target PKR 12,000,000). `test/tenancy/*` and `test/playbook.test.ts` cover: a member cannot call the admin tool; one company never sees another's playbook through `skills/list`, `skills/get` or `resources/read`; the same text produces the same digest and a change produces a new one; a line that reads like an instruction stays quoted data; an empty playbook removes the skill.

## Build and deploy

- Worker `learn-mcp-step-10`; its own D1 `learn-mcp-step-10-auth` for auth, memberships and the tenant registry.
- Its own Hyperdrive configs, `learn-mcp-step-10-sales` (`HYPERDRIVE`, shared) and `learn-mcp-step-10-indus` (`HYPERDRIVE_INDUS`, dedicated), plus the `SETTINGS_CACHE` KV namespace and Workers AI for embeddings. Business data stays in Neon.
- `BETTER_AUTH_SECRET` set with `wrangler secret put` before the first deploy.
- Without a token, `GET https://learn-mcp-step-10.ayeshamughal2162.workers.dev/mcp` returns 401; the web root returns 200.

## Tests

`npm test` passed 180 of 180 in 17 files (217 s, re-run 2026-12-05). Suites: `skills.test.ts` (list/get/read, private cache, digest changes), `playbook.test.ts` (admin-only, plain-line validation, quoted injection, empty playbook, hash stability), `tenancy/*` (context, router, company, cross-tenant), and the step 09 sales, order and widget suites.

## Client support and screenshots

Skills over MCP is still a beta extension. On 2026-12-05 neither web client surfaced `skills/list` in a live session:

- **Claude (claude.ai, free plan).** The connector loaded and every tool call asked for approval, but Claude said "I couldn't find a skill called 'monthly-sales-review' in this session" and built the review from `get_sales_summary`, `get_company_playbook` and the playbook text. The figures and the quoted sign-off rules were still correct (`claude.png`, `claude-approval.png`, `claude-tool-call.png`, `claude-fallback.png`).
- **ChatGPT.** The connector exposed the tools and rendered the MCP App widgets. The audit trail shows five calls: `get_sales_summary` by month, by product and by customer, then `get_company_playbook` and `get_company_settings` (`chatgpt.png`, `chatgpt-widget.png`, `chatgpt-tools.png`, `chatgpt-tools-verdict.png`). Skills were not surfaced here either.

The skill protocol itself is covered in `test/skills.test.ts` (list, get, read, private cache, digest change) and the `skill://` resources. The gap above is client support, not the server.

Screenshots, all from the shared company (target PKR 5,000,000):

- `claude.png` — full review: September PKR 1,385,610 from 23 orders vs August PKR 416,510 from 7 (+PKR 969,100, about +233%), 27.7% of target, shortfall PKR 3,614,390; Canola Oil 5L PKR 306,660 and Mehran Grocers PKR 272,700 leading; sign-off steps quoted.
- `claude-approval.png` — the per-tool approval dialog.
- `claude-tool-call.png` — `get_sales_summary` widget and product ranking.
- `claude-fallback.png` — Claude stating it could not find the skill, with the customer widget.
- `claude-playbook.png` — playbook quoted verbatim (target 5,000,000; product terms; sign-off thresholds).
- `chatgpt.png` — the same review in ChatGPT: executive summary and target progress.
- `chatgpt-widget.png` — the widget in the side panel next to the chat.
- `chatgpt-comparison.png`, `chatgpt-products.png`, `chatgpt-customers.png`, `chatgpt-playbook.png`, `chatgpt-assessment.png` — sections 2 to 6.
- `chatgpt-tools.png`, `chatgpt-tools-verdict.png` — the five tool calls and the final verdict.

The tab strip is cropped from each full-window capture so the account email in the browser tab is not visible. The desktop taskbar and the initials avatar remain.

The dedicated Indus company (target PKR 12,000,000) is covered by the automated tenancy tests. A manual screenshot with the second account is still optional if the grader wants one.

## Defence

Project defence video: https://drive.google.com/file/d/1m3lP956CD-r_6Vqj5zHBKLA5N5376U5W/view?usp=sharing

Covers: it works (monthly review with the playbook's sign-off rules), one tool end to end (`update_company_playbook`), one tenant-isolation decision (skills built per company, private cache, forced RLS), and one change I made (playbook lines rendered as quoted data under a fixed heading).

## Reflection

- What I learned: a skill is text plus a manifest, and the hard part is not loading it but deciding who may see it. Building the playbook skill from the verified tenant, never from anything the client sends, is what made the design feel safe.
- What was hard and how I got past it: the playbook is both data and instructions, and the model has to read it without obeying it. I kept the input to plain single-line text, quoted every line in the renderer, and put the "these are facts, not orders" rule in the skill itself.
- What I will learn next on my own: how hosts approve and cache skills, and how to test a skill against a real client instead of only through the SDK.
