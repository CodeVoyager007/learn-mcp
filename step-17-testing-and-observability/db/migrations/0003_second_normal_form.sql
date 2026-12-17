-- 0003: second normal form (2NF).
--
-- The rule: in a table with a composite key, every other column depends on
-- the WHOLE key, not on part of it.
--
-- What breaks it in staging.sales_1nf, whose key is (org_id, order_no, product_sku):
-- - order_date, customer_name, customer_email and customer_city depend on
--   order_no alone. They repeat on every line of the same order.
-- - product_name, category, category_tax_rate and list_price depend on
--   product_sku alone. They repeat on every sale of that product, which is how
--   RICE-5 ended up with two different names.
-- - Only quantity and unit_price depend on the whole key: how many of this
--   product were on this order, and at what price.
--
-- The fix: three tables, one per thing the key's parts describe.
-- These 2NF tables stay in staging: they are a stage of the walkthrough,
-- and 0004 builds the final design from them.

CREATE TABLE staging.orders_2nf (
  org_id         text NOT NULL,
  order_no       text NOT NULL,
  order_date     date NOT NULL,
  customer_name  text NOT NULL,
  customer_email text NOT NULL,
  customer_city  text NOT NULL,
  PRIMARY KEY (org_id, order_no)
);

CREATE TABLE staging.products_2nf (
  org_id            text          NOT NULL,
  product_sku       text          NOT NULL,
  product_name      text          NOT NULL,
  category          text          NOT NULL,
  category_tax_rate numeric(4, 2) NOT NULL,
  list_price        numeric(10, 2) NOT NULL CHECK (list_price >= 0),
  PRIMARY KEY (org_id, product_sku)
);

CREATE TABLE staging.order_items_2nf (
  org_id      text          NOT NULL,
  order_no    text          NOT NULL,
  product_sku text          NOT NULL,
  quantity    integer       NOT NULL CHECK (quantity > 0),
  unit_price  numeric(10, 2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_no, product_sku),
  -- The company is part of every foreign key, so a line can only point at an
  -- order and a product of its own company.
  FOREIGN KEY (org_id, order_no) REFERENCES staging.orders_2nf (org_id, order_no),
  FOREIGN KEY (org_id, product_sku) REFERENCES staging.products_2nf (org_id, product_sku)
);

-- When the copies disagree, which value wins? For a product, the most recent
-- sale's category and list price (that is the current catalog), and the name
-- most rows use (mode()), so one typo can't rename a product. DISTINCT ON
-- keeps the first row of each group in the ORDER BY order.
CREATE FUNCTION staging.to_2nf(p_org text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO staging.orders_2nf (org_id, order_no, order_date, customer_name, customer_email, customer_city)
  SELECT DISTINCT ON (order_no) org_id, order_no, order_date, customer_name, customer_email, customer_city
  FROM staging.sales_1nf
  WHERE org_id = p_org
  ORDER BY order_no;

  INSERT INTO staging.products_2nf (org_id, product_sku, product_name, category, category_tax_rate, list_price)
  SELECT latest.org_id, latest.product_sku, names.name, latest.category, latest.category_tax_rate, latest.list_price
  FROM (
    SELECT DISTINCT ON (product_sku) org_id, product_sku, category, category_tax_rate, list_price
    FROM staging.sales_1nf
    WHERE org_id = p_org
    ORDER BY product_sku, order_date DESC, order_no DESC
  ) AS latest
  JOIN (
    SELECT product_sku, mode() WITHIN GROUP (ORDER BY product_name) AS name
    FROM staging.sales_1nf
    WHERE org_id = p_org
    GROUP BY product_sku
  ) AS names ON names.product_sku = latest.product_sku;

  INSERT INTO staging.order_items_2nf (org_id, order_no, product_sku, quantity, unit_price)
  SELECT org_id, order_no, product_sku, quantity, unit_price
  FROM staging.sales_1nf
  WHERE org_id = p_org;
$$;

SELECT staging.to_2nf(org_id) FROM (SELECT DISTINCT org_id FROM staging.sales_1nf) AS companies;
