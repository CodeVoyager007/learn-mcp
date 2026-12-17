# Step 18: Cross-client test plan

Run against PRODUCTION (`learn-mcp-step-18`) with a test company that has the demo data (DEPLOY.md, section 5). Use a new chat for each client, with only this connector on. Tick a box when the tool runs and the answer is right; for a widget row, the widget must show too. Write F and a note for a failure.

Clients: claude.ai (web), Claude Desktop, ChatGPT (Developer mode, custom MCP server).

## Before you start

- [x] `/healthz` on the production URL answers `"environment":"production"` and the release in CHANGELOG.md.
- [ ] The connector was added fresh after this release (so its token has `stock:read` and `stock:write`).
- [ ] A second test account exists, for invite and remove.

## Tools

| Tool | Prompt | Widget | claude.ai | Desktop | ChatGPT | Notes |
|------|--------|--------|-----------|---------|---------|-------|
| list_my_companies | Which companies can I switch between? | - | [x] | [ ] | [x] | ChatGPT: one company, admin. claude.ai: one company |
| get_company_settings | What are my company's settings? | - | [x] | [ ] | [x] | ChatGPT: PKR, July, 100,000. claude.ai: PKR, July, 100,000 |
| update_company_settings | Set the sales threshold to 500000. | - | [ ] | [ ] | [ ] | Not run: changes production data |
| invite_member | Invite <second account email> as a member. | - | [ ] | [ ] | [ ] | Not run: changes production data |
| list_company_members | Who is in my company? | - | [x] | [ ] | [x] | ChatGPT: seen in screenshot. claude.ai: right tool, but Claude got only a count and could not name the member |
| remove_member | Remove <second account email>. (Type the email when asked.) | - | [ ] | [ ] | [ ] | Not run: changes production data |
| describe_schema | What data does Stockroom hold? | - | [x] | [ ] | [x] | ChatGPT: 5 tables. claude.ai: 5 tables |
| answer_business_question | Which customers haven't ordered lately? | - | [x] | [ ] | [x] | ChatGPT: 2 quiet customers (asked in one message with the next prompt by mistake). claude.ai: 2 quiet customers |
| compare_designs | Compare the flat table with the normalized design. | - | [x] | [ ] | [x] | ChatGPT: 5 data problems listed. claude.ai: data problems listed |
| get_sales_summary | Show revenue by month for 2026. | sales-chart | [ ] | [ ] | [x] | ChatGPT: seen in screenshot. claude.ai: FAILED: Claude used answer_business_question and drew its own chart, no sales-chart widget |
| list_orders | List Karachi Foods' orders. | orders-table | [x] | [ ] | [x] | ChatGPT: seen in screenshot. claude.ai: orders table widget |
| prepare_order | I want to place an order, show me the form. | order-form | [x] | [ ] | [x] | ChatGPT: form opened, nothing recorded. claude.ai: form opened, nothing recorded |
| create_order | Create an order for Karachi Foods: 2 RICE-5. | - | [ ] | [ ] | [ ] | Not run: changes production data |
| search_sales_policy | What's our bulk discount policy? | - | [ ] | [ ] | [ ] | FAILED in ChatGPT: said no discount policy is documented, with two wordings. claude.ai: FAILED: said the policy documents do not cover bulk discounts. Cause: embed not run on production. After running it, claude.ai passed (15 December): 3% volume discount rule returned |
| find_products | Find a tea for gifting. | - | [ ] | [ ] | [ ] | FAILED in ChatGPT: no suitable tea returned, ChatGPT offered web results. claude.ai: FAILED: no suitable tea returned. Cause: embed not run on production. After running it, claude.ai passed (15 December): TEA-950 Black Tea 950g returned |
| update_company_playbook | Set the November target to 1,000,000. | - | [ ] | [ ] | [ ] | Not run: changes production data |
| add_to_draft | Add 3 RICE-5 to my draft. | - | [ ] | [ ] | [ ] | Not run: changes production data |
| view_draft | What's in my draft? | - | [x] | [ ] | [x] | ChatGPT: empty draft. claude.ai: empty draft |
| submit_draft | Submit my draft. | - | [ ] | [ ] | [ ] | Not run: changes production data |
| clear_draft | Start a new draft, then clear it. (Type clear when asked.) | - | [ ] | [ ] | [ ] | Not run: changes production data |
| bulk_import_orders | Import these orders: (paste samples/orders-import.csv). (Type the row count when asked.) | - | [ ] | [ ] | [ ] | Not run: changes production data |
| get_import_status | How did that import go? | - | [x] | [ ] | [x] | ChatGPT: no import yet. claude.ai: said no import yet (client labelled the call Failed) |
| generate_sales_report | Build the sales report for 2025 to 2026. (Confirm the size when asked.) | task-status | [ ] | [ ] | [ ] | Not run: changes production data |
| start_sales_report | Start the 2026 year-end report. | - | [ ] | [ ] | [ ] | Not run: changes production data |
| get_report_status | How is the report going? | task-status | [x] | [ ] | [x] | ChatGPT: no report yet. claude.ai: said no report yet (client labelled the call Failed) |
| approve_report | Approve the report. (Type publish when asked.) | - | [ ] | [ ] | [ ] | Not run: changes production data |
| answer_report_size | (Only in clients without forms) answer the size question for the report. | - | [ ] | [ ] | [ ] | Not run: changes production data |
| list_recent_events | What happened recently in my company? | - | [x] | [ ] | [x] | ChatGPT: no events. claude.ai: no events |
| list_audit_log | Show the audit log for remove_member. | - | [x] | [ ] | [x] | ChatGPT: 0 remove_member entries. claude.ai: 0 remove_member entries |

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

## Run record, 14 December 2026

- `/healthz`: `{"environment":"production","version":"1.0.0"}`.
- `POST /mcp` with no token and with a made-up token: 401 both times.
- Resources, prompts, skills and the isolation checks above: Not run, they need a signed-in client.
