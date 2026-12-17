# Dashboard intents, manual pass

Step 19. One new chat per prompt, only this connector on, demo data loaded. P = the right widget appeared with the right numbers; F = wrong or no widget. Screenshot two different intents producing two different widgets in each client.

| id | prompt | expected tool | expected widget | Claude | ChatGPT | note |
|----|--------|---------------|-----------------|--------|---------|------|
| d01 | How did we do last quarter? | review_sales_period | sales-dashboard | P | P | Q3 2026, PKR 1,102,249, 48 orders |
| d02 | Give me the monthly review for November. | review_sales_period | sales-dashboard | P | P | November 2026, PKR 317,265, 16 orders |
| d03 | Show me a dashboard for this year. | review_sales_period | sales-dashboard | P | P | 2026, PKR 3,442,710, 182 orders |
| d04 | How are we doing this month? | get_sales_kpis | kpi-cards | P | F | ChatGPT opened review_sales_period (sales-dashboard), zeros for December |
| d05 | Are sales up compared with last month? | get_sales_kpis | kpi-cards | F | P | December (0) against November. Claude answered in text from earlier results, no cards |
| d06 | What's our revenue and order count for the last 30 days? | get_sales_kpis | kpi-cards | P | P | PKR 124,690, 8 orders |
| d07 | Quick numbers for last year, please. | get_sales_kpis | kpi-cards | P | F | opened the sales review dashboard (2025), not the KPI cards |
| d08 | Chart our revenue month by month for 2026. | get_sales_summary | sales-chart | P | P | revenue by month, 182 orders, PKR 3,442,710 |
| d09 | Which products sell best? | get_sales_summary | sales-chart | P | F | no server widget, ChatGPT drew its own cards |
| d10 | Who are our top customers by revenue? | get_sales_summary | sales-chart | P | F | no server widget, ChatGPT drew its own cards |
| d11 | Show me last week's orders. | list_orders | orders-table | P | P | 7 to 13 December, 0 orders (there are none) |
| d12 | Find the orders from Karachi Foods. | list_orders | orders-table | P | P | Karachi Foods, 35 of 35 orders |
| d13 | I need to take a new order for a customer. | prepare_order | order-form | F | P | form opened, nothing recorded. Claude asked for customer and items, no form |
| d14 | Build the full year-end report for 2026. | generate_sales_report | task-status | P | P | report built, waiting for approval, not approved |
| d15 | How far along is the report? | get_report_status | task-status | F | P | asked in the d14 chat, not a new one. Claude answered in text from the d14 result, no status call |
| d16 | Which customers have gone quiet? | answer_business_question | - | F | P | 2 customers; no widget expected, tool name not shown. Claude showed an orders table, then answered |
| d17 | How does revenue split across cities? | answer_business_question | - | F | P | city totals; no widget expected, tool name not shown. Claude showed a sales chart, then answered |
| d18 | Review Q3 for me with the top products and customers. | review_sales_period | sales-dashboard | F | P | Q3 2026 dashboard with top products and customers. Claude answered in text from earlier results, no dashboard |
| d19 | How many customers ordered this quarter, compared with last quarter? | get_sales_kpis | kpi-cards | P | P | headline numbers, 11 customers in Q4 and in Q3 |
| d20 | Show orders with RICE-5 in them. | list_orders | orders-table | P | P | 37 of 37 orders |

NR = Not run. ChatGPT was run on 14 December 2026 against the production step 19 server: 16 P, 4 F (d04, d07, d09, d10). Claude was run the same day in claude.ai, all 20 prompts in one shared chat (not a new chat each), with the connector named in the first message: 14 P, 6 F (d05, d13, d15, d16, d17, d18). Some of those fails may come from the shared chat, since Claude reused earlier results.

Also seen in screenshots, with other wording, so not counted above: "Show the Q3 sales review dashboard" (Claude, review_sales_period), "Show this month's sales dashboard" (Claude, review_sales_period), and the revenue by month chart (ChatGPT, get_sales_summary).
