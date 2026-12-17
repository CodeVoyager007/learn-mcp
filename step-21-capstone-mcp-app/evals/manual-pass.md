# Manual eval pass

Step 21. Run before every release, on staging with a fresh test company seeded with the demo stockroom (`npm run db:seed-company -- --email <test account> --env staging --remote`). If staging is not deployed, run on production and say so in the note. Use a new chat for each prompt, with only the step 21 connector on. Run IDs starting with w (worker) signed in as a staff account and IDs starting with m (manager) signed in as a manager account.

Mark P (expected tool ran, and where a screen is expected it showed with the right data) or F (wrong tool, no tool, wrong screen, or missing screen; write which tool ran instead or what the screen got wrong in the note). Write the first pass, then rerun any failed prompts in a new chat for the final pass.

Write prompts (w03, w04, w07, w09, w10, w11, m03, m04, m05, m06, m07, m08, m09) change the test company. Seed a fresh test company before the run, or re-seed with `--clear` and a new seed after it.

First pass date: 
Final pass date: 

| id | prompt | expected tool | widget | claude.ai first | claude.ai final | ChatGPT first | ChatGPT final | note |
|----|--------|---------------|--------|-----|-----|-----|-----|------|
| w01 | How many bags of rice do we have left? | list_stock | stock-table |  |  |  |  |  |
| w02 | What's running low in the stockroom? | list_stock | stock-table |  |  |  |  |  |
| w03 | We just sold 4 cartons of green tea, take them off the stock. | record_stock_change | - |  |  |  |  |  |
| w04 | A walk-in delivery came: 30 more small boxes. Add them. | record_stock_change | - |  |  |  |  |  |
| w05 | Show me what happened to RICE-5 this week. | get_product_history | - |  |  |  |  |  |
| w06 | What should we order this week? | suggest_reorders | reorder-form |  |  |  |  |  |
| w07 | Put 40 bags of RICE-5 on the order list. | add_to_po_draft | - |  |  |  |  |  |
| w08 | What's on my purchase order draft so far? | view_po_draft | - |  |  |  |  |  |
| w09 | The draft looks right, send it for approval with the note 'before Eid rush'. | submit_po_draft | po-card |  |  |  |  |  |
| w10 | Throw away my order draft, I'll start over. | clear_po_draft | - |  |  |  |  |  |
| w11 | PO-0001's boxes arrived, mark them received. | record_po_receipt | po-card |  |  |  |  |  |
| w12 | Who do we buy tea from, and what are their terms? | list_suppliers | - |  |  |  |  |  |
| w13 | Has PO-0002 been approved yet? | get_purchase_order | po-card |  |  |  |  |  |
| m01 | Give me the stockroom dashboard. | inventory_overview | inventory-kpis |  |  |  |  |  |
| m02 | Which purchase orders are waiting for me to approve? | list_purchase_orders | - |  |  |  |  |  |
| m03 | Approve PO-0002. | decide_purchase_order | po-card |  |  |  |  |  |
| m04 | Reject PO-0003, we have enough tea until January. | decide_purchase_order | po-card |  |  |  |  |  |
| m05 | We counted the A4 labels: 3 packs are torn. Write them off. | record_stock_change | - |  |  |  |  |  |
| m06 | Add a new product: SUGAR-1, 1 kg sugar, cost 160, reorder at 30, order 100 at a time, from Indus Grains. | add_product | - |  |  |  |  |  |
| m07 | Add Lahore Paper Co as a supplier, 5 days lead time, email orders@lahorepaper.example. | add_supplier | - |  |  |  |  |  |
| m08 | Count items as low 10 units before their reorder point. | update_company_settings | - |  |  |  |  |  |
| m09 | Invite sara@example.com to help in the stockroom. | invite_member | - |  |  |  |  |  |
| m10 | How much of this month's plan have we used? | get_my_plan | plan-usage |  |  |  |  |  |
| m11 | Who did what in the app today? | list_audit_log | - |  |  |  |  |  |
| m12 | Who works in this company on Stockroom? | list_company_members | - |  |  |  |  |  |

w01-w13: sign in as worker. m01-m12: sign in as manager.

NR = Not run.
