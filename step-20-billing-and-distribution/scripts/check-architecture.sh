#!/usr/bin/env bash
# Step 17: checks the rules in ARCHITECTURE.md that a text search can check.
# Prints every break as "RULE <id>: <file>:<line>: <text>" and exits 1 if
# there is one. It also fails (exit 2) if a folder it needs is missing or a
# search itself errors, so a broken check can never look like a pass.
#
# What it CANNOT catch (these rely on tests and review instead):
# - A rule broken through a variable or a helper with another name, e.g. a
#   string built at run time and passed to client.query().
# - Imports written in ways other than `import ... from "x"` or `import("x")`.
# - Tool input schemas taking a company or user id: that is checked at run
#   time by test/architecture.test.ts, which reads every tool's schema.
# - Whether the KV key or Durable Object name helper is used correctly
#   inside the allowed files.
set -uo pipefail
cd "$(dirname "$0")/.."

broken=0

need_dir() {
  if [ ! -d "$1" ]; then
    echo "CHECK ERROR: folder $1 is missing" >&2
    exit 2
  fi
}

# rule <id> <extended regex> <regex of allowed files, or "-" for none> <paths...>
rule() {
  local id="$1" pattern="$2" allowed="$3"
  shift 3
  local hits status
  hits=$(grep -rnE --include='*.ts' --include='*.tsx' --include='*.mjs' -e "$pattern" "$@" 2>/dev/null)
  status=$?
  if [ "$status" -gt 1 ]; then
    echo "CHECK ERROR: the search for rule $id failed (grep exit $status)" >&2
    exit 2
  fi
  [ -z "$hits" ] && return 0
  while IFS= read -r line; do
    local file="${line%%:*}"
    if [ "$allowed" != "-" ] && [[ "$file" =~ $allowed ]]; then continue; fi
    echo "RULE $id: $line"
    broken=1
  done <<< "$hits"
}

need_dir src
need_dir widgets
need_dir test

# A1: only the tenant database module opens a transaction and sets the company.
rule A1 "set_config\\(|\"BEGIN" '^src/(sales-db|tenant-registry)\.ts$' src
# A2: only the tenant database module and the tenants registry import the
# Postgres driver; nothing in src/ uses Neon's HTTP driver (scripts and tests may).
rule A2 "from \"pg\"|from 'pg'|import\\(\"pg\"\\)" '^src/(sales-db|tenant-registry)\.ts$' src widgets
rule A2 "@neondatabase/serverless" - src widgets
# A3: Durable Object names are built only with tenantObjectName().
hits=$(grep -rnE --include='*.ts' "idFromName\\(" src | grep -v "idFromName(tenantObjectName(" || true)
if [ -n "$hits" ]; then while IFS= read -r line; do echo "RULE A3: $line"; broken=1; done <<< "$hits"; fi
# A4: KV is read and written only in company-settings.ts (keys from tenantKey()).
rule A4 "\\bkv\\.(get|put|delete|list)\\(|TENANT_KV\\.(get|put|delete|list)\\(" '^src/company-settings\.ts$' src
# A5: secrets are read from env only where they are used.
rule A5 "env\\.BETTER_AUTH_SECRET" '^src/auth\.ts$' src
rule A5 "env\\.REQUEST_STATE_KEY" '^src/server\.ts$' src
rule A5 "env\\.STRIPE_SECRET_KEY" '^src/billing-tools\.ts$' src
rule A5 "env\\.STRIPE_WEBHOOK_SECRET" '^src/stripe-webhook\.ts$' src
rule A5 "env\\.(ENTERPRISE_)?OWNER_DATABASE_URL" - src widgets
# A6: widgets never import server code; server code never imports tests or scripts.
rule A6 "from \"(\\.\\./)+src/" - widgets
rule A6 "from \"(\\.\\./)+(test|tests|scripts)/" - src

if [ "$broken" -ne 0 ]; then
  echo "Architecture check failed. See ARCHITECTURE.md for each rule."
  exit 1
fi
echo "Architecture check passed: rules A1 to A6 hold."
