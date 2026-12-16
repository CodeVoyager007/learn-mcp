import { readFileSync } from "node:fs";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Runs the tests inside the real Workers runtime (workerd), using the same
// wrangler.jsonc as `wrangler dev` and `wrangler deploy`. The auth database
// starts empty, so test/setup.ts applies the same migrations as production.
const migrations = await readD1Migrations("./migrations");

// The sales tests run against a real Neon branch, your step-11-dev branches
// from .dev.vars, with BOTH roles, exactly as in production:
// - APP_DATABASE_URL (the stockroom_app connector) backs the HYPERDRIVE
//   binding, so every tool runs under row-level security.
// - OWNER_DATABASE_URL seeds and cleans up throwaway companies, as the seed
//   script does. The demo data is never touched.
// TEST_ variables override them. Never point these at the deployed step-11 database.
function devVar(name: string): string {
  const override = process.env[`TEST_${name}`];
  if (override) return override;
  try {
    for (const line of readFileSync(".dev.vars", "utf8").split(/\r?\n/)) {
      const [key, ...rest] = line.split("=");
      if (key.trim() === name) return rest.join("=").trim().replace(/^"|"$/g, "");
    }
  } catch {
    // no .dev.vars
  }
  throw new Error(`Tests need ${name} in .dev.vars for your step-11-dev branches (see .dev.vars.example).`);
}

// The local stand-in for Hyperdrive, the same variable `npm run dev` sets.
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = devVar("APP_DATABASE_URL");
// The dedicated enterprise database: the step-11-dev branch of the
// learn-mcp-enterprise project, also as its connector role.
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE = devVar("ENTERPRISE_APP_DATABASE_URL");

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      // Step 8: no remote connection for the AI binding. The tests embed with
      // the test embedder (EMBEDDER below), so they need no network or login.
      remoteBindings: false,
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: migrations,
          // Test-only values. The real secret is set with `wrangler secret put`.
          BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-real-0123456789",
          BETTER_AUTH_URL: "http://localhost",
          // Step 8: the deterministic test embedder, so tests need no network.
          EMBEDDER: "test",
          OWNER_DATABASE_URL: devVar("OWNER_DATABASE_URL"),
          ENTERPRISE_OWNER_DATABASE_URL: devVar("ENTERPRISE_OWNER_DATABASE_URL"),
        },
      },
    }),
  ],
  test: { setupFiles: ["./test/setup.ts"], testTimeout: 30_000, hookTimeout: 60_000 },
});
