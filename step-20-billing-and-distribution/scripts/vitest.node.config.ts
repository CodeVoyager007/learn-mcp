import { defineConfig } from "vitest/config";

// Runs the step 8 data scripts in plain Node (not workerd), the same way
// `npm run auth:schema` does: `npm run embed`, `npm run eval:retrieval` and
// the CI question set `npm run eval:retrieval:ci`. Each npm script names
// its one file, so only that file runs.
export default defineConfig({
  test: {
    include: ["scripts/embed.ts", "evals/*.ts"],
    environment: "node",
    testTimeout: 600_000,
  },
});
