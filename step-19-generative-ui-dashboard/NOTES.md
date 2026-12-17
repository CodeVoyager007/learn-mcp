Live server: https://learn-mcp-step-19.ayeshamughal2162c.workers.dev/mcp

# Step 19: Generative UI dashboard

## The design: the question picks the screen

There are no menus. The person asks, and the model calls the tool whose widget answers the question. Each tool call shows one widget, so the model picks the single screen that fits and adds a second only when asked. The monthly-sales-review skill (v1.1.0) holds the map from questions to screens, so every client gets the same guidance.

## Ten intents and what answers them

| # | The person asks | Tool | Widget | Skill |
|---|---|---|---|---|
| 1 | "How did we do last quarter?" | `review_sales_period` (`last_quarter`) | Sales review | monthly-sales-review |
| 2 | "Give me the monthly review for November." | `review_sales_period` (custom dates) | Sales review | monthly-sales-review |
| 3 | "How are we doing this month?" | `get_sales_kpis` (`this_month`) | KPI cards | |
| 4 | "Are sales up on last month?" | `get_sales_kpis` (`last_month`) | KPI cards | |
| 5 | "Revenue month by month for 2026." | `get_sales_summary` (`month`) | Sales chart | |
| 6 | "Which products sell best?" | `get_sales_summary` (`product`) | Sales chart | |
| 7 | "Find Karachi Foods' orders." | `list_orders` (`customer`) | Orders table | |
| 8 | "I need to take a new order." | `prepare_order` | Order form | |
| 9 | "Build the year-end report for 2026." | `generate_sales_report` | Report status | |
| 10 | "Which customers have gone quiet?" | `answer_business_question` (`lapsed_customers`) | none (text) | |

## What changed

- **New tools** (`src/dashboard-tools.ts`): `get_sales_kpis` (revenue, orders, customers and average order for a period, each against the period before) and `review_sales_period` (those plus revenue by month, top 5 products and top 5 customers). Periods are named the way people say them (`last_quarter`, `this_year`, `last_30_days`, or custom dates); `src/periods.ts` turns them into exact dates and the period before.
- **Widget library** (`widgets/shared/ui.tsx`): `Panel`, `Status`, `KpiRow`, `BarList`, `DataTable` and `money()`, with shared styles. The new `kpi-cards` and `sales-dashboard` widgets are built from it, and the sales chart and orders table were rebuilt on it, so every screen looks and behaves the same. Each widget's description says which tool uses it, which helps the model pick.
- **Governance stays the same**: the new tools are read-only, take no company or user id (a test checks), run through `forTenant`, and say in their text that product and customer names are data. Writes still need their approvals from step 16.
- **Evals**: 20 dashboard intents in `evals/dashboard-intents.json` (`npm run evals -- --set dashboard`) and a manual sheet in `evals/dashboard-manual.md`.

## Tenant isolation

`test/dashboard.test.ts`: a company with no sales gets zeros and empty lists for the same period in which the seeded company has numbers; the numbers for the seeded company match a direct database query for that company only; neither tool takes a company or user field. The cross-tenant suite lists the two new widget pages and still finds no company data in any URI.

## Evaluation results

Manual sheet (`evals/dashboard-manual.md`), ChatGPT, 14 December 2026, production: 16 of 20 passed. d04 and d07 asked for quick numbers and got the sales review dashboard instead of the KPI cards. d09 (top products) and d10 (top customers) got no server widget; ChatGPT drew its own cards. d15 was asked as a follow-up in the d14 chat. Claude (claude.ai, same day, one shared chat): 14 of 20 passed. d05, d15 and d18 were answered in text from earlier results, d13 asked questions instead of opening the form, and d16 and d17 showed a widget where a plain answer was expected. Automated run: Not run, there is no Claude API key set up.

Seen working in screenshots with other wording: the Q3 review dashboard (Claude and ChatGPT) and the revenue by month chart (Claude and ChatGPT).

Tenant tests against the real databases (`tests/tenancy`): 43 of 43 passed with `--retry=2`. Two runs without retry got 40 of 43, both times from dropped database connections.

## Retrospective: where generative UI helps, and where a fixed UI is better

Where it worked well:

- Questions with a time in them ("last quarter", "this month"). The period names map straight to a tool argument, and the review screen answers the whole question at once.
- Mixed follow-ups in one chat: the review, then "show me those orders", then "take a new order", each with the right screen, without anyone learning where things are.
- One library made new screens cheap: the two new widgets are mostly composition of existing parts.

Where a fixed UI would be better:

- Daily work done the same way every time (checking today's orders, entering many orders). A fixed screen with saved filters is faster than asking, and it never picks the wrong view.
- Comparing many periods or slicing many ways at once. One widget per call means a pivot-table style analysis turns into several calls; a real dashboard tool does this better.
- Exact, auditable reports. The model may choose a slightly different period or screen for similar wording, so a board report should come from a fixed report (step 13's year-end report) rather than a generated screen.
- Clients without MCP Apps get only text, so the screen can't be relied on; every tool still returns its numbers in text for that reason.

## Tests

`npm test`: 299 of 299 passed in 23 files locally.

## Screenshots

- `claude.png`: the Q3 review dashboard. `screenshots/claude-this-month.png` is the same kind of widget for December (all zeros, there are no December sales).
- `chatgpt.png`: the Q3 review dashboard. `screenshots/` also has the sales chart and the December review.
- `screenshots/claude-sales-chart.png`: the revenue by month chart in Claude, the second kind of widget.

## Problems I hit

- **A regex leaked into my tool schema.** A Zod `.regex` with `\p{Cc}` in `src/playbook.ts` was published in the tool's JSON Schema, which some clients can reject. I replaced it with `.refine`, which runs only on my server. I learned that the schema a client sees has to stay simple.
- **Neon connections dropped.** While I reran the tests, they failed with `Connection terminated unexpectedly` and no assertion failures. It was the connection, not my code, so I ran the tests again. I learned to read the error before changing anything.

## Reflection

- What I learned: The model picks the screen, so tool names and descriptions are the real menu. I asked about this month and ChatGPT opened the full review, not the KPI cards.
- What was hard and how I got past it: The "last quarter" test failed with "token expired" because faking the clock made the test token look old.
- What I will learn next on my own: Make the descriptions of the KPI and review tools harder to mix up.
