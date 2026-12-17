-- 0001: Stockroom Inventory's base: the connector role, the tenants
-- registry, per-company settings and the tool audit log.
--
-- Two roles:
-- - The OWNER (OWNER_DATABASE_URL, neondb_owner on Neon) runs migrations and
--   seed scripts. On Neon it has BYPASSRLS, so the Worker never uses it.
-- - stockroom_app, the CONNECTOR, the only role the Worker uses (through
--   Hyperdrive): no BYPASSRLS, no schema rights, only the grants below. It
--   is created here, not in the Neon console, so it never joins
--   neon_superuser. It starts with no password; scripts/connector-password.mjs
--   gives it LOGIN and a password per database.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_app') THEN
    CREATE ROLE stockroom_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT;
  END IF;
END
$$;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO stockroom_app;

-- Every table below holds one company's rows per org_id and has forced
-- row-level security with one policy: USING and WITH CHECK both compare
-- org_id to app.tenant_id, which src/inventory-db.ts sets for one
-- transaction from the verified token. With no company set, nothing is
-- visible and nothing can be written.

-- The tenants registry: a company is served only once it has a row here
-- (created by the sign-up hook). Shared tier only on this server.
CREATE TABLE public.tenants (
  org_id     text PRIMARY KEY CHECK (length(org_id) > 0),
  tier       text NOT NULL DEFAULT 'shared' CHECK (tier = 'shared'),
  db_binding text CHECK (db_binding IS NULL),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_read ON public.tenants FOR SELECT TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_self_provision ON public.tenants FOR INSERT TO stockroom_app
  WITH CHECK (org_id = current_setting('app.tenant_id', true) AND tier = 'shared' AND db_binding IS NULL);
GRANT SELECT, INSERT ON public.tenants TO stockroom_app;

CREATE TABLE public.company_settings (
  org_id           text PRIMARY KEY CHECK (length(org_id) > 0),
  currency         text NOT NULL DEFAULT 'PKR' CHECK (currency ~ '^[A-Z]{3}$'),
  low_stock_buffer integer NOT NULL DEFAULT 0 CHECK (low_stock_buffer BETWEEN 0 AND 1000),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  updated_by       text NOT NULL
);
ALTER TABLE public.company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.company_settings TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
GRANT SELECT, INSERT, UPDATE ON public.company_settings TO stockroom_app;

-- One row per tool call: company, user, tool, outcome, duration. Never the
-- arguments or the result. Append-only for the connector.
CREATE TABLE public.tool_audit (
  org_id      text        NOT NULL CHECK (length(org_id) > 0),
  entry       bigint      GENERATED ALWAYS AS IDENTITY,
  user_id     text        NOT NULL CHECK (length(user_id) BETWEEN 1 AND 128),
  tool        text        NOT NULL CHECK (tool ~ '^[a-z_]{1,64}$'),
  outcome     text        NOT NULL CHECK (outcome IN ('ok', 'error', 'needs_approval', 'rate_limited', 'failed', 'over_limit')),
  duration_ms integer     NOT NULL CHECK (duration_ms >= 0),
  request_id  text,
  called_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, entry)
);
CREATE INDEX tool_audit_recent ON public.tool_audit (org_id, called_at DESC);
ALTER TABLE public.tool_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tool_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.tool_audit TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
GRANT SELECT, INSERT ON public.tool_audit TO stockroom_app;

-- Row-level security doesn't apply to TRUNCATE, so neither role keeps it.
REVOKE TRUNCATE ON public.tenants, public.company_settings, public.tool_audit FROM PUBLIC, CURRENT_USER;
