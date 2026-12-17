-- 0004: demo data for a sample company: three suppliers, twelve products,
-- opening stock, a few weeks of sales, and two purchase orders (one waiting
-- for approval, one received). Used by scripts/seed-company.mjs and the
-- tests. Only the owner can run it: the connector has no rights on the demo
-- schema.
--
--   SELECT demo.seed_company('<org id>', '<user id>');
--
-- It refuses a company that already has products, so it never doubles data.

CREATE SCHEMA demo;
REVOKE ALL ON SCHEMA demo FROM PUBLIC;

CREATE FUNCTION demo.seed_company(p_org text, p_user text) RETURNS integer
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $$
DECLARE
  s_rice bigint; s_tea bigint; s_pack bigint;
  po1 bigint; po2 bigint;
  p record;
  n integer := 0;
BEGIN
  IF p_org IS NULL OR length(p_org) = 0 THEN RAISE EXCEPTION 'company id required'; END IF;
  IF EXISTS (SELECT 1 FROM products WHERE org_id = p_org) THEN RAISE EXCEPTION 'company % already has products', p_org; END IF;

  INSERT INTO suppliers (org_id, name, email, phone, lead_time_days, terms) VALUES
    (p_org, 'Indus Grains', 'orders@indusgrains.example', '+92 21 3555 0101', 5, 'Net 30. Free delivery over PKR 50,000. Damaged bags replaced within 7 days.')
    RETURNING supplier_id INTO s_rice;
  INSERT INTO suppliers (org_id, name, email, phone, lead_time_days, terms) VALUES
    (p_org, 'Margalla Tea Co', 'sales@margallatea.example', '+92 51 2777 0202', 10, 'Net 15. Minimum order 20 cartons. Returns accepted unopened within 14 days.')
    RETURNING supplier_id INTO s_tea;
  INSERT INTO suppliers (org_id, name, email, phone, lead_time_days, terms) VALUES
    (p_org, 'Clifton Packaging', 'hello@cliftonpack.example', '+92 21 3444 0303', 3, 'Cash on delivery. No returns on printed items.')
    RETURNING supplier_id INTO s_pack;

  INSERT INTO products (org_id, sku, name, unit, supplier_id, unit_cost, reorder_point, reorder_qty) VALUES
    (p_org, 'RICE-5', 'Basmati rice 5 kg', 'bag', s_rice, 1650, 40, 100),
    (p_org, 'RICE-25', 'Basmati rice 25 kg', 'bag', s_rice, 7800, 10, 30),
    (p_org, 'ATTA-10', 'Chakki atta 10 kg', 'bag', s_rice, 1200, 30, 80),
    (p_org, 'DAAL-1', 'Moong daal 1 kg', 'pack', s_rice, 420, 25, 60),
    (p_org, 'TEA-950', 'Black tea 950 g', 'pack', s_tea, 1350, 20, 48),
    (p_org, 'TEA-GRN', 'Green tea 25 bags', 'box', s_tea, 260, 15, 40),
    (p_org, 'TEA-CTN', 'Black tea carton (12 packs)', 'carton', s_tea, 15600, 4, 10),
    (p_org, 'BOX-S', 'Shipping box small', 'each', s_pack, 35, 200, 500),
    (p_org, 'BOX-L', 'Shipping box large', 'each', s_pack, 70, 100, 300),
    (p_org, 'TAPE-48', 'Packing tape 48 mm', 'roll', s_pack, 120, 30, 72),
    (p_org, 'BAG-PP', 'PP bag 10 kg', 'each', s_pack, 18, 300, 1000),
    (p_org, 'LBL-A4', 'Label sheets A4', 'pack', NULL, 450, 5, 20);

  -- Opening stock, then some sales, leaving a few products low on purpose.
  FOR p IN SELECT product_id, sku, reorder_point, reorder_qty FROM products WHERE org_id = p_org ORDER BY product_id LOOP
    INSERT INTO stock_movements (org_id, product_id, change, kind, note, recorded_by, recorded_at)
      VALUES (p_org, p.product_id, p.reorder_point + p.reorder_qty, 'opening', 'Opening count', p_user, now() - interval '30 days');
    INSERT INTO stock_movements (org_id, product_id, change, kind, recorded_by, recorded_at)
      VALUES (p_org, p.product_id,
              -CASE WHEN p.sku IN ('RICE-5', 'TEA-950', 'BOX-S', 'LBL-A4') THEN p.reorder_qty + 5 ELSE p.reorder_qty / 3 + 1 END,
              'sold', p_user, now() - interval '10 days');
    n := n + 1;
  END LOOP;

  -- A received order (stock already in) and one waiting for a manager.
  INSERT INTO purchase_orders (org_id, po_number, supplier_id, status, note, draft_id, created_by, decided_by, decided_at, received_by, received_at, created_at)
    VALUES (p_org, 'PO-0001', s_pack, 'received', 'Monthly boxes', gen_random_uuid(), p_user, p_user, now() - interval '20 days', p_user, now() - interval '18 days', now() - interval '21 days')
    RETURNING po_id INTO po1;
  INSERT INTO purchase_order_lines (org_id, po_id, product_id, quantity, unit_cost)
    SELECT p_org, po1, product_id, 200, unit_cost FROM products WHERE org_id = p_org AND sku = 'BOX-L';
  INSERT INTO stock_movements (org_id, product_id, change, kind, po_id, recorded_by, recorded_at)
    SELECT p_org, product_id, 200, 'po_received', po1, p_user, now() - interval '18 days' FROM products WHERE org_id = p_org AND sku = 'BOX-L';

  INSERT INTO purchase_orders (org_id, po_number, supplier_id, note, draft_id, created_by, created_at)
    VALUES (p_org, 'PO-0002', s_tea, 'Before the Ramadan rush', gen_random_uuid(), p_user, now() - interval '1 day')
    RETURNING po_id INTO po2;
  INSERT INTO purchase_order_lines (org_id, po_id, product_id, quantity, unit_cost)
    SELECT p_org, po2, product_id, CASE sku WHEN 'TEA-950' THEN 48 ELSE 40 END, unit_cost FROM products WHERE org_id = p_org AND sku IN ('TEA-950', 'TEA-GRN');

  RETURN n;
END
$$;
REVOKE EXECUTE ON FUNCTION demo.seed_company(text, text) FROM PUBLIC;

-- Removes one company's inventory rows (tests and the owner's clean-up).
CREATE FUNCTION demo.clear_company(p_org text) RETURNS void
LANGUAGE sql SECURITY INVOKER SET search_path = public, pg_temp AS $$
  DELETE FROM stock_movements WHERE org_id = p_org;
  DELETE FROM purchase_order_lines WHERE org_id = p_org;
  DELETE FROM purchase_orders WHERE org_id = p_org;
  DELETE FROM products WHERE org_id = p_org;
  DELETE FROM suppliers WHERE org_id = p_org;
$$;
REVOKE EXECUTE ON FUNCTION demo.clear_company(text) FROM PUBLIC;
