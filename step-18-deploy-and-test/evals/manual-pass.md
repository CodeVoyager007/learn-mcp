# Manual eval pass

Step 18. Run every prompt in a new chat with only the step 18 connector on, as a test account with the demo data loaded. Mark P (right tool, and the widget where one is expected) or F (wrong tool, no tool, or no widget). Write the first pass, then rerun any failed prompts in a new chat for the final pass.

First pass date: 
Final pass date: 

| id | prompt | expected tool | widget | claude.ai first | claude.ai final | ChatGPT first | ChatGPT final | note |
|----|--------|---------------|--------|-----|-----|-----|-----|------|
| s01 | Show me our revenue for each month of 2025. | get_sales_summary | sales-chart |  |  |  |  |  |
| s02 | Which products brought in the most money this year? | get_sales_summary | sales-chart |  |  |  |  |  |
| s03 | Who are our biggest customers by revenue? | get_sales_summary | sales-chart |  |  |  |  |  |
| s04 | List the orders Karachi Foods placed. | list_orders | orders-table |  |  |  |  |  |
| s05 | What orders came in between 1 and 15 November 2026? | list_orders | orders-table |  |  |  |  |  |
| s06 | Which customers haven't ordered in a while? | answer_business_question | - |  |  |  |  |  |
| s07 | Break down revenue by city. | answer_business_question | - |  |  |  |  |  |
| s08 | What's our average order value? | answer_business_question | - |  |  |  |  |  |
| s09 | Are there products we stock that never sold? | answer_business_question | - |  |  |  |  |  |
| s10 | What tables and columns does our sales data have? | describe_schema | - |  |  |  |  |  |
| s11 | What's our policy on discounts for bulk buyers? | search_sales_policy | - |  |  |  |  |  |
| s12 | Find me a tea product suitable for gifting. | find_products | - |  |  |  |  |  |
| s13 | I want to place an order for a customer, show me the order form. | prepare_order | order-form |  |  |  |  |  |
| s14 | Create an order for customer 12: 3 bags of RICE-5. | create_order | - |  |  |  |  |  |
| s15 | Add 2 TEA-950 to my draft order. | add_to_draft | - |  |  |  |  |  |
| s16 | What's in my draft order right now? | view_draft | - |  |  |  |  |  |
| s17 | Submit my draft as an order. | submit_draft | - |  |  |  |  |  |
| s18 | Throw away my draft order. | clear_draft | - |  |  |  |  |  |
| s19 | Build the sales report for 2025 to 2026. | generate_sales_report | task-status |  |  |  |  |  |
| s20 | How is the year-end report I started going? | get_report_status | task-status |  |  |  |  |  |
| s21 | What are my company's settings, like currency and fiscal year? | get_company_settings | - |  |  |  |  |  |
| s22 | Change our currency to USD. | update_company_settings | - |  |  |  |  |  |
| s23 | Who is in my company and what are their roles? | list_company_members | - |  |  |  |  |  |
| s24 | Invite sara@example.com to my company as a member. | invite_member | - |  |  |  |  |  |
| s25 | Remove ali@example.com from the company. | remove_member | - |  |  |  |  |  |
| s26 | Which companies can I switch between? | list_my_companies | - |  |  |  |  |  |
| s27 | What happened recently in my company? | list_recent_events | - |  |  |  |  |  |
| s28 | Show me the last calls made to remove_member in the audit log. | list_audit_log | - |  |  |  |  |  |
| s29 | Did my order import finish? The id is 5b0f7c34-6f11-4a3e-9d1c-2a7c3e9b8f10. | get_import_status | - |  |  |  |  |  |
| s30 | Compare the flat sales table with the normalized tables for me. | compare_designs | - |  |  |  |  |  |

Write tools (create_order, add_to_draft, submit_draft, clear_draft, generate_sales_report, update_company_settings, invite_member, remove_member) change data, so run them only on the test account. clear_draft and remove_member ask you to type a word first: that is a pass.

NR = Not run.
