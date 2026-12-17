// Step 18: creates an empty database next to the one in OWNER_DATABASE_URL,
// on the same Neon branch, for another environment (no new branch needed).
//
//   DEV_VARS_FILE=.dev.vars npm run db:create-database -- --name stockroom_step18_staging
//
// Then point a .dev.vars.<env> file's OWNER_DATABASE_URL at it (same URL,
// with the new database name at the end) and run the migrations there.
import { neon } from "@neondatabase/serverless";
import { databaseUrl, describeTarget } from "./db-env.mjs";

const at = process.argv.indexOf("--name");
const name = at > 0 ? process.argv[at + 1] : "";
if (!/^[a-z][a-z0-9_]{2,62}$/.test(name)) {
  console.error("Give --name with lower-case letters, digits and _ (3 to 63 characters), starting with a letter.");
  process.exit(1);
}
const url = databaseUrl("OWNER_DATABASE_URL");
const sql = neon(url);
const existing = await sql.query("SELECT 1 FROM pg_database WHERE datname = $1", [name]);
if (existing.length > 0) {
  console.log(`${name} already exists on ${describeTarget(url)}.`);
} else {
  // The name passed the check above, so quoting it is safe.
  await sql.query(`CREATE DATABASE "${name}"`);
  console.log(`Created ${name} on ${describeTarget(url)}.`);
}
