// Runs the same numbered migrations on EVERY tenant database: the shared one
// and each dedicated one in TENANT_DATABASES (scripts/db-env.mjs).
//
//   npm run db:migrate:all               apply what is pending everywhere
//   npm run db:migrate:all -- --status   list each database's state, change nothing
//
// One database at a time, stopping at the first failure, so you always know
// which databases are on which migration. Each database records its own
// progress in its schema_migrations table, so running it again carries on
// where it stopped.

import { spawnSync } from "node:child_process";
import { devVar, TENANT_DATABASES } from "./db-env.mjs";

const extra = process.argv.slice(2);
for (const db of TENANT_DATABASES) {
  if (!devVar(`${db.prefix}OWNER_DATABASE_URL`)) {
    console.error(`No ${db.prefix}OWNER_DATABASE_URL for the ${db.name} database. Set it in .dev.vars or the environment.`);
    process.exit(1);
  }
  console.log(`\n== ${db.name} ==`);
  const run = spawnSync(process.execPath, [new URL("./migrate.mjs", import.meta.url).pathname, "--db", db.name, ...extra], { stdio: "inherit" });
  if (run.status !== 0) {
    console.error(`Stopped: migrations failed on the ${db.name} database. The databases after it were not touched.`);
    process.exit(run.status ?? 1);
  }
}
