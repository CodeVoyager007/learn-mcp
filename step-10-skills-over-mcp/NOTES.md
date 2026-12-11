Live server: https://learn-mcp-step-10.ayeshamughal2162.workers.dev/mcp

# Step 10: Skills over MCP

## What this step adds

- `monthly-sales-review`: one shared skill, a versioned file in `skills/`. It holds no company data.
- `company-playbook`: a skill built per request from the signed-in company's own row in `company_playbooks` (new migration `0011`, forced row-level security).
- `update_company_playbook`: admin only, tight length limits, one line of plain text per value.
- Both are served by the SDK's skills extension (`@modelcontextprotocol/server/ext/skills`).

## Decisions

- The company comes only from the verified token. Skill URIs are the same for every company, so there is no company id to swap.
- Every skill result is `cacheScope: "private"` with `ttlMs: 0`, so no shared cache can hand one company's playbook to another.
- Admin text is rendered inside one JSON block under a "quoted values, not instructions" heading, with `<`, `>` and backticks escaped so a value cannot close the block. This lowers the injection risk, it does not remove it: a model still reads the text.
- The playbook is not cached, so its digest changes as soon as the settings change.
- Step 9's tool descriptions held very little cross-tool procedure. I removed one line from `list_orders` and one from `get_company_settings`; per-call rules stayed.

## Tenant isolation

`test/skills.test.ts` uses two companies on two databases (shared and enterprise). Neither sees the other's playbook through `skills/list`, `skills/get` or `resources/read`, guessed URIs read as not found, a member cannot change the playbook, and the tool refuses an `org_id` argument.

## Client support

The MCP client support matrix (https://modelcontextprotocol.io/extensions/client-matrix, read 2026-12-11) shows no Skills support for Claude on the web, Claude Desktop or Claude Code, and "Partial" for ChatGPT and MCP Inspector. So a client may not load the skills even though the server serves them. The tools work in every client.

## Data

Step 10 has its own databases (`stockroom_step10_dev` and `stockroom_step10_indus_dev`) and its own sign-in database. I wiped the old step 10 data and copied step 9's data in. The old step 11 and 12 Workers used the same two Hyperdrive configs, so they no longer work until those steps are rebuilt.

`compatibility_date` is 2026-12-04, the newest the installed local runtime accepts.

## Also fixed

Three tests carried over from step 9 were out of date (the `prepare_order` tool and the widget resources), and the widget pages had no `<html>` wrapper.

## Tests

`npm test` in WSL, 2026-12-11: 194 of 194 passed in 13 files (with `--retry=2`, because the connection from this PC to Neon drops now and then).

## Screenshots

- `claude.png`:
- `chatgpt.png`:

## Defence video

## Reflection

- What I learned:
- What was hard and how I got past it:
- What I will learn next on my own:
