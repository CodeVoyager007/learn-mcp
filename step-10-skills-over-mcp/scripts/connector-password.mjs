// Gives the stockroom_app connector role (created by migration 0006) LOGIN
// and a new random password on one Neon branch, and writes its connection
// string to a file. The password is never printed.
//
//   npm run db:connector                      branch in OWNER_DATABASE_URL, writes APP_DATABASE_URL into .dev.vars
//   npm run db:connector -- --out <file>      writes the connection string alone to <file> (for Hyperdrive)
//   npm run db:connector -- --db enterprise   the dedicated database: ENTERPRISE_OWNER_DATABASE_URL in, ENTERPRISE_APP_DATABASE_URL out
//
// Run it again to rotate the password; then update .dev.vars or Hyperdrive.
// Hyperdrive should get the direct (non-pooled) host: it pools for you.

import { readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { neon } from "@neondatabase/serverless";
import { DEV_VARS, databaseUrl, describeTarget, selectedDatabase } from "./db-env.mjs";

const ROLE = "stockroom_app";
const { prefix } = selectedDatabase();
const APP_VAR = `${prefix}APP_DATABASE_URL`;
const owner = databaseUrl(`${prefix}OWNER_DATABASE_URL`);
const sql = neon(owner);

// 32 hex characters: 128 random bits, and nothing that needs quoting, so it
// can sit in the ALTER ROLE statement (which can't take a bind parameter).
const password = randomBytes(16).toString("hex");
await sql.query(`ALTER ROLE ${ROLE} LOGIN PASSWORD '${password}'`);

const url = new URL(owner);
url.username = ROLE;
url.password = password;
url.hostname = url.hostname.replace("-pooler.", ".");
const connection = url.toString();

const i = process.argv.indexOf("--out");
if (i !== -1) {
  writeFileSync(process.argv[i + 1], connection, { mode: 0o600 });
  console.log(`Set ${ROLE}'s password on ${describeTarget(owner)}; connection string written to ${process.argv[i + 1]}.`);
} else {
  const lines = readFileSync(DEV_VARS, "utf8").split(/\r?\n/).filter((l) => !l.trimStart().startsWith(`${APP_VAR}=`));
  while (lines.length && lines[lines.length - 1] === "") lines.pop();
  writeFileSync(DEV_VARS, `${lines.join("\n")}\n${APP_VAR}=${connection}\n`);
  console.log(`Set ${ROLE}'s password on ${describeTarget(owner)}; ${APP_VAR} written to .dev.vars.`);
}
