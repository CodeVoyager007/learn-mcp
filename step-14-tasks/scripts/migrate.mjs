// Applies db/migrations/*.sql to Neon, once each and in order.
//
//   npm run db:migrate              apply what hasn't run yet
//   npm run db:migrate -- --status  list applied and pending, change nothing
//   npm run db:migrate -- --db enterprise   the dedicated enterprise database
//   npm run db:migrate:all          every tenant database, one after another
//
// public.schema_migrations records which files ran. Each file runs inside
// its own transaction together with its record, so a file that fails
// leaves nothing behind and can be fixed and run again. A file that already
// ran is never run again, so never edit one: add a new numbered file instead.
//
// It connects over a WebSocket (the driver's Client), because a migration file
// holds several statements, which Neon's one-query HTTP mode can't send.

import { readdirSync, readFileSync } from "node:fs";
import { Client } from "@neondatabase/serverless";
import { databaseUrl, describeTarget, selectedDatabase } from "./db-env.mjs";

const DIR = new URL("../db/migrations/", import.meta.url);
const statusOnly = process.argv.includes("--status");

const url = databaseUrl(`${selectedDatabase().prefix}OWNER_DATABASE_URL`);
const client = new Client(url);
await client.connect();
console.log(`Connected to ${describeTarget(url)}`);

try {
  // Two people (or two terminals) migrating at once would race. A session
  // advisory lock makes the second one wait.
  await client.query("SELECT pg_advisory_lock(hashtext('learn-mcp-migrations'))");
  await client.query(`CREATE TABLE IF NOT EXISTS public.schema_migrations (
    name       text PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
  )`);

  const { rows } = await client.query("SELECT name FROM public.schema_migrations");
  const applied = new Set(rows.map((r) => r.name));
  const files = readdirSync(DIR).filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort();
  const pending = files.filter((f) => !applied.has(f));

  for (const f of files) console.log(`${applied.has(f) ? "applied" : "pending"}  ${f}`);
  if (statusOnly || pending.length === 0) {
    console.log(pending.length === 0 ? "Nothing to apply." : `${pending.length} pending.`);
  } else {
    for (const file of pending) {
      const sql = readFileSync(new URL(file, DIR), "utf8");
      process.stdout.write(`applying ${file} ... `);
      try {
        await client.query("BEGIN");
        await client.query(sql);
        await client.query("INSERT INTO public.schema_migrations (name) VALUES ($1)", [file]);
        await client.query("COMMIT");
        console.log("done");
      } catch (error) {
        await client.query("ROLLBACK");
        console.log("FAILED");
        throw error;
      }
    }
  }
} finally {
  await client.end();
}
