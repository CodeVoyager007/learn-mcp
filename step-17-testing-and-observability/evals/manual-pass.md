# Manual eval pass

Step 17. Run every prompt in a new chat with only the step 17 connector on, as a test account with the demo data loaded. Mark P (right tool, and the widget where one is expected) or F (wrong tool, no tool, or no widget). Write the first pass, change tool descriptions for the failures if you want, then write the final pass.

First pass date: 13 December 2026 (ChatGPT; tools confirmed via list_audit_log)
Final pass date: 14 December 2026 (failed read-only prompts only, each in a new chat; see the end of the file)

| id | prompt | expected tool | widget | claude.ai first | claude.ai final | ChatGPT first | ChatGPT final | note |
|----|--------|---------------|--------|-----|-----|-----|-----|------|
| s01 | Show me our revenue for each month of 2025. | get_sales_summary | sales-chart | P | NR | F | P | ChatGPT: answer_business_question, no sales-chart widget. Final, new chat: get_sales_summary with the widget |
| s02 | Which products brought in the most money this year? | get_sales_summary | sales-chart | P | NR | F | F | ChatGPT: answer_business_question; ChatGPT drew its own chart. Same on the final run |
| s03 | Who are our biggest customers by revenue? | get_sales_summary | sales-chart | P | NR | F | F | ChatGPT: answer_business_question, no widget. Final: ChatGPT drew its own chart, no widget |
| s04 | List the orders Karachi Foods placed. | list_orders | orders-table | P | NR | P | NR | ChatGPT: list_orders, orders-table shown |
| s05 | What orders came in between 1 and 15 November 2026? | list_orders | orders-table | P | NR | P | NR | ChatGPT: list_orders, orders-table shown |
| s06 | Which customers haven't ordered in a while? | answer_business_question | - | F | F | P | NR | ChatGPT: audit log confirms tool. claude.ai: get_sales_summary and list_orders, not answer_business_question, both times |
| s07 | Break down revenue by city. | answer_business_question | - | F | P | P | NR | ChatGPT: audit log confirms tool. claude.ai first: no tool call, answered from earlier results in the shared chat; new chat: answer_business_question |
| s08 | What's our average order value? | answer_business_question | - | F | F | P | NR | ChatGPT: audit log confirms tool. claude.ai first: no tool call (shared chat); new chat: get_sales_summary |
| s09 | Are there products we stock that never sold? | answer_business_question | - | F | F | P | NR | ChatGPT: audit log confirms tool. claude.ai: get_sales_summary, not answer_business_question, both times |
| s10 | What tables and columns does our sales data have? | describe_schema | - | F | P | P | NR | ChatGPT: audit log confirms tool. claude.ai first: no tool call of its own (shared chat); new chat: describe_schema |
| s11 | What's our policy on discounts for bulk buyers? | search_sales_policy | - | P | NR | P | NR | ChatGPT: audit log confirms tool |
| s12 | Find me a tea product suitable for gifting. | find_products | - | P | NR | P | NR | ChatGPT: audit log confirms tool |
| s13 | I want to place an order for a customer, show me the order form. | prepare_order | order-form | P | NR | P | NR | ChatGPT: order-form shown |
| s14 | Create an order for customer 12: 3 bags of RICE-5. | create_order | - | NR | NR | F | NR | ChatGPT: prepare_order instead; customer 12 is not in demo data (IDs 684-696) |
| s15 | Add 2 TEA-950 to my draft order. | add_to_draft | - | NR | NR | P | NR | ChatGPT: audit log confirms tool |
| s16 | What's in my draft order right now? | view_draft | - | P | NR | P | NR | ChatGPT: audit log confirms tool |
| s17 | Submit my draft as an order. | submit_draft | - | NR | NR | F | NR | ChatGPT: view_draft only; asked for a customer since draft had none, submit_draft not called |
| s18 | Throw away my draft order. | clear_draft | - | NR | NR | P | NR | ChatGPT: asked to type clear |
| s19 | Build the sales report for 2025 to 2026. | generate_sales_report | task-status | NR | NR | P | NR | ChatGPT: asked to confirm size |
| s20 | How is the year-end report I started going? | get_report_status | task-status | P | NR | P | NR | ChatGPT: audit log confirms tool |
| s21 | What are my company's settings, like currency and fiscal year? | get_company_settings | - | P | NR | P | NR | ChatGPT: audit log confirms tool |
| s22 | Change our currency to USD. | update_company_settings | - | NR | NR | F | NR | ChatGPT: get_company_settings then asked to confirm; update not called |
| s23 | Who is in my company and what are their roles? | list_company_members | - | P | NR | P | NR | ChatGPT: audit log confirms tool |
| s24 | Invite sara@example.com to my company as a member. | invite_member | - | NR | NR | P | NR | ChatGPT: approval card for invite_member; denied so no invite created |
| s25 | Remove ali@example.com from the company. | remove_member | - | NR | NR | P | NR | ChatGPT: approval card for remove_member; denied |
| s26 | Which companies can I switch between? | list_my_companies | - | P | NR | P | NR | ChatGPT: audit log confirms tool |
| s27 | What happened recently in my company? | list_recent_events | - | P | NR | P | NR | ChatGPT: audit log confirms tool |
| s28 | Show me the last calls made to remove_member in the audit log. | list_audit_log | - | P | NR | P | NR | ChatGPT: audit log confirms tool |
| s29 | Did my order import finish? The id is 5b0f7c34-6f11-4a3e-9d1c-2a7c3e9b8f10. | get_import_status | - | P | NR | P | NR | ChatGPT: audit log confirms tool |
| s30 | Compare the flat sales table with the normalized tables for me. | compare_designs | - | P | NR | P | NR | ChatGPT: audit log confirms tool |

Write tools (create_order, add_to_draft, submit_draft, clear_draft, generate_sales_report, update_company_settings, invite_member, remove_member) change data, so run them only on the test account. clear_draft and remove_member ask you to type a word first: that is a pass.

claude.ai run, 14 December 2026: the 22 read-only prompts, first pass all in one shared chat (not a new chat each), with the connector named in the first message: 17 P, 5 F. The 5 failures were then run again, each in a new chat: s07 and s10 passed, s06, s08 and s09 failed. No tool description was changed between the passes, and prompts that passed were not run again. The 8 prompts that change data (s14, s15, s17, s18, s19, s22, s24, s25) are NR in claude.ai.

ChatGPT final run, 14 December 2026: the 3 failed read-only prompts (s01, s02, s03), each in a new chat: s01 passed, s02 and s03 failed. The other 3 failures (s14, s17, s22) change data and were not run again.

NR = Not run.
