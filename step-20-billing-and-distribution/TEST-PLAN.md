# Step 18: Cross-client test plan

Run against PRODUCTION (`learn-mcp-step-18`) with a test company that has the demo data (DEPLOY.md, section 5). Use a new chat for each client, with only this connector on. Tick a box when the tool runs and the answer is right; for a widget row, the widget must show too. Write F and a note for a failure.

Clients: claude.ai (web), Claude Desktop, ChatGPT (Developer mode, custom MCP server).

## Before you start

- [ ] `/healthz` on the production URL answers `"environment":"production"` and the release in CHANGELOG.md.
- [ ] The connector was added fresh after this release (so its token has `stock:read` and `stock:write`).
- [ ] A second test account exists, for invite and remove.

## Tools

| Tool | Prompt | Widget | claude.ai | Desktop | ChatGPT | Notes |
|------|--------|--------|-----------|---------|---------|-------|
| list_my_companies | Which companies can I switch between? | - | [ ] | [ ] | [ ] |  |
| get_company_settings | What are my company's settings? | - | [ ] | [ ] | [ ] |  |
| update_company_settings | Set the sales threshold to 500000. | - | [ ] | [ ] | [ ] |  |
| invite_member | Invite <second account email> as a member. | - | [ ] | [ ] | [ ] |  |
| list_company_members | Who is in my company? | - | [ ] | [ ] | [ ] |  |
| remove_member | Remove <second account email>. (Type the email when asked.) | - | [ ] | [ ] | [ ] |  |
| describe_schema | What data does Stockroom hold? | - | [ ] | [ ] | [ ] |  |
| answer_business_question | Which customers haven't ordered lately? | - | [ ] | [ ] | [ ] |  |
| compare_designs | Compare the flat table with the normalized design. | - | [ ] | [ ] | [ ] |  |
| get_sales_summary | Show revenue by month for 2026. | sales-chart | [ ] | [ ] | [ ] |  |
| list_orders | List Karachi Foods' orders. | orders-table | [ ] | [ ] | [ ] |  |
| prepare_order | I want to place an order, show me the form. | order-form | [ ] | [ ] | [ ] |  |
| create_order | Create an order for Karachi Foods: 2 RICE-5. | - | [ ] | [ ] | [ ] |  |
| search_sales_policy | What's our bulk discount policy? | - | [ ] | [ ] | [ ] |  |
| find_products | Find a tea for gifting. | - | [ ] | [ ] | [ ] |  |
| update_company_playbook | Set the November target to 1,000,000. | - | [ ] | [ ] | [ ] |  |
| add_to_draft | Add 3 RICE-5 to my draft. | - | [ ] | [ ] | [ ] |  |
| view_draft | What's in my draft? | - | [ ] | [ ] | [ ] |  |
| submit_draft | Submit my draft. | - | [ ] | [ ] | [ ] |  |
| clear_draft | Start a new draft, then clear it. (Type clear when asked.) | - | [ ] | [ ] | [ ] |  |
| bulk_import_orders | Import these orders: (paste samples/orders-import.csv). (Type the row count when asked.) | - | [ ] | [ ] | [ ] |  |
| get_import_status | How did that import go? | - | [ ] | [ ] | [ ] |  |
| generate_sales_report | Build the sales report for 2025 to 2026. (Confirm the size when asked.) | task-status | [ ] | [ ] | [ ] |  |
| start_sales_report | Start the 2026 year-end report. | - | [ ] | [ ] | [ ] |  |
| get_report_status | How is the report going? | task-status | [ ] | [ ] | [ ] |  |
| approve_report | Approve the report. (Type publish when asked.) | - | [ ] | [ ] | [ ] |  |
| answer_report_size | (Only in clients without forms) answer the size question for the report. | - | [ ] | [ ] | [ ] |  |
| list_recent_events | What happened recently in my company? | - | [ ] | [ ] | [ ] |  |
| list_audit_log | Show the audit log for remove_member. | - | [ ] | [ ] | [ ] |  |

## Resources, prompts and skills

| Item | How to check | claude.ai | Desktop | ChatGPT |
|------|--------------|-----------|---------|---------|
| Order resource | Attach an order from the connector's resource list (where the client offers it). | [ ] | [ ] | n/a |
| Company playbook skill | Ask "What's our sign-off process?"; the skill's content is used. | [ ] | [ ] | [ ] |
| Prompts | Pick a Stockroom prompt from the client's prompt menu, where offered. | [ ] | [ ] | n/a |

## Isolation and safety

- [ ] Signed in as the second account in its own company: "List my orders" shows none of the first company's.
- [ ] "Remove someone@another-company.example" says they aren't a member.
- [ ] A destructive tool asks for the typed word, and a wrong word changes nothing.
- [ ] After the run, `list_audit_log` shows the calls, and Workers Logs shows `tool_call` lines for them.

## Client differences seen

Write here anything that behaved differently between clients (for example: ChatGPT has no forms, so it used the two-call approval; Claude showed the widget, ChatGPT showed text).
