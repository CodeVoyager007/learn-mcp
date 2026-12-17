// Moves a company between tiers in the tenants registry (migration 0007).
// Owner-only: the Worker's connector role can't change a tier, by design.
//
//   npm run db:set-tier -- --email them@example.com --tier enterprise --binding HYPERDRIVE_ENTERPRISE [--remote]
//   npm run db:set-tier -- --org <companyId> --tier shared
//
// It changes WHERE the server looks for the company's data, not the data
// itself. So it refuses to move a company that already has sales in the
// shared database: an empty company is moved first, then seeded in its new
// home with `npm run db:seed-company -- --db enterprise`.
//
// It writes to the shared database in OWNER_DATABASE_URL (.dev.vars or the
// environment), and with --email looks the company up in the local D1, or
// the deployed one with --remote.

import { execFileSync } from "node:child_process";
import { neon } from "@neondatabase/serverless";
import { databaseUrl, describeTarget } from "./db-env.mjs";

// Step 18: --env staging or --env production picks that environment's auth
// database; without it, the local dev one.
const envAt = process.argv.indexOf("--env");
const TARGET_ENV = envAt > 0 ? process.argv[envAt + 1] : null;
if (TARGET_ENV !== null && !["staging", "production"].includes(TARGET_ENV)) {
  console.error("--env must be staging or production");
  process.exit(1);
}
const D1_NAME = TARGET_ENV === "staging" ? "learn-mcp-step-18-staging-auth" : TARGET_ENV === "production" ? "learn-mcp-step-18-auth" : "learn-mcp-step-18-dev-auth";
const ENV_ARGS = TARGET_ENV ? ["--env", TARGET_ENV] : [];

function arg(name) {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
}

const tier = arg("--tier");
const binding = arg("--binding") ?? null;
if (tier !== "shared" && tier !== "enterprise") {
  console.error("Pass --tier shared or --tier enterprise (with --binding HYPERDRIVE_<NAME>).");
  process.exit(1);
}
if ((tier === "enterprise") !== (binding !== null) || (binding && !/^HYPERDRIVE_[A-Z0-9_]+$/.test(binding))) {
  console.error("The enterprise tier needs --binding HYPERDRIVE_<NAME> (a Hyperdrive binding in wrangler.jsonc); the shared tier takes none.");
  process.exit(1);
}

let orgId = arg("--org");
const email = arg("--email");
if (!orgId && email) {
  const safe = email.replace(/'/g, "''");
  const out = execFileSync(
    "npx",
    [
      "wrangler", "d1", "execute", D1_NAME, ...ENV_ARGS, process.argv.includes("--remote") ? "--remote" : "--local", "--json", "--command",
      `SELECT o.id AS orgId, o.name AS name, m.role AS role FROM member m JOIN organization o ON o.id = m.organizationId JOIN user u ON u.id = m.userId WHERE lower(u.email) = lower('${safe}')`,
    ],
    { encoding: "utf8" },
  );
  const owned = JSON.parse(out)[0].results.filter((c) => c.role.split(",").includes("admin"));
  if (owned.length !== 1) {
    console.error(`${email} is admin of ${owned.length} companies. Pass --org instead.`);
    process.exit(1);
  }
  orgId = owned[0].orgId;
  console.log(`Company: ${owned[0].name} (${orgId})`);
}
if (!orgId) {
  console.error("Pass --email or --org.");
  process.exit(1);
}

const url = databaseUrl();
const sql = neon(url);
const [{ count }] = await sql.query("SELECT count(*)::int AS count FROM orders WHERE org_id = $1", [orgId]);
if (tier === "enterprise" && count > 0) {
  console.error(`Company ${orgId} has ${count} orders in the shared database. Moving its data is a separate job; this script only moves empty companies.`);
  process.exit(1);
}
const rows = await sql.query("UPDATE tenants SET tier = $2, db_binding = $3 WHERE org_id = $1 RETURNING tier, db_binding", [orgId, tier, binding]);
if (rows.length === 0) {
  console.error(`Company ${orgId} has no tenants row on ${describeTarget(url)}. It is provisioned when its first user signs up.`);
  process.exit(1);
}
console.log(`Company ${orgId} is now on the ${tier} tier${binding ? ` (${binding})` : ""}, in the registry on ${describeTarget(url)}.`);
