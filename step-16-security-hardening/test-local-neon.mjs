// Runs one Vitest file against the Neon test databases, so Windows shells
// don't have to build the URLs. Usage: node test-local-neon.mjs [test/file.test.ts]
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const env = Object.fromEntries(
  readFileSync(".env", "utf8")
    .split("\n")
    .filter((line) => line.includes("=") && !line.trim().startsWith("#"))
    .map((line) => [line.slice(0, line.indexOf("=")).trim(), line.slice(line.indexOf("=") + 1).trim().replace(/^"|"$/g, "")]),
);

const testUrl = (base, database) => {
  const url = new URL(base);
  url.pathname = `/${database}`;
  url.searchParams.set("sslmode", "verify-full");
  return url.toString();
};

const shared = testUrl(env.OWNER_DATABASE_URL, "stockroom_step16_test");
const indus = testUrl(env.OWNER_DATABASE_URL_INDUS, "stockroom_step16_indus_test");
const files = process.argv.slice(2);

const run = spawnSync(
  "npx",
  ["vitest", "run", ...(files.length ? files : ["test/injection.test.ts"]), "--testTimeout=120000", "--hookTimeout=120000"],
  {
    stdio: "inherit",
    shell: process.platform === "win32",
    env: { ...process.env, TEST_OWNER_URL: shared, TEST_APP_URL: shared, TEST_OWNER_URL_INDUS: indus, TEST_APP_URL_INDUS: indus },
  },
);
process.exit(run.status ?? 1);
