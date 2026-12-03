-- 0008: per-company settings. One row per company, in the company's own
-- tenant database (shared or dedicated), under the same forced row-level
-- security as the sales tables. The Worker caches it in Workers KV under
-- org:<orgId>:settings; this table stays the source of truth.

CREATE TABLE public.company_settings (
  org_id            text PRIMARY KEY CHECK (length(org_id) > 0),
  currency          text NOT NULL DEFAULT 'PKR' CHECK (currency ~ '^[A-Z]{3}$'),
  fiscal_year_start smallint NOT NULL DEFAULT 7 CHECK (fiscal_year_start BETWEEN 1 AND 12),
  sales_threshold   numeric(14, 2) NOT NULL DEFAULT 100000 CHECK (sales_threshold >= 0),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  updated_by        text NOT NULL
);

ALTER TABLE public.company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.company_settings TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Read, and the insert-or-update that update_company_settings runs. No
-- DELETE: a company's settings go when the company is closed, by the owner.
GRANT SELECT, INSERT, UPDATE ON public.company_settings TO stockroom_app;

REVOKE TRUNCATE ON public.company_settings FROM PUBLIC, CURRENT_USER;
