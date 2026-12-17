# Dashboard intents, manual pass

Step 19. One new chat per prompt, only this connector on, demo data loaded. P = the right widget appeared with the right numbers; F = wrong or no widget. Screenshot two different intents producing two different widgets in each client.

| id | prompt | expected tool | expected widget | Claude | ChatGPT | note |
|----|--------|---------------|-----------------|--------|---------|------|
| d01 | How did we do last quarter? | review_sales_period | sales-dashboard |  |  |  |
| d02 | Give me the monthly review for November. | review_sales_period | sales-dashboard |  |  |  |
| d03 | Show me a dashboard for this year. | review_sales_period | sales-dashboard |  |  |  |
| d04 | How are we doing this month? | get_sales_kpis | kpi-cards |  |  |  |
| d05 | Are sales up compared with last month? | get_sales_kpis | kpi-cards |  |  |  |
| d06 | What's our revenue and order count for the last 30 days? | get_sales_kpis | kpi-cards |  |  |  |
| d07 | Quick numbers for last year, please. | get_sales_kpis | kpi-cards |  |  |  |
| d08 | Chart our revenue month by month for 2026. | get_sales_summary | sales-chart |  |  |  |
| d09 | Which products sell best? | get_sales_summary | sales-chart |  |  |  |
| d10 | Who are our top customers by revenue? | get_sales_summary | sales-chart |  |  |  |
| d11 | Show me last week's orders. | list_orders | orders-table |  |  |  |
| d12 | Find the orders from Karachi Foods. | list_orders | orders-table |  |  |  |
| d13 | I need to take a new order for a customer. | prepare_order | order-form |  |  |  |
| d14 | Build the full year-end report for 2026. | generate_sales_report | task-status |  |  |  |
| d15 | How far along is the report? | get_report_status | task-status |  |  |  |
| d16 | Which customers have gone quiet? | answer_business_question | - |  |  |  |
| d17 | How does revenue split across cities? | answer_business_question | - |  |  |  |
| d18 | Review Q3 for me with the top products and customers. | review_sales_period | sales-dashboard |  |  |  |
| d19 | How many customers ordered this quarter, compared with last quarter? | get_sales_kpis | kpi-cards |  |  |  |
| d20 | Show orders with RICE-5 in them. | list_orders | orders-table |  |  |  |
