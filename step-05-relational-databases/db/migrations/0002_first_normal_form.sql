-- 0002: first normal form (1NF).
--
-- The rule: every cell holds one value, and there are no repeating groups.
--
-- What breaks it in staging.flat_sales: product_sku, product_name,
-- list_price, quantity and unit_price sometimes hold two values in one cell
-- ("RICE-5; ATTA-10"). You can't total a quantity of "4; 2", and you can't
-- find every sale of ATTA-10 without string matching.
--
-- The fix: one row per product per order. A row is now identified by
-- (org_id, order_no, product_sku), and every column has a real type, so
-- quantities and prices are numbers again and can carry CHECK constraints.

CREATE TABLE staging.sales_1nf (
  org_id            text          NOT NULL,
  order_no          text          NOT NULL,
  order_date        date          NOT NULL,
  customer_name     text          NOT NULL,
  customer_email    text          NOT NULL,
  customer_city     text          NOT NULL,
  product_sku       text          NOT NULL,
  product_name      text          NOT NULL,
  category          text          NOT NULL,
  category_tax_rate numeric(4, 2) NOT NULL,
  list_price        numeric(10, 2) NOT NULL CHECK (list_price >= 0),
  quantity          integer       NOT NULL CHECK (quantity > 0),
  unit_price        numeric(10, 2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_no, product_sku)
);

-- The move is a function of one company, so the same SQL can run again later
-- for another company (see 0005). unnest() with several arrays walks them side
-- by side: the first SKU goes with the first name, quantity and price. If a
-- cell had a different number of values than its neighbours, unnest pads with
-- NULL and the NOT NULL constraints stop the migration, rather than guessing.
CREATE FUNCTION staging.to_1nf(p_org text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO staging.sales_1nf
    (org_id, order_no, order_date, customer_name, customer_email, customer_city,
     product_sku, product_name, category, category_tax_rate, list_price, quantity, unit_price)
  SELECT f.org_id, f.order_no, f.order_date, f.customer_name, f.customer_email, f.customer_city,
         trim(x.sku), trim(x.name), f.category, f.category_tax_rate,
         trim(x.list_price)::numeric, trim(x.quantity)::integer, trim(x.unit_price)::numeric
  FROM staging.flat_sales AS f
  CROSS JOIN LATERAL unnest(
    string_to_array(f.product_sku, ';'),
    string_to_array(f.product_name, ';'),
    string_to_array(f.list_price, ';'),
    string_to_array(f.quantity, ';'),
    string_to_array(f.unit_price, ';')
  ) AS x(sku, name, list_price, quantity, unit_price)
  WHERE f.org_id = p_org;
$$;

SELECT staging.to_1nf(org_id) FROM (SELECT DISTINCT org_id FROM staging.flat_sales) AS companies;
