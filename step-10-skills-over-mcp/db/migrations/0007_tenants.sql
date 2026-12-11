-- 0007: the tenants registry. One row per company says which tier it is on
-- and, for the enterprise tier, which Hyperdrive binding reaches its own
-- database. The tenant router (src/tenant-router.ts) reads it on every /mcp
-- request. A company with no row is refused: it never defaults to shared.
--
-- It lives in the SHARED database. Every tenant database runs the same
-- numbered migrations, so a dedicated database has this table too, but
-- empty and never read.

CREATE TABLE public.tenants (
  org_id     text PRIMARY KEY CHECK (length(org_id) > 0 AND org_id <> 'demo'),
  tier       text NOT NULL CHECK (tier IN ('shared', 'enterprise')),
  -- The name of the Worker binding, never a connection string: the secret
  -- stays inside Hyperdrive. Shared companies have none.
  db_binding text CHECK (db_binding ~ '^HYPERDRIVE_[A-Z0-9_]+$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((tier = 'shared') = (db_binding IS NULL))
);

ALTER TABLE public.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenants FORCE ROW LEVEL SECURITY;

-- The connector may read only its own company's row.
GRANT SELECT, INSERT ON public.tenants TO stockroom_app;
CREATE POLICY tenant_read ON public.tenants FOR SELECT TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true));

-- A new company provisions itself, from the sign-up hook, and only onto the
-- shared tier. Moving a company to the enterprise tier is an owner-only
-- script (scripts/set-tenant-tier.mjs), so no tool or bug in the Worker can
-- point a company at another database.
CREATE POLICY tenant_self_provision ON public.tenants FOR INSERT TO stockroom_app
  WITH CHECK (org_id = current_setting('app.tenant_id', true) AND tier = 'shared' AND db_binding IS NULL);

-- Row-level security doesn't apply to TRUNCATE.
REVOKE TRUNCATE ON public.tenants FROM PUBLIC, CURRENT_USER;
