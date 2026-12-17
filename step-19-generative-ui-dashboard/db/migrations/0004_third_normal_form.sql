-- 0004: third normal form (3NF), the design the tools use.
--
-- The rule: no column depends on another non-key column. Each fact is stored
-- once, in the table it describes.
--
-- What breaks it in the 2NF tables:
-- - staging.orders_2nf: order_no -> customer_email -> customer_name, customer_city.
--   The city is a fact about the customer, not the order, so when Karachi Foods
--   moved, every old order still said Karachi and one new one did too.
-- - staging.products_2nf: product_sku -> category -> category_tax_rate.
--   The tax rate is a fact about the category, so one mistyped row gave Spices
--   two rates.
--
-- The fix: customers and categories become tables of their own, and orders and
-- products point at them by key.
--
-- Every table is owned by a company. org_id is part of every primary key and
-- every foreign key (book lesson 19.7), so no row can ever point at another
-- company's row, and every query the tools run filters on it.

CREATE TABLE categories (
  org_id      text   NOT NULL,
  category_id bigint GENERATED ALWAYS AS IDENTITY,
  name        text   NOT NULL CHECK (length(trim(name)) > 0),
  tax_rate    numeric(4, 2) NOT NULL CHECK (tax_rate >= 0 AND tax_rate <= 1),
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)
);

CREATE TABLE customers (
  org_id      text   NOT NULL,
  customer_id bigint GENERATED ALWAYS AS IDENTITY,
  name        text   NOT NULL CHECK (length(trim(name)) > 0),
  email       text   NOT NULL CHECK (email LIKE '_%@_%'),
  city        text   NOT NULL,
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email)
);

CREATE TABLE products (
  org_id      text   NOT NULL,
  product_id  bigint GENERATED ALWAYS AS IDENTITY,
  sku         text   NOT NULL CHECK (length(trim(sku)) > 0),
  name        text   NOT NULL CHECK (length(trim(name)) > 0),
  category_id bigint NOT NULL,
  -- Today's catalog price.
  list_price  numeric(10, 2) NOT NULL CHECK (list_price >= 0),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, sku),
  FOREIGN KEY (org_id, category_id) REFERENCES categories (org_id, category_id)
);

CREATE TABLE orders (
  org_id      text   NOT NULL,
  order_id    bigint GENERATED ALWAYS AS IDENTITY,
  order_no    text   NOT NULL,
  customer_id bigint NOT NULL,
  ordered_on  date   NOT NULL,
  PRIMARY KEY (org_id, order_id),
  UNIQUE (org_id, order_no),
  FOREIGN KEY (org_id, customer_id) REFERENCES customers (org_id, customer_id)
);

CREATE TABLE order_items (
  org_id     text   NOT NULL,
  order_id   bigint NOT NULL,
  product_id bigint NOT NULL,
  quantity   integer NOT NULL CHECK (quantity > 0),
  -- A copy on purpose: the price this line SOLD at. It breaks 3NF on purpose,
  -- because a sale must not change when the catalog price changes later.
  unit_price numeric(10, 2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_id, product_id),
  FOREIGN KEY (org_id, order_id) REFERENCES orders (org_id, order_id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id)
);

-- The tools filter by company and date, and join lines to products and
-- orders to customers. These indexes match those paths.
CREATE INDEX orders_by_date ON orders (org_id, ordered_on);
CREATE INDEX orders_by_customer ON orders (org_id, customer_id);
CREATE INDEX order_items_by_product ON order_items (org_id, product_id);

-- Moves one company's 2NF data into the final tables. When copies disagree:
-- - a customer's city comes from their most recent order (people move), and
--   their name is the spelling most orders use (mode());
-- - a category's tax rate is the one most sale rows agree on (mode()), so
--   one mistyped row can't change it.
CREATE FUNCTION staging.to_3nf(p_org text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO categories (org_id, name, tax_rate)
  SELECT org_id, category, mode() WITHIN GROUP (ORDER BY category_tax_rate)
  FROM staging.sales_1nf
  WHERE org_id = p_org
  GROUP BY org_id, category
  ORDER BY category;

  INSERT INTO customers (org_id, name, email, city)
  SELECT latest.org_id, names.name, latest.customer_email, latest.customer_city
  FROM (
    SELECT DISTINCT ON (customer_email) org_id, customer_email, customer_city
    FROM staging.orders_2nf
    WHERE org_id = p_org
    ORDER BY customer_email, order_date DESC, order_no DESC
  ) AS latest
  JOIN (
    SELECT customer_email, mode() WITHIN GROUP (ORDER BY customer_name) AS name
    FROM staging.orders_2nf
    WHERE org_id = p_org
    GROUP BY customer_email
  ) AS names ON names.customer_email = latest.customer_email
  ORDER BY latest.customer_email;

  INSERT INTO products (org_id, sku, name, category_id, list_price)
  SELECT p.org_id, p.product_sku, p.product_name, c.category_id, p.list_price
  FROM staging.products_2nf AS p
  JOIN categories AS c ON c.org_id = p.org_id AND c.name = p.category
  WHERE p.org_id = p_org
  ORDER BY p.product_sku;

  INSERT INTO orders (org_id, order_no, customer_id, ordered_on)
  SELECT o.org_id, o.order_no, c.customer_id, o.order_date
  FROM staging.orders_2nf AS o
  JOIN customers AS c ON c.org_id = o.org_id AND c.email = o.customer_email
  WHERE o.org_id = p_org
  ORDER BY o.order_date, o.order_no;

  INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
  SELECT i.org_id, o.order_id, p.product_id, i.quantity, i.unit_price
  FROM staging.order_items_2nf AS i
  JOIN orders AS o ON o.org_id = i.org_id AND o.order_no = i.order_no
  JOIN products AS p ON p.org_id = i.org_id AND p.sku = i.product_sku
  WHERE i.org_id = p_org;
$$;

SELECT staging.to_3nf(org_id) FROM (SELECT DISTINCT org_id FROM staging.orders_2nf) AS companies;
