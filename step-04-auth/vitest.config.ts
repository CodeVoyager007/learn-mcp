import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Runs the tests inside the real Workers runtime (workerd), using the same
// wrangler.jsonc as `wrangler dev` and `wrangler deploy`. The auth database
// starts empty, so test/setup.ts applies the same migrations as production.
const migrations = await readD1Migrations("./migrations");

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
        },
      },
    }),
  ],
  test: { setupFiles: ["./test/setup.ts"] },
});
