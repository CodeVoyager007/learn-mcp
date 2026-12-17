// Empties ONE tenant database so the migrations can rebuild it from scratch.
// It drops the public and staging schemas (every table, function and the
// vector extension in them) and creates an empty public schema. Roles are
// left alone, so the stockroom_app connector keeps its password and the
// Hyperdrive config that uses it keeps working.
//
//   npm run db:wipe -- --yes                     the shared database (OWNER_DATABASE_URL)
//   npm run db:wipe -- --db enterprise --yes     the dedicated one (ENTERPRISE_OWNER_DATABASE_URL)
//
// There is no undo. Without --yes it only prints which database it would
// wipe. Run `npm run db:migrate:all` straight after.

import { Client } from "@neondatabase/serverless";
import { databaseUrl, describeTarget, selectedDatabase } from "./db-env.mjs";

const { name, prefix } = selectedDatabase();
const url = databaseUrl(`${prefix}OWNER_DATABASE_URL`);
const database = new URL(url).pathname.slice(1);
const target = `${name} database "${database}" on ${describeTarget(url)}`;

if (!process.argv.includes("--yes")) {
  console.log(`Would wipe the ${target}. Run again with --yes to do it.`);
  process.exit(0);
}

const client = new Client(url);
await client.connect();
try {
  await client.query("BEGIN");
  await client.query("DROP SCHEMA IF EXISTS staging CASCADE");
  await client.query("DROP SCHEMA IF EXISTS public CASCADE");
  await client.query("CREATE SCHEMA public");
  await client.query("COMMIT");
  console.log(`Wiped the ${target}. Next: npm run db:migrate:all`);
} catch (error) {
  await client.query("ROLLBACK").catch(() => {});
  throw error;
} finally {
  await client.end();
}
