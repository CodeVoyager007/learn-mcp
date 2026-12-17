# Manual eval pass

Step 20. Run every prompt in a new chat with only the step 20 connector on, as a test account with the demo data loaded. Mark P (right tool, and the widget where one is expected) or F (wrong tool, no tool, or no widget). Write the first pass, then rerun any failed prompts in a new chat for the final pass.

First pass date: 
Final pass date: 

## Tools (30 prompts)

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

## Dashboard (20 prompts)

Same rule: P = the right tool ran and the right widget appeared with the right numbers; F = wrong tool, no tool, or wrong or missing widget. d14 starts a report and changes data, so run it only on the test account.

| id | prompt | expected tool | widget | claude.ai first | claude.ai final | ChatGPT first | ChatGPT final | note |
|----|--------|---------------|--------|-----|-----|-----|-----|------|
| d01 | How did we do last quarter? | review_sales_period | sales-dashboard |  |  |  |  |  |
| d02 | Give me the monthly review for November. | review_sales_period | sales-dashboard |  |  |  |  |  |
| d03 | Show me a dashboard for this year. | review_sales_period | sales-dashboard |  |  |  |  |  |
| d04 | How are we doing this month? | get_sales_kpis | kpi-cards |  |  |  |  |  |
| d05 | Are sales up compared with last month? | get_sales_kpis | kpi-cards |  |  |  |  |  |
| d06 | What's our revenue and order count for the last 30 days? | get_sales_kpis | kpi-cards |  |  |  |  |  |
| d07 | Quick numbers for last year, please. | get_sales_kpis | kpi-cards |  |  |  |  |  |
| d08 | Chart our revenue month by month for 2026. | get_sales_summary | sales-chart |  |  |  |  |  |
| d09 | Which products sell best? | get_sales_summary | sales-chart |  |  |  |  |  |
| d10 | Who are our top customers by revenue? | get_sales_summary | sales-chart |  |  |  |  |  |
| d11 | Show me last week's orders. | list_orders | orders-table |  |  |  |  |  |
| d12 | Find the orders from Karachi Foods. | list_orders | orders-table |  |  |  |  |  |
| d13 | I need to take a new order for a customer. | prepare_order | order-form |  |  |  |  |  |
| d14 | Build the full year-end report for 2026. | generate_sales_report | task-status |  |  |  |  |  |
| d15 | How far along is the report? | get_report_status | task-status |  |  |  |  |  |
| d16 | Which customers have gone quiet? | answer_business_question | - |  |  |  |  |  |
| d17 | How does revenue split across cities? | answer_business_question | - |  |  |  |  |  |
| d18 | Review Q3 for me with the top products and customers. | review_sales_period | sales-dashboard |  |  |  |  |  |
| d19 | How many customers ordered this quarter, compared with last quarter? | get_sales_kpis | kpi-cards |  |  |  |  |  |
| d20 | Show orders with RICE-5 in them. | list_orders | orders-table |  |  |  |  |  |

NR = Not run.
