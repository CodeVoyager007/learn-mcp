import type { Row, SalesDb } from "./sales-db";

// compare_designs asks one question of two designs: the flat spreadsheet as
// it arrived (staging.flat_sales) and the normalized 3NF tables. Every
// difference it reports is a real anomaly in the caller's own data.
//
// Like the business questions, each comparison is fixed SQL with the
// company as $1. Nothing here comes from the model except the comparison name.

export const COMPARISON_NAMES = [
  "customer_cities",
  "customer_names",
  "product_names",
  "category_tax_rates",
  "total_revenue",
] as const;

export type ComparisonName = (typeof COMPARISON_NAMES)[number];

export interface Comparison {
  comparison: ComparisonName;
  flat: Row[];
  normalized: Row[];
  anomalies: string[];
  explanation: string;
}

type Runner = (db: SalesDb) => Promise<Omit<Comparison, "comparison">>;

const list = (value: unknown) => (Array.isArray(value) ? value.join(", ") : String(value));

const RUNNERS: Record<ComparisonName, Runner> = {
  // The update anomaly: a city stored on every row goes out of date on some.
  async customer_cities(db) {
    const flat = await db.query(`
      SELECT customer_email AS email,
             array_agg(DISTINCT customer_city ORDER BY customer_city) AS cities,
             count(*)::int AS rows
      FROM staging.flat_sales
      WHERE org_id = $1
      GROUP BY customer_email
      HAVING count(DISTINCT customer_city) > 1
      ORDER BY customer_email`);
    const normalized = await db.query(
      `SELECT name, email, city FROM customers WHERE org_id = $1 AND email = ANY($2::text[]) ORDER BY email`,
      [flat.map((r) => r.email)],
    );
    return {
      flat,
      normalized,
      anomalies: flat.map((r) => `${r.email} has ${(r.cities as string[]).length} cities in the spreadsheet: ${list(r.cities)}.`),
      explanation:
        "The spreadsheet repeats the customer's city on every order row, so when a customer moves, old rows keep the old city and a forgotten row can contradict the rest (an update anomaly). In 3NF the city is stored once, on the customer, and every order points at that customer.",
    };
  },

  // One customer, several spellings: counting names over-counts customers.
  async customer_names(db) {
    const flat = await db.query(`
      SELECT count(DISTINCT customer_name)::int AS distinct_names,
             count(DISTINCT customer_email)::int AS distinct_emails
      FROM staging.flat_sales
      WHERE org_id = $1`);
    const variants = await db.query(`
      SELECT customer_email AS email, array_agg(DISTINCT customer_name ORDER BY customer_name) AS names
      FROM staging.flat_sales
      WHERE org_id = $1
      GROUP BY customer_email
      HAVING count(DISTINCT customer_name) > 1
      ORDER BY customer_email`);
    const normalized = await db.query(`SELECT count(*)::int AS customers FROM customers WHERE org_id = $1`);
    return {
      flat: [...flat, ...variants],
      normalized,
      anomalies: variants.map((r) => `${r.email} is written as: ${list(r.names)}.`),
      explanation:
        "Typed by hand on every row, one customer's name drifts, so counting distinct names gives more customers than really exist. In 3NF each customer is one row, identified by a key (and kept unique by email), so the count is exact.",
    };
  },

  // A product fact repeated per sale: the same SKU, two names.
  async product_names(db) {
    const flat = await db.query(`
      SELECT product_sku AS sku, array_agg(DISTINCT product_name ORDER BY product_name) AS names, count(*)::int AS rows
      FROM staging.flat_sales
      WHERE org_id = $1
      GROUP BY product_sku
      HAVING count(DISTINCT product_name) > 1 OR product_sku LIKE '%;%'
      ORDER BY product_sku`);
    const normalized = await db.query(
      `SELECT sku, name FROM products WHERE org_id = $1 AND sku = ANY($2::text[]) ORDER BY sku`,
      [flat.filter((r) => !String(r.sku).includes(";")).map((r) => r.sku)],
    );
    return {
      flat,
      normalized,
      anomalies: flat.map((r) =>
        String(r.sku).includes(";")
          ? `"${r.sku}" is two products packed into one cell (${r.rows} row(s)), which breaks 1NF: it can't be counted as either.`
          : `SKU ${r.sku} has ${(r.names as string[]).length} names: ${list(r.names)}.`,
      ),
      explanation:
        "The product's name is repeated on every sale, so spellings drift, and some rows hold two products in one cell. 1NF splits those cells into one row per product; 2NF moves the name to the products table, where each SKU has exactly one name.",
    };
  },

  // A category fact stored on products' rows: a typo gives a category two rates.
  async category_tax_rates(db) {
    const flat = await db.query(`
      SELECT category, category_tax_rate::float8 AS tax_rate, count(*)::int AS rows
      FROM staging.flat_sales
      WHERE org_id = $1
        AND category IN (
          SELECT category FROM staging.flat_sales WHERE org_id = $1
          GROUP BY category HAVING count(DISTINCT category_tax_rate) > 1)
      GROUP BY category, category_tax_rate
      ORDER BY category, rows DESC`);
    const normalized = await db.query(
      `SELECT name AS category, tax_rate::float8 AS tax_rate FROM categories WHERE org_id = $1 ORDER BY name`,
    );
    const anomalies = [...new Set(flat.map((r) => r.category))].map((category) => {
      const rates = flat.filter((r) => r.category === category).map((r) => `${r.tax_rate} on ${r.rows} row(s)`);
      return `${category} has more than one tax rate: ${rates.join(", ")}.`;
    });
    return {
      flat,
      normalized,
      anomalies,
      explanation:
        "The tax rate depends on the category, not on the sale, yet the spreadsheet stores it on every row, so one mistyped row gives a category two rates (a transitive dependency that 3NF removes). In 3NF the rate lives once, on the category.",
    };
  },

  // Totals: the flat sheet can't even be summed where cells hold two values.
  async total_revenue(db) {
    const flat = await db.query(`
      SELECT round(sum(quantity::numeric * unit_price::numeric) FILTER (WHERE quantity NOT LIKE '%;%'), 2)::float8 AS summable_revenue,
             count(*) FILTER (WHERE quantity LIKE '%;%')::int AS rows_that_cannot_be_summed
      FROM staging.flat_sales
      WHERE org_id = $1`);
    const normalized = await db.query(`
      SELECT round(sum(quantity * unit_price), 2)::float8 AS revenue, count(*)::int AS order_lines
      FROM order_items
      WHERE org_id = $1`);
    const skipped = Number(flat[0]?.rows_that_cannot_be_summed ?? 0);
    const missing = Number(normalized[0]?.revenue ?? 0) - Number(flat[0]?.summable_revenue ?? 0);
    return {
      flat,
      normalized,
      anomalies:
        skipped === 0
          ? []
          : [`${skipped} spreadsheet row(s) hold two quantities in one cell, so a SUM over the sheet misses ${missing.toFixed(2)} of revenue.`],
      explanation:
        "In the spreadsheet a cell like \"4; 2\" is text, not a number, so totals either fail or silently skip those rows. In 1NF and beyond every quantity and price is one number in its own row, so the total is complete.",
    };
  },
};

export async function compareDesigns(db: SalesDb, comparison: ComparisonName): Promise<Comparison> {
  return { comparison, ...(await RUNNERS[comparison](db)) };
}
