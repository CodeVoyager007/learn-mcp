// Step 17: the same tests as vitest.config.ts, against a local Postgres in CI
// (see test/ci/). Run with `npm run test:ci` after test/ci/prepare-db.sh.
import base from "./vitest.config";

const config = base as { test: { setupFiles: string[] } };
config.test.setupFiles = ["./test/ci/use-standin.ts", ...config.test.setupFiles];

export default config;
