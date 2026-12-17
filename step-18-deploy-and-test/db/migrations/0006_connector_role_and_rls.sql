-- 0006: a least-privilege role for the Worker, and row-level security.
--
-- Two roles from now on:
-- - The OWNER (the role in OWNER_DATABASE_URL, neondb_owner on Neon) runs
--   migrations and the seed scripts. On Neon it has BYPASSRLS, so the Worker
--   must never connect as it.
-- - stockroom_app, the CONNECTOR, is the only role the Worker uses (through
--   Hyperdrive). It can read business rows and insert orders, nothing more:
--   no schema changes, no UPDATE, DELETE or TRUNCATE, no BYPASSRLS, and no
--   membership in neon_superuser. It is created here with SQL rather than in
--   the Neon console or neonctl on purpose: those add the role to
--   neon_superuser, whose BYPASSRLS it could then borrow with SET ROLE.
--
-- The role is created without a password, so this file holds no secret.
-- scripts/connector-password.mjs gives it LOGIN and a password per branch.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_app') THEN
    CREATE ROLE stockroom_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT;
  END IF;
END
$$;

-- Nobody but the owner creates objects in public.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO stockroom_app;

-- Reads for every tool; inserts only where create_order writes.
GRANT SELECT ON customers, categories, products, orders, order_items TO stockroom_app;
GRANT INSERT ON orders, order_items TO stockroom_app;

-- compare_designs reads the original spreadsheet, and nothing else in staging.
GRANT USAGE ON SCHEMA staging TO stockroom_app;
GRANT SELECT ON staging.flat_sales TO stockroom_app;

-- Postgres lets every role (PUBLIC) execute new functions by default. The
-- staging functions copy and delete whole companies, so only the owner may
-- run them. (They are SECURITY INVOKER, so even then they would run under
-- the caller's row-level security.)
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA staging FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA staging REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- Row-level security doesn't apply to TRUNCATE, so neither role keeps it.
-- (The connector never had it; the owner gets it by owning the tables.)
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public FROM PUBLIC, CURRENT_USER;
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA staging FROM PUBLIC, CURRENT_USER;

-- Row-level security on every table that holds a company's rows: the five
-- 3NF tables and the staging copies of the spreadsheet.
--
-- ENABLE turns the policies on; FORCE applies them to the table's owner
-- too. One policy per table, for the connector, does both jobs:
-- - USING: which rows a query may see, update or delete.
-- - WITH CHECK: which rows it may insert or update to. Without it, Postgres
--   reuses USING, but we write it out so nobody "simplifies" it to true.
--
-- current_setting('app.tenant_id', true) is the company forTenant() sets
-- for one transaction. With no company set it is NULL (or '' on a pooled
-- connection that set it once before), which equals no org_id: a query that
-- forgot to set the company sees nothing and can write nothing.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'public.customers', 'public.categories', 'public.products', 'public.orders', 'public.order_items',
    'staging.flat_sales', 'staging.sales_1nf', 'staging.orders_2nf', 'staging.products_2nf', 'staging.order_items_2nf'
  ] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %s TO stockroom_app
         USING (org_id = current_setting(''app.tenant_id'', true))
         WITH CHECK (org_id = current_setting(''app.tenant_id'', true))',
      t
    );
  END LOOP;
END
$$;
