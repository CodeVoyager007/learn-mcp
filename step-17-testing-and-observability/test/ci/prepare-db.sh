#!/usr/bin/env bash
# Step 17, CI only: builds the two test databases (shared and enterprise) on
# the Postgres service container, the way Neon has them: an owner role that
# bypasses row-level security but is not a superuser, and the stockroom_app
# connector role the Worker uses. Then it writes .dev.vars for the tests.
#
# Needs: PGHOST, PGPORT, PGUSER (a superuser) and PGPASSWORD set for psql.
set -euo pipefail
cd "$(dirname "$0")/../.."

OWNER_PW=ci-owner
APP_PW=ci-app
psql -v ON_ERROR_STOP=1 -qc "DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'neondb_owner') THEN CREATE ROLE neondb_owner LOGIN PASSWORD '$OWNER_PW'; END IF; END \$\$;"
# Superuser only while the migrations run (pgvector needs it), then the Neon shape.
psql -v ON_ERROR_STOP=1 -qc "ALTER ROLE neondb_owner SUPERUSER LOGIN PASSWORD '$OWNER_PW'"
for db in stock_shared stock_ent; do
  psql -v ON_ERROR_STOP=1 -qc "DROP DATABASE IF EXISTS $db WITH (FORCE)"
  psql -v ON_ERROR_STOP=1 -qc "CREATE DATABASE $db OWNER neondb_owner"
  for file in db/migrations/*.sql; do
    PGUSER=neondb_owner PGPASSWORD=$OWNER_PW psql -v ON_ERROR_STOP=1 -q -1 -d "$db" -f "$file" >/dev/null
  done
  names=$(ls db/migrations | sed "s/.*/('&')/" | paste -sd, -)
  PGUSER=neondb_owner PGPASSWORD=$OWNER_PW psql -v ON_ERROR_STOP=1 -q -d "$db" -c \
    "CREATE TABLE IF NOT EXISTS public.schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now());
     INSERT INTO public.schema_migrations (name) VALUES $names ON CONFLICT DO NOTHING;"
done
psql -v ON_ERROR_STOP=1 -qc "ALTER ROLE stockroom_app LOGIN PASSWORD '$APP_PW'"
psql -v ON_ERROR_STOP=1 -qc "ALTER ROLE neondb_owner NOSUPERUSER BYPASSRLS CREATEROLE"

host=${PGHOST:-127.0.0.1}
port=${PGPORT:-5432}
cat > .dev.vars <<VARS
BETTER_AUTH_SECRET=ci-only-secret-0123456789abcdef0123456789
BETTER_AUTH_URL=http://localhost:8787
REQUEST_STATE_KEY=ci-only-approval-key-0123456789abcdef012345
OWNER_DATABASE_URL=postgresql://neondb_owner:$OWNER_PW@$host:$port/stock_shared
APP_DATABASE_URL=postgresql://stockroom_app:$APP_PW@$host:$port/stock_shared
ENTERPRISE_OWNER_DATABASE_URL=postgresql://neondb_owner:$OWNER_PW@$host:$port/stock_ent
ENTERPRISE_APP_DATABASE_URL=postgresql://stockroom_app:$APP_PW@$host:$port/stock_ent
CF_ACCOUNT_ID=none
VARS
echo "test databases ready"
