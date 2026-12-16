-- 0005: copy the demo sales into a real company, and remove a company's sales.
--
-- A new Stockroom customer signs up with an empty company. To try the tools
-- with real-looking data, scripts/seed-company.mjs calls copy_demo_sales with
-- that company's id. The tests use the same function for their own companies,
-- and delete_company_sales to clean up afterwards.
--
-- These are admin functions, run by scripts and tests with the owner's
-- connection. The MCP tools never call them: every tool runs in a READ ONLY
-- transaction (see src/sales-db.ts), where these would fail.

CREATE FUNCTION staging.copy_demo_sales(p_target text) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE
  copied integer;
BEGIN
  IF p_target IS NULL OR length(trim(p_target)) = 0 OR p_target = 'demo' THEN
    RAISE EXCEPTION 'copy_demo_sales needs a real company id, not %', coalesce(p_target, 'NULL');
  END IF;
  -- Never mix demo rows into a company that already has sales of its own.
  IF EXISTS (SELECT 1 FROM staging.flat_sales WHERE org_id = p_target)
     OR EXISTS (SELECT 1 FROM orders WHERE org_id = p_target) THEN
    RAISE EXCEPTION 'Company % already has sales data', p_target;
  END IF;

  INSERT INTO staging.flat_sales
    (org_id, row_no, order_no, order_date, customer_name, customer_email, customer_city,
     product_sku, product_name, category, category_tax_rate, list_price, quantity, unit_price)
  SELECT p_target, row_no, order_no, order_date, customer_name, customer_email, customer_city,
         product_sku, product_name, category, category_tax_rate, list_price, quantity, unit_price
  FROM staging.flat_sales
  WHERE org_id = 'demo';

  -- The same three steps the migrations ran, for this one company.
  PERFORM staging.to_1nf(p_target);
  PERFORM staging.to_2nf(p_target);
  PERFORM staging.to_3nf(p_target);

  SELECT count(*) INTO copied FROM orders WHERE org_id = p_target;
  RETURN copied;
END;
$$;

CREATE FUNCTION staging.delete_company_sales(p_org text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_org = 'demo' THEN
    RAISE EXCEPTION 'Refusing to delete the demo company';
  END IF;
  -- Children before parents, so no foreign key is ever left dangling.
  DELETE FROM order_items WHERE org_id = p_org;
  DELETE FROM orders WHERE org_id = p_org;
  DELETE FROM products WHERE org_id = p_org;
  DELETE FROM customers WHERE org_id = p_org;
  DELETE FROM categories WHERE org_id = p_org;
  DELETE FROM staging.order_items_2nf WHERE org_id = p_org;
  DELETE FROM staging.orders_2nf WHERE org_id = p_org;
  DELETE FROM staging.products_2nf WHERE org_id = p_org;
  DELETE FROM staging.sales_1nf WHERE org_id = p_org;
  DELETE FROM staging.flat_sales WHERE org_id = p_org;
END;
$$;
