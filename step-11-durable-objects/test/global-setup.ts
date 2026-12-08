// Runs once, in Node, before any test: rebuilds the TEST sales database from
// the migrations, so every run starts from the same known data.
//
// It needs a local Postgres with a database named stockroom_step11_test
// (createdb stockroom_step11_test). It never touches your dev or Neon databases: it
// refuses any database whose name doesn't end in _test.
import { readFileSync } from "node:fs";
import { userInfo } from "node:os";
import pg from "pg";
import { migrate, readMigrations } from "../db/migrate";

// A test database can be local (the default) or a Neon branch. The branch's
// addresses go in .dev.vars as TEST_OWNER_DATABASE_URL and TEST_APP_DATABASE_URL
// (plus the _INDUS pair); environment variables of the same name win.
function devVar(name: string): string | undefined {
  const fromEnv = process.env[name];
  if (fromEnv) return fromEnv;
  try {
    for (const line of readFileSync(".dev.vars", "utf8").split(/\r?\n/)) {
      const [key, ...rest] = line.split("=");
      if (key.trim() === name) return rest.join("=").trim().replace(/^"|"$/g, "");
    }
  } catch {
    // no .dev.vars, so use the local default
  }
  return undefined;
}

export const TEST_OWNER_URL =
  devVar("TEST_OWNER_DATABASE_URL") ?? `postgres://${userInfo().username}@localhost:5432/stockroom_step11_test`;
// The same database as the connector role. For local Postgres the password
// is a placeholder: the server trusts connections from this computer. A
// remote test database supplies its own address and password.
const asApp = (owner: string) => {
  const app = new URL(owner);
  app.username = "stockroom_app";
  app.password = "unused-local-trust";
  return app.toString();
};
export const TEST_APP_URL = devVar("TEST_APP_DATABASE_URL") ?? asApp(TEST_OWNER_URL);

// Step 07: Indus Retail's dedicated database, built from the SAME migrations.
export const TEST_OWNER_URL_INDUS =
  devVar("TEST_OWNER_DATABASE_URL_INDUS") ??
  `postgres://${userInfo().username}@localhost:5432/stockroom_step11_indus_test`;
export const TEST_APP_URL_INDUS = devVar("TEST_APP_DATABASE_URL_INDUS") ?? asApp(TEST_OWNER_URL_INDUS);

export default async function setup() {
  for (const owner of [TEST_OWNER_URL, TEST_OWNER_URL_INDUS]) await reset(owner);
}

async function reset(ownerUrl: string) {
  const url = new URL(ownerUrl);
  if (!url.pathname.endsWith("_test")) {
    throw new Error(`Refusing to reset ${url.pathname.slice(1)}: the test database's name must end in _test.`);
  }
  const client = new pg.Client({ connectionString: ownerUrl });
  try {
    await client.connect();
  } catch (error) {
    throw new Error(
      `Can't reach the test database at ${url.host}${url.pathname}. Start Postgres and run: createdb ${url.pathname.slice(1)} (${(error as Error).message})`,
    );
  }
  try {
    await client.query("DROP SCHEMA IF EXISTS staging CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, await readMigrations(), () => {});
    // 0005 makes the connector role NOLOGIN; let it log in here.
    await client.query("ALTER ROLE stockroom_app LOGIN");
  } finally {
    await client.end();
  }
}
