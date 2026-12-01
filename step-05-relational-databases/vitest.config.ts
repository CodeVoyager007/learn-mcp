import { readFileSync } from "node:fs";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Runs the tests inside the real Workers runtime (workerd), using the same
// wrangler.jsonc as `wrangler dev` and `wrangler deploy`. The auth database
// starts empty, so test/setup.ts applies the same migrations as production.
const migrations = await readD1Migrations("./migrations");

// The sales tests run against a real Neon branch: your step-05-dev branch
// from .dev.vars, or TEST_DATABASE_URL if set. Each test file seeds its own
// throwaway companies and deletes them afterwards, so the demo data is
// never touched. Never point this at the step-05 branch that is deployed.
function testDatabaseUrl(): string {
  if (process.env.TEST_DATABASE_URL) return process.env.TEST_DATABASE_URL;
  try {
    const match = readFileSync(".dev.vars", "utf8").match(/^\s*DATABASE_URL\s*=\s*"?([^"\r\n]+)"?\s*$/m);
    if (match) return match[1];
  } catch {
    // no .dev.vars
  }
  throw new Error("Tests need a Neon branch: set DATABASE_URL in .dev.vars (your step-05-dev branch) or TEST_DATABASE_URL.");
}

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: migrations,
          // Test-only values. The real secret is set with `wrangler secret put`.
          BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-real-0123456789",
          BETTER_AUTH_URL: "http://localhost",
          DATABASE_URL: testDatabaseUrl(),
        },
      },
    }),
  ],
  test: { setupFiles: ["./test/setup.ts"], testTimeout: 30_000, hookTimeout: 60_000 },
});
