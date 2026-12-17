-- 0014: year-end sales reports built by a Cloudflare Workflow (step 13).
--
-- One row per Workflow run, keyed by the run id, in the company's own tenant
-- database. Every Workflow step writes to its run's row with a plain UPDATE
-- (or an insert that does nothing if the row is there), so a retried step
-- leaves the row exactly as one run of it would.
--
-- `summary` holds the finished report: totals for the year, by month, and
-- the top products and customers. Small (a few KB), never raw orders.

CREATE TABLE public.sales_reports (
  org_id       text        NOT NULL CHECK (length(org_id) > 0),
  run_id       uuid        NOT NULL,
  requested_by text        NOT NULL,
  report_year  integer     NOT NULL CHECK (report_year BETWEEN 2000 AND 2100),
  status       text        NOT NULL DEFAULT 'queued'
                 CHECK (status IN ('queued', 'running', 'awaiting_approval', 'published', 'refused', 'expired', 'failed')),
  current_step text        NOT NULL DEFAULT 'starting',
  summary      jsonb,
  problem      text CHECK (length(problem) <= 500),
  approver_id  text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  PRIMARY KEY (org_id, run_id)
);

CREATE INDEX sales_reports_newest ON public.sales_reports (org_id, created_at DESC);

ALTER TABLE public.sales_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales_reports FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.sales_reports TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE ON public.sales_reports TO stockroom_app;
REVOKE TRUNCATE ON public.sales_reports FROM PUBLIC, CURRENT_USER;
