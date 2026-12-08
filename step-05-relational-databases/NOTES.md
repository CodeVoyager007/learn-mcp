**Live `/mcp` URL:** https://learn-mcp-step-05.ayeshamughal2162.workers.dev/mcp

# Step 05 notes: relational databases and normal forms with Neon

## What this step adds

- The server's business data now lives in **Neon Postgres**. D1 keeps auth data only. The KV notes tools, the `note://` resource and the `summarize_notes` prompt from steps 2 to 4 are gone, replaced by sales data.
- Numbered SQL migrations in `db/migrations/` take a messy sales spreadsheet (`staging.flat_sales`) through 1NF, 2NF and 3NF into five tables: `customers`, `categories`, `products`, `orders`, `order_items`.
- Three read-only tools: `describe_schema`, `answer_business_question` (ten named questions) and `compare_designs` (the spreadsheet against 3NF). The admin-only `list_company_members` from step 4 stays.
- Step 4's auth, company picker, CIMD and tenant checks carry over unchanged.

## Decisions I made (and why)

| Decision | Choice | Why |
| --- | --- | --- |
| Postgres driver | `@neondatabase/serverless` 1.2.2, HTTP mode (`neon()`) in the Worker | One HTTPS request per query, no connection to hold open, works in a stateless Worker. Step 6 swaps in Hyperdrive. |
| Migration runner | `scripts/migrate.mjs` (`npm run db:migrate`), ~60 lines | Reads `db/migrations/NNNN_*.sql` in order, records each in `public.schema_migrations`, runs each file in its own transaction, holds an advisory lock. Uses the driver's WebSocket `Client` because a file has several statements. No extra dependency. |
| Where migrations live | `db/migrations/` for Neon, `migrations/` stays for D1 | Two databases, two folders, no mixing. |
| Neon branches | `step-05` (deployed), `step-05-dev` (local dev and tests) | A later step's migration can never break this step while it is graded. |
| Read-only tools | Every query runs in a `READ ONLY` transaction with a 5 s statement timeout (`src/sales-db.ts`) | Even a bug in our own SQL can't change data. Writes, a least-privilege role and row-level security come in step 6. |
| Tenant scoping | One helper, `salesDbFor(url, tenant)`, binds the company as `$1` of every query and refuses any query without `org_id = $1` | The company only ever comes from the verified token. Row-level security in step 6 adds a second wall in the database. |
| Company in every key | `PRIMARY KEY (org_id, x_id)`, every foreign key includes `org_id` (book lesson 19.7) | The database itself refuses a row that points at another company's row (tested). |
| Demo data | 377 spreadsheet rows, 195 orders, Dec 2025 to Nov 2026, PKR, generated from a fixed seed (`npm run db:generate-flat-sales`) | Realistic Pakistani distributor data with the anomalies planted on purpose (listed below). |
| Demo company | Rows with `org_id = 'demo'`; `npm run db:seed-company -- --email you@... --remote` copies them into your company through `staging.copy_demo_sales` | Your signed-in account sees data; the function refuses a company that already has sales. |
| Migration functions | Each normal form's data move is a function of one company (`staging.to_1nf/2nf/3nf`) | The migration runs it for the demo company, and the seed script reruns the same SQL for a real company. No copy-pasted SQL. |
| Conflicting copies | A customer's city from their latest order (people move); a product's category and list price from its latest sale (the current catalog); names and a category's tax rate are the value most rows agree on (`mode()`), so one typo can't win | Stated in the migrations so a reader can disagree with a rule, not hunt for it. |
| Business questions | Optional `start_date`, `end_date` (YYYY-MM-DD) and `limit` (1 to 50) | Enough for "last month", "Q1", "top 5", without letting the model shape the SQL. |

## The spreadsheet and its anomalies

`staging.flat_sales` is the sheet as it arrived: one row per order line, with the customer's name, email and city and the product's name, category, tax rate and price on every row. Planted on purpose:

- **Update anomaly.** Karachi Foods moved to Hyderabad in August 2026. Later rows say Hyderabad, but one row from September still says Karachi.
- **Name drift.** Lahore Mart is sometimes "Lahore Mart Pvt Ltd" (same email). SKU `RICE-5` is sometimes "Basmati Rice 5 kg".
- **A category fact on every row.** One Spices row has tax rate 0.18 instead of 0.10.
- **Two values in one cell.** Six rows pack two products into one row: `RICE-5; ATTA-10`, quantity `4; 2`.
- **Price rise on 1 June 2026.** Each line keeps the price it sold at.

Queries that show each anomaly (run on the `step-05-dev` branch):

```sql
-- Update anomaly: one customer, two cities.
SELECT customer_email, array_agg(DISTINCT customer_city) AS cities
FROM staging.flat_sales WHERE org_id = 'demo'
GROUP BY customer_email HAVING count(DISTINCT customer_city) > 1;

-- Insert anomaly: there is no row to put a new product on until someone buys it.
-- A catalog item needs an order_no, an order_date and a customer, so this fails.
INSERT INTO staging.flat_sales (org_id, row_no, product_sku, product_name, category, category_tax_rate, list_price)
VALUES ('demo', 9999, 'SAFFRON-1', 'Saffron 1g', 'Spices', 0.10, '950');
-- ERROR: null value in column "order_no" ... violates not-null constraint

-- Delete anomaly: Quetta Kiryana's only rows are its orders. Delete them
-- (say, a cancelled order) and the customer's email and city are gone too.
BEGIN;
DELETE FROM staging.flat_sales WHERE org_id = 'demo' AND customer_email = 'quettakiryana@gmail.com';
SELECT count(*) FROM staging.flat_sales WHERE customer_email = 'quettakiryana@gmail.com';  -- 0: the customer is gone
ROLLBACK;
```

In 3NF each of these goes away: a product row can exist before its first sale, a customer survives the deletion of their orders, and the city is stored once.

## 1NF, 2NF and 3NF, one migration each

**0001, the sheet as it arrived.** Key: `(org_id, row_no)`, the spreadsheet row. Several columns are `text` because some cells hold two values.

**0002, first normal form.** *Rule:* one value per cell, no repeating groups. *Breaks it:* `product_sku`, `product_name`, `list_price`, `quantity`, `unit_price` in the six packed rows. *Fix:* `staging.sales_1nf`, one row per product per order, split with `unnest()` over the arrays side by side, every column properly typed with `CHECK (quantity > 0)` and `CHECK (unit_price >= 0)`. New key: `(org_id, order_no, product_sku)`.

**0003, second normal form.** *Rule:* every non-key column depends on the whole key. *Breaks it:* in `sales_1nf` (key `org_id, order_no, product_sku`), `order_date` and the `customer_*` columns depend on `order_no` alone, and `product_name`, `category`, `category_tax_rate` and `list_price` depend on `product_sku` alone. Only `quantity` and `unit_price` need the whole key. *Fix:* `staging.orders_2nf`, `staging.products_2nf`, `staging.order_items_2nf`.

**0004, third normal form.** *Rule:* no non-key column depends on another non-key column. *Breaks it:* `orders_2nf` has `order_no -> customer_email -> customer_name, customer_city`; `products_2nf` has `product_sku -> category -> category_tax_rate`. *Fix:* `customers` and `categories` become tables; `orders` points at a customer and `products` at a category, by key. These five tables in `public` are what the tools read.

**The copy we keep on purpose.** `order_items.unit_price` repeats a price that `products.list_price` also holds, which looks like a 3NF break. It isn't the same fact: `list_price` is today's catalog price, `unit_price` is what this line sold for. When prices rose on 1 June, old orders had to keep their old totals. `answer_business_question` with `price_changes` shows it: `RICE-5` lists at 2,690 today but sold as low as 2,328.

**0005, seed functions.** `staging.copy_demo_sales(company)` and `staging.delete_company_sales(company)`, used by the seed script and the tests. The tools can't call them: they run read-only.

## ER diagram

```mermaid
erDiagram
    categories ||--o{ products : "groups"
    customers ||--o{ orders : "places"
    orders ||--|{ order_items : "has"
    products ||--o{ order_items : "sold as"

    categories {
        text org_id PK
        bigint category_id PK
        text name "unique per company"
        numeric tax_rate "0 to 1"
    }
    customers {
        text org_id PK
        bigint customer_id PK
        text name
        text email "unique per company"
        text city
    }
    products {
        text org_id PK
        bigint product_id PK
        text sku "unique per company"
        text name
        bigint category_id FK
        numeric list_price "today's price"
    }
    orders {
        text org_id PK
        bigint order_id PK
        text order_no "unique per company"
        bigint customer_id FK
        date ordered_on
    }
    order_items {
        text org_id PK
        bigint order_id PK
        bigint product_id PK
        integer quantity "greater than 0"
        numeric unit_price "price it sold at, a copy on purpose"
    }
```

Every foreign key includes `org_id`, for example `FOREIGN KEY (org_id, order_id) REFERENCES orders (org_id, order_id)`.

## Tenant isolation

- The company comes only from the verified token (step 4). No tool takes a company or user id; a test checks no tool's input has such a field.
- `salesDbFor()` binds the company as `$1` and refuses any query that doesn't filter on `org_id = $1`. Every question's SQL is checked for it in a test.
- Composite keys stop cross-company references in the database itself. Tested: an order line in Bob's company pointing at Alice's order id is refused with a foreign key error.
- Cross-tenant tests (`test/tenant.test.ts`): Bob's private customer never shows up in Alice's answers or row counts; an empty company gets empty answers, never someone else's; one person in two companies sees whichever company their token names; plus all of step 4's token, removal and demotion tests.
- Sales data is per **company**, not per user (unlike step 4's notes): everyone in a company sees its sales, which is what a business wants.
- `staging.flat_sales` also carries `org_id`, so `compare_designs` only ever reads the caller's own spreadsheet.

## Deployed and checked (2026-12-01)

- Neon project `learn-mcp`: branch `step-05` (from `production`) is what the Worker uses; `step-05-dev` (from `step-05`) is for local dev and tests. All five migrations applied to both.
- `npm test`: 50 tests pass against `step-05-dev` (4 files: sales, tenant, stateless, auth surface).
- Live: `/mcp` with no token answers 401 with a `WWW-Authenticate` header pointing at the protected-resource metadata, which names `/api/auth`. The `step-05` branch holds the demo company's 195 orders.
- The anomaly queries above were run on `step-05-dev`: Karachi Foods came back with two cities, the insert failed on `order_no`, and the delete removed every Quetta Kiryana row (rolled back).
- New D1 database `learn-mcp-step-05-auth`, so you sign up again on this step's server. After connecting, seed your company on the deployed branch (DATABASE_URL set to the `step-05` connection string for that one command):
  `npm run db:seed-company -- --email you@example.com --remote`

## What each client did (2026-12-01)

- **Claude** (`claude.png`): asked to explain the database, it called `describe_schema` and listed the five tables with this company's real row counts (13 customers, 5 categories, 12 products, 195 orders, 383 order lines), the keys between them, and why `unit_price` is a copy on purpose.
- **Claude** (`claude-2.png`): asked the same plus the Karachi Foods question, it gave a correct general answer (the city was copied onto every row, 3NF stores it once) but didn't name the actual cities, so it seems to have answered without calling `compare_designs`.
- **ChatGPT** (`chatgpt.png`, browser tabs cropped out): asked both questions at once, it compared the sales data ("Compared sales data and analyzed customer city anomalies") and laid out the five tables with row counts.
- **ChatGPT** (`chatgpt-2.png`): "Who were my best customers last month, November 2026?" called `answer_business_question` with `top_customers` for 1 to 30 November and showed Karachi Foods first (PKR 112,392, 4 orders), then Capital Grocers and Gulberg Corner Shop.
- **A bug Claude found.** Claude called the same tool with the right dates but answered "the tool only handed back a row count (5)". The rows were only in `structuredContent`, and Claude shows the model just the text content. Fix: the text now carries the rows as JSON too (at most 50 short rows), with a test that the text names Karachi Foods. Redeployed. Lesson: never put the answer only in `structuredContent`.
- **Claude after the fix** (`claude-3.png`): the same question now lists all nine November customers, Karachi Foods first (Rs 112,392, 4 orders), matching ChatGPT, and notes Karachi Foods' city is Hyderabad.
- Both clients reach the same company's data, because the company comes from the token, not from the client.

## Running it

```bash
cp .dev.vars.example .dev.vars          # BETTER_AUTH_SECRET, and DATABASE_URL for step-05-dev
npm run db:migrate                      # applies db/migrations to the branch in .dev.vars
npx wrangler d1 migrations apply learn-mcp-step-05-auth --local
npm run dev
npm run seed                            # alice and bob demo users (local only)
npm run db:seed-company -- --email alice@stockroom.test
npm test                                # needs DATABASE_URL (step-05-dev)
```

## Prompts to try in Claude and ChatGPT

1. "Explain how my sales database is organized and how the tables relate."
2. "Who were my best customers last month?"
3. "Show monthly revenue for 2026 and tell me which month was strongest."
4. "Which product categories bring in the most revenue, and how much tax is that?"
5. "Why did the old spreadsheet give Karachi Foods two different cities?"

## Reflection

- What I learned: normal forms are easier to understand as anomalies you can demonstrate than as definitions, and a model only reads a tool's text content; rows hidden in `structuredContent` are invisible to it.
- What was hard, and how I got past it: Claude called the right tool with the right dates but answered "the tool only handed back a row count" because the rows were only in `structuredContent`. I put the rows in the text as well, added a test that the text names a customer, and redeployed.
- What I will learn next on my own: how to make the database enforce the company on its own, instead of relying only on our SQL filters.
