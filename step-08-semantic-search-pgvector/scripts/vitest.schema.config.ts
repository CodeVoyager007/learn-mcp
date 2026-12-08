import { defineConfig } from "vitest/config";

// A separate Vitest config that runs in plain Node (not workerd), used only
// by `npm run auth:schema` to write the D1 migration for Better Auth.
export default defineConfig({
  test: { include: ["scripts/generate-auth-schema.ts"], environment: "node" },
});
