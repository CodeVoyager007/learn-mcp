-- 0013: bulk order imports (step 12).
--
-- bulk_import_orders records one `imports` row, then puts the CSV rows on a
-- queue in batches. The queue consumer writes one `import_rows` row per CSV
-- row: the order it created, or why the row failed. Both tables live in
-- each company's own tenant database, under forced row-level security, like
-- every other business table.
--
-- The primary key (org_id, import_id, row_no) is what makes a retried queue
-- message safe: the order and its import_rows row are written in the same
-- transaction, so a row that already has an outcome is skipped, and two
-- deliveries of one message can't both create its orders.

CREATE TABLE public.order_imports (
  org_id         text        NOT NULL CHECK (length(org_id) > 0),
  import_id      uuid        NOT NULL,
  requested_by     text        NOT NULL,
  total_rows     integer     NOT NULL CHECK (total_rows > 0),
  batches        integer     NOT NULL CHECK (batches > 0),
  rows_created   integer     NOT NULL DEFAULT 0,
  rows_failed    integer     NOT NULL DEFAULT 0,
  status         text        NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'finished', 'stopped')),
  stop_reason text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  finished_at    timestamptz,
  PRIMARY KEY (org_id, import_id)
);

CREATE TABLE public.order_import_rows (
  org_id    text    NOT NULL,
  import_id uuid    NOT NULL,
  row_no    integer NOT NULL CHECK (row_no > 0),
  outcome   text    NOT NULL CHECK (outcome IN ('created', 'failed')),
  order_id  bigint,
  reason    text CHECK (length(reason) <= 300),
  CHECK ((outcome = 'created') = (order_id IS NOT NULL)),
  PRIMARY KEY (org_id, import_id, row_no),
  FOREIGN KEY (org_id, import_id) REFERENCES public.order_imports (org_id, import_id) ON DELETE CASCADE
);

ALTER TABLE public.order_imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_imports FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.order_imports TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE public.order_import_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_import_rows FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.order_import_rows TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The connector starts imports and updates their counts; rows are only ever
-- added. No DELETE and no TRUNCATE for either table.
GRANT SELECT, INSERT, UPDATE ON public.order_imports TO stockroom_app;
GRANT SELECT, INSERT ON public.order_import_rows TO stockroom_app;
REVOKE TRUNCATE ON public.order_imports, public.order_import_rows FROM PUBLIC, CURRENT_USER;
