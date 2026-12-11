-- 0011: the company playbook (step 10). One row per company, in the
-- company's own tenant database, under the same forced row-level security as
-- every other business table. The values are plain data a company admin
-- typed. The server renders them into the company-playbook skill as quoted
-- data, never as instructions.

CREATE TABLE public.company_playbooks (
  org_id                 text PRIMARY KEY CHECK (length(org_id) > 0),
  monthly_revenue_target numeric(14, 2) CHECK (monthly_revenue_target >= 0),
  monthly_order_target   integer CHECK (monthly_order_target >= 0),
  product_terms          text[] NOT NULL DEFAULT '{}' CHECK (cardinality(product_terms) <= 10),
  sign_off_steps         text[] NOT NULL DEFAULT '{}' CHECK (cardinality(sign_off_steps) <= 10),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  updated_by             text NOT NULL
);

ALTER TABLE public.company_playbooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_playbooks FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.company_playbooks TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Read, and the insert-or-update that update_company_playbook runs. No DELETE.
GRANT SELECT, INSERT, UPDATE ON public.company_playbooks TO stockroom_app;

REVOKE TRUNCATE ON public.company_playbooks FROM PUBLIC, CURRENT_USER;
