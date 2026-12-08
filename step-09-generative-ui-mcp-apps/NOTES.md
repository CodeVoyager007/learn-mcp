Live MCP URL: https://learn-mcp-step-09.ayeshamughal2162.workers.dev/mcp

# Step 09 notes: generative UI with MCP Apps

## Screenshots

Taken on 5 December 2026 against the deployed build: ChatGPT at about 09:16, Claude at about 09:22, then the record proof at 09:44. Each image is cropped to remove the browser chrome, the desktop taskbar, the clock and the account avatar.

| File | Client | What it shows |
| --- | --- | --- |
| `chatgpt.png` | ChatGPT | The OrdersTable widget from `list_orders`, after "Show my recent orders". The caption reads "Showing 10 of 195 matching orders", the table has Order, Date, Customer, City, Lines, Units and Total columns, and a `Load more` button sits under it. |
| `chatgpt-chart.png` | ChatGPT | The SalesChart widget from `get_sales_summary`, after "Show a chart of sales by month": the Orders, Revenue and Average order tiles, then horizontal bars for Revenue by month from 2025-12 to 2026-11. The OrderForm widget from `prepare_order` is visible below it, with the customer picker, a product row, `Add product`, `Estimate at current prices` and `Record order`. |
| `chatgpt-orders-text.png` | ChatGPT | The text answer that follows the same orders request: a markdown table of the 10 newest orders, the "10 orders retrieved" and "195 total matching orders" chips, and quick insights. |
| `chatgpt-chart-text.png` | ChatGPT | The text answer that follows the same chart request: total revenue PKR 3,644,400, 195 orders, average order value PKR 18,689, a bar chart the client drew itself, and the best and lowest months. |
| `claude.png` | Claude (claude.ai) | The SalesChart widget from `get_sales_summary`: Orders 196, Revenue PKR 3,649,780, Average order PKR 18,621, then Revenue by month bars from 2025-12 to 2026-12. The December 2026 bar is PKR 5,380, so the chart includes the newest order. |
| `claude-orders.png` | Claude (claude.ai) | The OrdersTable widget from `list_orders`: "Showing 10 of 196 matching orders", from SO-1196 on 2026-12-01 down to SO-1187, with `Load more` under the table. Below it Claude is asking to run `get_sales_summary`. |
| `claude-form.png` | Claude (claude.ai) | The OrderForm widget from `prepare_order`, opened with no customer or product chosen: the customer picker, one empty product row, `Add product`, `Estimate at current prices: Rs 0` and `Record order`. Claude's text under it says the form is blank and nothing is saved until Record is pressed. |
| `claude-record.png` | Claude (claude.ai) | The same OrderForm after the Record button was pressed: Biryani Masala 50g (MASALA-50), quantity 100, and the line "Recorded SO-1197 for Clifton Grocers. Total: Rs 13,500." This is the proof that the widget's button reaches `create_order` and writes a real order. |

The widget is the framed panel above the model's prose. The caption "Showing 10 of 196 matching orders", the `Load more` button, the "Revenue by month" heading and the form labels are strings copied from `widgets/orders-table/main.tsx`, `widgets/sales-chart/main.tsx` and `widgets/order-form/main.tsx`, so both clients drew the React widget from the `ui://` resource, not a markdown table.

Both clients show the widget and a text answer together. In Claude the widget carries a "StockRoom step 09 · <tool name>" label and Claude asks before running the next tool, which `claude-orders.png` catches between `list_orders` and `get_sales_summary`. In ChatGPT the widget appears under "Opened List orders", "Opened Summarize sales" and "Opened Prepare an order for review", followed by the model's written summary.

The ChatGPT session shows 195 orders and the Claude session shows 196. The extra row is SO-1196 on 2026-12-01 for Karachi Foods (1 line, 2 units, PKR 5,380), and the December 2026 bar in `claude.png` is the same PKR 5,380. Then `claude-record.png` records SO-1197 for Clifton Grocers, 100 units of Biryani Masala 50g at Rs 135, total Rs 13,500, so the live company is at 197 orders. The widgets are reading the live company data, not a cached fixture.

## What was built

Three widgets for the step 8 Stockroom server, each showing only the signed-in company's data.

- `orders-table` is linked to `list_orders`. It renders the page of orders, and `Load more` calls `list_orders` again through the host with the same filters and the `next_cursor`.
- `sales-chart` is linked to `get_sales_summary`. It shows order count, revenue and average order value, then one bar per month, product or customer.
- `order-form` is linked to `prepare_order`. `prepare_order` is read-only: it returns the company's customers and products plus an empty draft, and it does not write anything. The form calls `create_order` only after the person presses `Record order`, and that tool re-checks the customer and SKUs against the caller's company.

The tool to widget link is `_meta.ui.resourceUri` on each tool (`src/order-tools.ts`). The resource URI is built from the widget name and the content hash in `widgets/dist/manifest.json`, for example `ui://stockroom/orders-table-ce9d9af0.html`, so the host can cache a bundle and the server can give a changed bundle a new URI.

Every tool still returns text content. That is the fallback for any client that does not render MCP Apps, and it is why the ChatGPT screenshots show a table or chart plus a written answer.

## Build and deploy

- `npm run build:widgets` runs `widgets/build.mjs`, which bundles each React entry with Vite and `vite-plugin-singlefile` into a single self-contained HTML file in `widgets/dist/`. The bundles have no external script tags, because the host sandbox blocks them.
- `wrangler.jsonc` has a `Text` rule for `widgets/dist/*.html`, so the Worker imports the HTML as a string and `src/widgets.ts` serves it as `text/html;profile=mcp-app`.
- Tool descriptions tell the model when to choose the table, the chart or the form, for example "use list_orders to browse individual orders" and "use get_sales_summary for totals".
- The Worker is `learn-mcp-step-09`, with its own D1 database `learn-mcp-step-09-auth`, two Hyperdrive configs (shared and enterprise) created with caching disabled, a `TENANT_KV` namespace and the `AI` binding for bge-m3 embeddings.
- Without a token, `GET https://learn-mcp-step-09.ayeshamughal2162.workers.dev/mcp` returns 401, so the endpoint is live and still requires sign-in.

## Tests

`test/widgets.test.ts` walks the same road a browser does, ten checks in five groups:

1. Each of `list_orders`, `get_sales_summary` and `prepare_order` points at its own `ui://stockroom/...` resource, and `resources/list` publishes exactly three app resources.
2. Every bundle is one self-contained page: `text/html;profile=mcp-app`, React's `#root` mount point, inline style, and no external script or stylesheet tag. The chat sandbox blocks remote assets, so this is what keeps the widget from breaking.
3. `prepare_order` returns only the caller's company. A canary customer is inserted into a second company, Alice's form never contains it, and Bob's form does contain it.
4. The Record button path is tested end to end: `create_order` refuses a customer id from the other company with "not found", then records an order for the right customer at the product's current price, and `list_orders` shows the new order number.
5. `Load more` follows `next_cursor` and never repeats an order from the first page, and all three widget tools still return readable text for clients that draw no widget.

Two existing tests changed with this step. `test/sales.test.ts` now expects `prepare_order` in the tool list. `tests/tenancy/cross-tenant.test.ts` used to require an empty `resources/list`; it now allows exactly the three static `ui://stockroom/...` bundles, checks that each is the MCP App HTML type, and still requires the only resource template to be `stockroom://orders/{order_no}`. No order, customer or policy row is enumerable.

Tenant isolation is covered by the existing step 07 and 08 suites (`test/tenant-context.test.ts`, `test/tenant.test.ts`, `test/tenant-router.test.ts` and `tests/tenancy/cross-tenant.test.ts`). The widgets do not open their own database path: `Load more` and `Record order` call the same server tools, so the company check that runs for a normal tool call runs for a widget callback too.

The live checks for this step were the deployed `/mcp` response and the client rendering shown in the screenshots.

The local test run used the step 8 dev Neon branches, because step 9 adds no schema and the migrations are identical. The Worker and its tools were step 9, and the auth D1 ran locally from the step 9 migrations.

Status on 5 December 2026: `npm test` passed 192 of 192 in 12 files. The run used `--retry=2` because the WSL network to the enterprise Neon database drops connections: earlier full runs had 1 or 2 `Connection terminated unexpectedly` failures and no assertion failures, and the affected files passed when rerun on their own.

## Reflection

- What I learned: one bundle can serve both clients when the server registers it as a `ui://` resource and the tool only points at it.
- What was hard, and how I got past it: keeping a useful text answer behind every widget, and making the form safe by having it call `create_order` only after the person presses `Record order`.
- What I will learn next on my own: how step 19 composes a screen from approved parts instead of shipping one fixed page per tool.
