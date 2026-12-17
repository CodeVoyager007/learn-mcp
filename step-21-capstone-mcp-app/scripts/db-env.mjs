// Finds the Neon connection strings for the db: scripts.
// A variable in the environment wins (use it to target another branch);
// otherwise it is read from .dev.vars, the same file `wrangler dev` uses.
// Values are never printed: only the host, so you can see which branch.
//
// - OWNER_DATABASE_URL: the owner role. Migrations and seeding only.
// - APP_DATABASE_URL: the stockroom_app connector role, the one the Worker
//   uses through Hyperdrive.

import { existsSync, readFileSync } from "node:fs";

// Step 18: DEV_VARS_FILE picks another file for another environment, e.g.
// DEV_VARS_FILE=.dev.vars.staging npm run db:migrate:all. Both are git-ignored.
const varsFile = process.env.DEV_VARS_FILE ?? ".dev.vars";
if (!/^\.dev\.vars(\.[a-z]+)?$/.test(varsFile)) {
  console.error(`DEV_VARS_FILE must be .dev.vars or .dev.vars.<name>, not ${varsFile}`);
  process.exit(1);
}
export const DEV_VARS = new URL(`../${varsFile}`, import.meta.url);

export function devVar(name) {
  if (process.env[name]) return process.env[name];
  if (existsSync(DEV_VARS)) {
    for (const line of readFileSync(DEV_VARS, "utf8").split(/\r?\n/)) {
      const match = line.match(new RegExp(`^\\s*${name}\\s*=\\s*"?([^"]+)"?\\s*$`));
      if (match) return match[1];
    }
  }
  return undefined;
}

export function databaseUrl(name = "OWNER_DATABASE_URL") {
  const url = devVar(name);
  if (url) return url;
  console.error(`No ${name}: set it in .dev.vars (see .dev.vars.example) or in the environment.`);
  process.exit(1);
}

// "ep-cool-name-123456.ap-southeast-1.aws.neon.tech", without user or password.
export function describeTarget(url) {
  return new URL(url).host;
}

// Stockroom Inventory has one database: every company's rows in shared
// tables under row-level security (NOTES.md says why there is no dedicated
// enterprise database). The list stays so the scripts keep one shape.
export const TENANT_DATABASES = [{ name: "shared", prefix: "" }];

// --db <name> picks one tenant database for a script; the default is shared.
export function selectedDatabase() {
  const i = process.argv.indexOf("--db");
  const name = i === -1 ? "shared" : process.argv[i + 1];
  const db = TENANT_DATABASES.find((d) => d.name === name);
  if (!db) {
    console.error(`Unknown --db ${name}. Known: ${TENANT_DATABASES.map((d) => d.name).join(", ")}`);
    process.exit(1);
  }
  return db;
}
