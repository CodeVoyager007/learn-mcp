-- 0002: the inventory data, in third normal form.
--
--   suppliers 1--* products 1--* stock_movements
--   suppliers 1--* purchase_orders 1--* purchase_order_lines *--1 products
--
-- - Stock on hand is never stored: it is the sum of a product's movements,
--   so it can't drift from the history that explains it.
-- - A purchase order's supplier is on the order, not on each line; a line
--   keeps the unit cost agreed when it was ordered (it can differ from the
--   product's current cost later).
-- - Every key includes org_id and every foreign key does too, so a row can
--   only ever point at a row of the same company, even if a bug tried.
-- - Free text that comes from people (supplier terms, notes) is data the
--   model must not obey; the tools label it when they return it.

CREATE TABLE public.suppliers (
  org_id         text    NOT NULL CHECK (length(org_id) > 0),
  supplier_id    bigint  GENERATED ALWAYS AS IDENTITY,
  name           text    NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  email          text    CHECK (email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  phone          text    CHECK (length(phone) <= 40),
  lead_time_days integer NOT NULL DEFAULT 7 CHECK (lead_time_days BETWEEN 0 AND 365),
  terms          text    CHECK (length(terms) <= 1000),
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, supplier_id),
  UNIQUE (org_id, name)
);

CREATE TABLE public.products (
  org_id        text          NOT NULL CHECK (length(org_id) > 0),
  product_id    bigint        GENERATED ALWAYS AS IDENTITY,
  sku           text          NOT NULL CHECK (sku ~ '^[A-Z0-9][A-Z0-9-]{0,31}$'),
  name          text          NOT NULL CHECK (length(name) BETWEEN 1 AND 160),
  unit          text          NOT NULL DEFAULT 'each' CHECK (length(unit) BETWEEN 1 AND 20),
  supplier_id   bigint,
  unit_cost     numeric(12,2) NOT NULL CHECK (unit_cost >= 0),
  reorder_point integer       NOT NULL CHECK (reorder_point >= 0),
  reorder_qty   integer       NOT NULL CHECK (reorder_qty > 0),
  created_at    timestamptz   NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, sku),
  FOREIGN KEY (org_id, supplier_id) REFERENCES public.suppliers (org_id, supplier_id)
);

CREATE TABLE public.purchase_orders (
  org_id      text        NOT NULL CHECK (length(org_id) > 0),
  po_id       bigint      GENERATED ALWAYS AS IDENTITY,
  po_number   text        NOT NULL CHECK (po_number ~ '^PO-[0-9]{4,8}$'),
  supplier_id bigint      NOT NULL,
  status      text        NOT NULL DEFAULT 'awaiting_approval'
                          CHECK (status IN ('awaiting_approval', 'approved', 'rejected', 'received', 'cancelled')),
  note        text        CHECK (length(note) <= 500),
  -- The Durable Object draft this order came from: submitting the same
  -- draft twice finds this row instead of creating a second order.
  draft_id    uuid        NOT NULL,
  created_by  text        NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  decided_by  text,
  decided_at  timestamptz,
  decision_note text      CHECK (length(decision_note) <= 300),
  received_by text,
  received_at timestamptz,
  PRIMARY KEY (org_id, po_id),
  UNIQUE (org_id, po_number),
  UNIQUE (org_id, draft_id),
  FOREIGN KEY (org_id, supplier_id) REFERENCES public.suppliers (org_id, supplier_id),
  CHECK ((status IN ('approved', 'rejected', 'received')) = (decided_at IS NOT NULL)),
  CHECK ((status = 'received') = (received_at IS NOT NULL))
);

CREATE TABLE public.purchase_order_lines (
  org_id     text          NOT NULL,
  po_id      bigint        NOT NULL,
  product_id bigint        NOT NULL,
  quantity   integer       NOT NULL CHECK (quantity BETWEEN 1 AND 100000),
  unit_cost  numeric(12,2) NOT NULL CHECK (unit_cost >= 0),
  PRIMARY KEY (org_id, po_id, product_id),
  FOREIGN KEY (org_id, po_id) REFERENCES public.purchase_orders (org_id, po_id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, product_id) REFERENCES public.products (org_id, product_id)
);

CREATE TABLE public.stock_movements (
  org_id      text        NOT NULL CHECK (length(org_id) > 0),
  movement_id bigint      GENERATED ALWAYS AS IDENTITY,
  product_id  bigint      NOT NULL,
  change      integer     NOT NULL CHECK (change <> 0 AND change BETWEEN -100000 AND 100000),
  kind        text        NOT NULL CHECK (kind IN ('opening', 'received', 'sold', 'adjusted', 'po_received')),
  po_id       bigint,
  note        text        CHECK (length(note) <= 300),
  recorded_by text        NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, movement_id),
  FOREIGN KEY (org_id, product_id) REFERENCES public.products (org_id, product_id),
  FOREIGN KEY (org_id, po_id) REFERENCES public.purchase_orders (org_id, po_id),
  CHECK ((kind = 'po_received') = (po_id IS NOT NULL))
);
CREATE INDEX stock_movements_product ON public.stock_movements (org_id, product_id, recorded_at DESC);
-- A purchase order's goods are received once: one movement per product per order.
CREATE UNIQUE INDEX stock_movements_po_once ON public.stock_movements (org_id, po_id, product_id) WHERE po_id IS NOT NULL;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['suppliers', 'products', 'purchase_orders', 'purchase_order_lines', 'stock_movements'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON public.%I TO stockroom_app
      USING (org_id = current_setting('app.tenant_id', true))
      WITH CHECK (org_id = current_setting('app.tenant_id', true))$p$, t);
  END LOOP;
END
$$;

-- What the tools need, and no more. Movements are append-only: a mistake is
-- corrected with another movement, never by editing history. Orders change
-- status, never their lines. No DELETE anywhere.
GRANT SELECT, INSERT ON public.suppliers, public.products, public.stock_movements, public.purchase_order_lines TO stockroom_app;
GRANT SELECT, INSERT ON public.purchase_orders TO stockroom_app;
GRANT UPDATE (status, decided_by, decided_at, decision_note, received_by, received_at) ON public.purchase_orders TO stockroom_app;
REVOKE TRUNCATE ON public.suppliers, public.products, public.purchase_orders, public.purchase_order_lines, public.stock_movements FROM PUBLIC, CURRENT_USER;
