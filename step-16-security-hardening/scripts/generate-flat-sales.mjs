// Writes db/migrations/0001_staging_flat_sales.sql: a year of Stockroom's
// demo sales as the messy spreadsheet a customer would really send, one row
// per order line, with every customer and product fact repeated on each row.
//
// The data is made up but realistic, and generated from a fixed seed so the
// file is the same every time. Run it only to change the sample data:
//   npm run db:generate-flat-sales
//
// The anomalies the step teaches are put in on purpose, and NOTES.md finds
// each one with a query:
// - Karachi Foods moved to Hyderabad in August, but one later row still says
//   Karachi (an update anomaly: the city lives on every row).
// - Lahore Mart is sometimes written "Lahore Mart Pvt Ltd" (same email).
// - SKU RICE-5 is sometimes "Basmati Rice 5 kg" instead of "Basmati Rice 5kg".
// - One Spices row carries the wrong tax rate (0.18 instead of 0.10).
// - A few rows pack two products into one cell, joined with "; " (breaks 1NF).
// - Catalog prices rise on 1 June 2026; each line keeps the price it sold at.

import { writeFileSync } from "node:fs";

const OUT = new URL("../db/migrations/0001_staging_flat_sales.sql", import.meta.url);
const DEMO_ORG = "demo";

// A small seeded random generator (mulberry32), so the output never changes.
let seed = 20261201;
function rand() {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = (list) => list[Math.floor(rand() * list.length)];
const between = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));

const CATEGORIES = {
  "Grains & Pulses": 0.0,
  "Cooking Oil": 0.18,
  Beverages: 0.18,
  Spices: 0.1,
  Household: 0.18,
};

// Prices in PKR. `rise` is the catalog price from 1 June 2026.
const PRODUCTS = [
  { sku: "RICE-5", name: "Basmati Rice 5kg", category: "Grains & Pulses", price: 2450, rise: 2690 },
  { sku: "ATTA-10", name: "Chakki Atta 10kg", category: "Grains & Pulses", price: 1380, rise: 1490 },
  { sku: "DAAL-1", name: "Daal Chana 1kg", category: "Grains & Pulses", price: 420, rise: 460 },
  { sku: "OIL-5", name: "Sunflower Oil 5L", category: "Cooking Oil", price: 3150, rise: 3480 },
  { sku: "GHEE-1", name: "Banaspati Ghee 1kg", category: "Cooking Oil", price: 560, rise: 610 },
  { sku: "TEA-950", name: "Black Tea 950g", category: "Beverages", price: 1650, rise: 1650 },
  { sku: "JUICE-1", name: "Mango Juice 1L", category: "Beverages", price: 290, rise: 310 },
  { sku: "CHILI-200", name: "Red Chili Powder 200g", category: "Spices", price: 240, rise: 260 },
  { sku: "HALDI-200", name: "Turmeric Powder 200g", category: "Spices", price: 190, rise: 190 },
  { sku: "MASALA-50", name: "Biryani Masala 50g", category: "Spices", price: 120, rise: 135 },
  { sku: "SOAP-6", name: "Laundry Soap 6-pack", category: "Household", price: 540, rise: 570 },
  { sku: "DISH-500", name: "Dishwash Liquid 500ml", category: "Household", price: 330, rise: 350 },
];

const CUSTOMERS = [
  { name: "Karachi Foods", email: "orders@karachifoods.pk", city: "Karachi", weight: 6 },
  { name: "Lahore Mart", email: "buying@lahoremart.pk", city: "Lahore", weight: 6 },
  { name: "Capital Grocers", email: "hello@capitalgrocers.pk", city: "Islamabad", weight: 4 },
  { name: "Faisal Traders", email: "faisal@faisaltraders.pk", city: "Faisalabad", weight: 3 },
  { name: "Multan Wholesale", email: "accounts@multanwholesale.pk", city: "Multan", weight: 3 },
  { name: "Peshawar Cash & Carry", email: "info@peshawarcc.pk", city: "Peshawar", weight: 2 },
  { name: "Indus Superstore", email: "procure@indusstore.pk", city: "Hyderabad", weight: 3 },
  { name: "Quetta Kiryana", email: "quettakiryana@gmail.com", city: "Quetta", weight: 1 },
  { name: "Pindi Provisions", email: "pindiprovisions@gmail.com", city: "Rawalpindi", weight: 2 },
  { name: "Sialkot Daily Needs", email: "sialkotdaily@gmail.com", city: "Sialkot", weight: 2 },
  { name: "Gulberg Corner Shop", email: "gulbergcorner@gmail.com", city: "Lahore", weight: 1 },
  { name: "Clifton Grocers", email: "clifton.grocers@gmail.com", city: "Karachi", weight: 2 },
  // Ordered early in the year, then went quiet: a "lapsed" customer.
  { name: "Hyderabad Bazaar", email: "hydbazaar@gmail.com", city: "Hyderabad", weight: 2, lastMonth: 4 },
];

const weighted = CUSTOMERS.flatMap((c) => Array(c.weight).fill(c));
const PRICE_RISE = "2026-06-01";
const KARACHI_MOVE = "2026-08-01";

// A year of order dates: 1 December 2025 to 30 November 2026.
const start = Date.UTC(2025, 11, 1);
const DAYS = 365;

const rows = [];
let orderSeq = 1000;

for (let day = 0; day < DAYS; day++) {
  const date = new Date(start + day * 86_400_000).toISOString().slice(0, 10);
  const month = new Date(date).getUTCMonth() + 1;
  // About one order every two days, a little busier before Eid in March and June.
  const busy = month === 3 || month === 6 ? 0.75 : 0.5;
  if (rand() > busy) continue;

  let customer = pick(weighted);
  if (customer.lastMonth && date > "2026-04-30") customer = CUSTOMERS[0];
  const orderNo = `SO-${++orderSeq}`;

  let city = customer.city;
  let name = customer.name;
  if (customer.name === "Karachi Foods" && date >= KARACHI_MOVE) city = "Hyderabad";
  if (customer.name === "Lahore Mart" && rand() < 0.3) name = "Lahore Mart Pvt Ltd";

  // One to three different products per order.
  const lines = [];
  const used = new Set();
  const count = between(1, 3);
  while (lines.length < count) {
    const product = pick(PRODUCTS);
    if (used.has(product.sku)) continue;
    used.add(product.sku);
    const catalog = date >= PRICE_RISE ? product.rise : product.price;
    // Big customers sometimes get 5% off: the sale price differs from the list price.
    const discount = customer.weight >= 4 && rand() < 0.25 ? 0.95 : 1;
    lines.push({
      product,
      productName: product.sku === "RICE-5" && rand() < 0.3 ? "Basmati Rice 5 kg" : product.name,
      catalog,
      unitPrice: Math.round(catalog * discount),
      quantity: between(1, 12) * (customer.weight >= 4 ? 2 : 1),
    });
  }
  rows.push({ orderNo, date, name, email: customer.email, city, lines });
}

// The one later Karachi Foods row where nobody updated the city.
const stale = rows.find((r) => r.email === "orders@karachifoods.pk" && r.date >= "2026-09-15");
stale.city = "Karachi";

// Flatten to spreadsheet rows: normally one row per line. In a few orders
// whose first two lines share a category, someone typed both products into
// one row ("A; B"), which is exactly what 1NF forbids.
const sheet = [];
let packed = 0;
for (const order of rows) {
  const [a, b] = order.lines;
  const canPack = b && a.product.category === b.product.category && packed < 6 && rand() < 0.5;
  const groups = canPack ? [[a, b], ...order.lines.slice(2).map((l) => [l])] : order.lines.map((l) => [l]);
  if (canPack) packed++;
  for (const group of groups) {
    const category = group[0].product.category;
    let tax = CATEGORIES[category];
    sheet.push({
      order,
      sku: group.map((l) => l.product.sku).join("; "),
      productName: group.map((l) => l.productName).join("; "),
      category,
      tax,
      listPrice: group.map((l) => l.catalog).join("; "),
      quantity: group.map((l) => l.quantity).join("; "),
      unitPrice: group.map((l) => l.unitPrice).join("; "),
    });
  }
}

// One early Spices row typed with the wrong tax rate.
const wrongTax = sheet.find((r) => r.category === "Spices" && r.order.date >= "2026-02-01");
wrongTax.tax = 0.18;

const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const values = sheet.map((r, i) =>
  `  (${q(DEMO_ORG)}, ${i + 1}, ${q(r.order.orderNo)}, ${q(r.order.date)}, ${q(r.order.name)}, ${q(r.order.email)}, ${q(r.order.city)}, ${q(r.sku)}, ${q(r.productName)}, ${q(r.category)}, ${r.tax.toFixed(2)}, ${q(r.listPrice)}, ${q(r.quantity)}, ${q(r.unitPrice)})`,
);

const sql = `-- 0001: the spreadsheet as it arrived (generated by scripts/generate-flat-sales.mjs).
--
-- staging.flat_sales is a straight copy of the customer's sales sheet: one
-- row per order line, with the customer's name, email and city and the
-- product's name, category, tax rate and price repeated on every row. Some
-- cells hold two values joined with "; ", so those columns have to be text.
-- It is kept, unchanged, so compare_designs can show what goes wrong with it.
--
-- Every row is owned by a company (org_id, the tenant from step 4), and the
-- company is part of the primary key, like every table in this database.
-- The sample data belongs to the "demo" company; scripts/seed-company.mjs
-- copies it into a real company.

CREATE SCHEMA IF NOT EXISTS staging;

CREATE TABLE staging.flat_sales (
  org_id            text    NOT NULL,
  row_no            integer NOT NULL,          -- the spreadsheet row number
  order_no          text    NOT NULL,
  order_date        date    NOT NULL,
  customer_name     text    NOT NULL,
  customer_email    text    NOT NULL,
  customer_city     text    NOT NULL,
  product_sku       text    NOT NULL,          -- may hold "SKU-A; SKU-B"
  product_name      text    NOT NULL,          -- may hold "Name A; Name B"
  category          text    NOT NULL,
  category_tax_rate numeric(4, 2) NOT NULL,
  list_price        text    NOT NULL,          -- may hold "2450; 3150"
  quantity          text    NOT NULL,          -- may hold "4; 2"
  unit_price        text    NOT NULL,          -- may hold "2328; 3150"
  PRIMARY KEY (org_id, row_no)
);

INSERT INTO staging.flat_sales
  (org_id, row_no, order_no, order_date, customer_name, customer_email, customer_city,
   product_sku, product_name, category, category_tax_rate, list_price, quantity, unit_price)
VALUES
${values.join(",\n")};
`;

writeFileSync(OUT, sql);
console.log(`Wrote ${sheet.length} rows (${rows.length} orders, ${packed} packed rows) to ${OUT.pathname}`);
