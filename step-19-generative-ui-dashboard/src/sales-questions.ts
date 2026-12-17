// The ten business questions answer_business_question can answer. Each one is
// a fixed SQL query that we wrote and reviewed. The model picks a question by
// name and may pass a date range and a limit; it never writes SQL.
//
// Conventions in every query:
// - $1 is always the caller's company (bound by SalesDb, never by the model),
//   and every table in the query is filtered on it or joined on it.
// - $2 and $3 are the optional start and end dates (NULL = no bound).
// - Revenue is quantity x unit_price: what the line SOLD for, not today's
//   catalog price. That is why unit_price is copied onto every order line.
// - Money and rates come back as float8 so JSON gets numbers, not strings.

export const QUESTION_NAMES = [
  "monthly_revenue",
  "top_products",
  "top_customers",
  "revenue_by_category",
  "revenue_by_city",
  "average_order_value",
  "repeat_customers",
  "lapsed_customers",
  "products_not_sold",
  "price_changes",
] as const;

export type QuestionName = (typeof QUESTION_NAMES)[number];

export interface QuestionInput {
  start_date?: string;
  end_date?: string;
  limit: number;
}

interface Question {
  summary: string;
  sql: string;
  // The parameters after $1, in placeholder order.
  args(input: QuestionInput): unknown[];
}

const range = (i: QuestionInput) => [i.start_date ?? null, i.end_date ?? null];
const rangeAndLimit = (i: QuestionInput) => [...range(i), i.limit];

// The date filter on orders o, written once so every query reads the same.
const IN_RANGE = "($2::date IS NULL OR o.ordered_on >= $2::date) AND ($3::date IS NULL OR o.ordered_on <= $3::date)";

// Orders joined to their lines. Further joins go after it, then WHERE_RANGE.
const FROM_LINES = `
      FROM orders AS o
      JOIN order_items AS i ON i.org_id = o.org_id AND i.order_id = o.order_id`;

// Inside the company and the date range.
const WHERE_RANGE = `
      WHERE o.org_id = $1 AND ${IN_RANGE}`;

export const QUESTIONS: Record<QuestionName, Question> = {
  monthly_revenue: {
    summary: "Revenue and number of orders per calendar month.",
    sql: `
      SELECT to_char(date_trunc('month', o.ordered_on), 'YYYY-MM') AS month,
             count(DISTINCT o.order_id)::int AS orders,
             round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
      ${FROM_LINES}${WHERE_RANGE}
      GROUP BY 1
      ORDER BY 1
      LIMIT 36`,
    args: range,
  },

  top_products: {
    summary: "Products ranked by revenue, with units sold.",
    sql: `
      SELECT p.sku, p.name, c.name AS category,
             sum(i.quantity)::int AS units,
             round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
      ${FROM_LINES}
      JOIN products AS p ON p.org_id = i.org_id AND p.product_id = i.product_id
      JOIN categories AS c ON c.org_id = p.org_id AND c.category_id = p.category_id
      ${WHERE_RANGE}
      GROUP BY p.product_id, p.sku, p.name, c.name
      ORDER BY revenue DESC, p.sku
      LIMIT $4`,
    args: rangeAndLimit,
  },

  top_customers: {
    summary: "Customers ranked by revenue (the best customers), with their order count.",
    sql: `
      SELECT cu.name AS customer, cu.city,
             count(DISTINCT o.order_id)::int AS orders,
             round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
      ${FROM_LINES}
      JOIN customers AS cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
      ${WHERE_RANGE}
      GROUP BY cu.customer_id, cu.name, cu.city
      ORDER BY revenue DESC, cu.name
      LIMIT $4`,
    args: rangeAndLimit,
  },

  revenue_by_category: {
    summary: "Revenue per product category, with the category's tax rate and the tax that revenue carries.",
    sql: `
      SELECT c.name AS category, c.tax_rate::float8 AS tax_rate,
             sum(i.quantity)::int AS units,
             round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue,
             round(sum(i.quantity * i.unit_price) * c.tax_rate, 2)::float8 AS tax
      ${FROM_LINES}
      JOIN products AS p ON p.org_id = i.org_id AND p.product_id = i.product_id
      JOIN categories AS c ON c.org_id = p.org_id AND c.category_id = p.category_id
      ${WHERE_RANGE}
      GROUP BY c.category_id, c.name, c.tax_rate
      ORDER BY revenue DESC`,
    args: range,
  },

  revenue_by_city: {
    summary: "Revenue per customer city (each customer's current city).",
    sql: `
      SELECT cu.city,
             count(DISTINCT cu.customer_id)::int AS customers,
             count(DISTINCT o.order_id)::int AS orders,
             round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
      ${FROM_LINES}
      JOIN customers AS cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
      ${WHERE_RANGE}
      GROUP BY cu.city
      ORDER BY revenue DESC`,
    args: range,
  },

  average_order_value: {
    summary: "Number of orders, total revenue and average order value.",
    sql: `
      SELECT count(*)::int AS orders,
             coalesce(round(sum(order_total), 2), 0)::float8 AS revenue,
             coalesce(round(avg(order_total), 2), 0)::float8 AS average_order_value
      FROM (
        SELECT o.order_id, sum(i.quantity * i.unit_price) AS order_total
        ${FROM_LINES}${WHERE_RANGE}
        GROUP BY o.order_id
      ) AS per_order`,
    args: range,
  },

  repeat_customers: {
    summary: "Customers with two or more orders, most orders first.",
    sql: `
      SELECT cu.name AS customer, cu.city,
             count(*)::int AS orders,
             min(o.ordered_on)::text AS first_order,
             max(o.ordered_on)::text AS last_order
      FROM orders AS o
      JOIN customers AS cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
      WHERE o.org_id = $1 AND ${IN_RANGE}
      GROUP BY cu.customer_id, cu.name, cu.city
      HAVING count(*) >= 2
      ORDER BY orders DESC, cu.name
      LIMIT $4`,
    args: rangeAndLimit,
  },

  lapsed_customers: {
    summary:
      "Customers who have ordered before but not in the 90 days up to end_date (or up to the company's latest order when end_date is left out).",
    sql: `
      WITH as_of AS (
        SELECT coalesce($2::date, max(ordered_on)) AS day FROM orders WHERE org_id = $1
      )
      SELECT cu.name AS customer, cu.city,
             max(o.ordered_on)::text AS last_order,
             ((SELECT day FROM as_of) - max(o.ordered_on))::int AS days_since_last_order
      FROM customers AS cu
      JOIN orders AS o ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
      WHERE cu.org_id = $1 AND o.ordered_on <= (SELECT day FROM as_of)
      GROUP BY cu.customer_id, cu.name, cu.city
      HAVING max(o.ordered_on) < (SELECT day FROM as_of) - 90
      ORDER BY last_order
      LIMIT $3`,
    // Only an end date matters here: "lapsed as of when".
    args: (i) => [i.end_date ?? null, i.limit],
  },

  products_not_sold: {
    summary: "Catalog products with no sales in the period, with when each last sold.",
    sql: `
      SELECT p.sku, p.name, c.name AS category,
             (SELECT max(o2.ordered_on)::text
                FROM order_items AS i2
                JOIN orders AS o2 ON o2.org_id = i2.org_id AND o2.order_id = i2.order_id
               WHERE i2.org_id = p.org_id AND i2.product_id = p.product_id) AS last_sold
      FROM products AS p
      JOIN categories AS c ON c.org_id = p.org_id AND c.category_id = p.category_id
      WHERE p.org_id = $1
        AND NOT EXISTS (
          SELECT 1
          FROM order_items AS i
          JOIN orders AS o ON o.org_id = i.org_id AND o.order_id = i.order_id
          WHERE i.org_id = p.org_id AND i.product_id = p.product_id AND ${IN_RANGE}
        )
      ORDER BY p.sku`,
    args: range,
  },

  price_changes: {
    summary:
      "Products sold at more than one price, with the lowest, highest and average sale price next to today's list price. Shows why each order line keeps the price it sold at.",
    sql: `
      SELECT p.sku, p.name,
             p.list_price::float8 AS list_price_now,
             min(i.unit_price)::float8 AS lowest_sale_price,
             max(i.unit_price)::float8 AS highest_sale_price,
             round(avg(i.unit_price), 2)::float8 AS average_sale_price,
             count(DISTINCT i.unit_price)::int AS distinct_prices
      ${FROM_LINES}
      JOIN products AS p ON p.org_id = i.org_id AND p.product_id = i.product_id
      ${WHERE_RANGE}
      GROUP BY p.product_id, p.sku, p.name, p.list_price
      HAVING count(DISTINCT i.unit_price) > 1
      ORDER BY distinct_prices DESC, p.sku
      LIMIT $4`,
    args: rangeAndLimit,
  },
};
