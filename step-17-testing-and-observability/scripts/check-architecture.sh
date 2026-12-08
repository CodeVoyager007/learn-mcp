#!/usr/bin/env bash
# Step 17: the architecture check. Fails when a change crosses a boundary
# written down in ARCHITECTURE.md. Run by CI on every push and by hand:
#
#   ./scripts/check-architecture.sh
#
# Exits 0 when every rule holds; exits 1 and names each offending file:line
# otherwise. It reads source text only, so it runs anywhere (no build, no
# database, no network).
set -u
cd "$(dirname "$0")/.."

fail=0
violations=0

# check <rule name> <extended regex> <allowed file regex> [<what to do>]
check() {
  local name="$1" pattern="$2" allowed="$3"
  local hits
  hits=$(grep -RInE "$pattern" src --include='*.ts' 2>/dev/null | grep -vE "^(${allowed}):" | grep -vE ':[0-9]+:[[:space:]]*//' || true)
  if [ -n "$hits" ]; then
    echo "FAIL: $name" >&2
    echo "$hits" | sed 's/^/  /' >&2
    fail=1
    violations=$((violations + 1))
  fi
}

# 1. One door to Postgres. Only src/db.ts may import the driver or open a
#    connection; every tool and background job goes through forTenant.
check "Postgres driver only in src/db.ts" 'from "pg"' 'src/db\.ts'
check "Postgres connection only in src/db.ts" 'new[[:space:]]+Client\(' 'src/db\.ts'

# 2. Only the tenant router picks a database (the Hyperdrive bindings) and
#    only it sets which company a transaction is for.
check "Hyperdrive binding only in src/db.ts" 'env\.HYPERDRIVE' 'src/db\.ts'
check "app.tenant_id only in src/db.ts" "set_config\('app\.tenant_id'" 'src/db\.ts'

# 3. Workers AI (embeddings) only through the embedder.
check "Workers AI only in src/embed.ts" 'env\.AI\b' 'src/embed\.ts'

# 4. The tools layer never touches auth storage: sessions, tokens, OAuth
#    clients and signing keys stay inside src/auth.
check "tools never import the auth module" 'from "\.\./auth|from "\.\./\.\./auth' 'src/auth/'

# 5. No Stripe key material in source; keys arrive as bindings only.
check "no Stripe secret literals" 'sk_(test|live)_|whsec_[A-Za-z0-9]{8}' '^$'

if [ "$fail" -ne 0 ]; then
  echo "" >&2
  echo "Architecture check failed: $violations rule(s) broken. See ARCHITECTURE.md." >&2
  exit 1
fi

echo "Architecture check passed: 7 rules, no boundary crossed."
