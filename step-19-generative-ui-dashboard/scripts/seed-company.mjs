// Copies the demo company's sales into YOUR company, so your signed-in
// account sees data in Claude and ChatGPT.
//
//   npm run db:seed-company -- --email you@example.com          local D1
//   npm run db:seed-company -- --email you@example.com --remote deployed D1
//   npm run db:seed-company -- --org <companyId>
//   add --db enterprise to seed into the dedicated enterprise database
//   (the company's tenants row must point there: npm run db:set-tier)
//
// With --email it looks up the companies that user belongs to in the auth
// database (D1) and seeds the one they are an admin of. It writes to the Neon
// branch in DATABASE_URL (or .dev.vars), using staging.copy_demo_sales, which
// refuses a company that already has sales.

import { execFileSync } from "node:child_process";
import { neon } from "@neondatabase/serverless";
import { databaseUrl, describeTarget, selectedDatabase } from "./db-env.mjs";

// Step 18: --env staging or --env production picks that environment's auth
// database; without it, the local dev one.
const envAt = process.argv.indexOf("--env");
const TARGET_ENV = envAt > 0 ? process.argv[envAt + 1] : null;
if (TARGET_ENV !== null && !["staging", "production"].includes(TARGET_ENV)) {
  console.error("--env must be staging or production");
  process.exit(1);
}
const D1_NAME = TARGET_ENV === "staging" ? "learn-mcp-step-19-staging-auth" : TARGET_ENV === "production" ? "learn-mcp-step-19-auth" : "learn-mcp-step-19-dev-auth";
const ENV_ARGS = TARGET_ENV ? ["--env", TARGET_ENV] : [];

function arg(name) {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
}

function companiesFor(email, remote) {
  // The email goes in as a bound parameter would in the Worker: escaped, so
  // a quote in it can't change the SQL.
  const safe = email.replace(/'/g, "''");
  const out = execFileSync(
    "npx",
    [
      "wrangler", "d1", "execute", D1_NAME, ...ENV_ARGS, remote ? "--remote" : "--local", "--json", "--command",
      `SELECT o.id AS orgId, o.name AS name, m.role AS role FROM member m JOIN organization o ON o.id = m.organizationId JOIN user u ON u.id = m.userId WHERE lower(u.email) = lower('${safe}')`,
    ],
    { encoding: "utf8" },
  );
  return JSON.parse(out)[0].results;
}

let orgId = arg("--org");
const email = arg("--email");
if (!orgId && email) {
  const companies = companiesFor(email, process.argv.includes("--remote"));
  const owned = companies.filter((c) => c.role.split(",").includes("admin"));
  if (owned.length !== 1) {
    console.error(`${email} is admin of ${owned.length} companies. Pass --org with one of:`);
    for (const c of companies) console.error(`  ${c.orgId}  ${c.name} (${c.role})`);
    process.exit(1);
  }
  orgId = owned[0].orgId;
  console.log(`Company: ${owned[0].name} (${orgId})`);
}
if (!orgId) {
  console.error("Usage: npm run db:seed-company -- --email you@example.com [--remote]   or   -- --org <companyId>");
  process.exit(1);
}

const url = databaseUrl(`${selectedDatabase().prefix}OWNER_DATABASE_URL`);
const sql = neon(url);
const [{ orders }] = await sql.query("SELECT staging.copy_demo_sales($1) AS orders", [orgId]);
console.log(`Copied ${orders} demo orders into company ${orgId} on ${describeTarget(url)}.`);
