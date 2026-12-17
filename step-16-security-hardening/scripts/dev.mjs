// `npm run dev`: wrangler dev with the HYPERDRIVE binding pointed at your
// dev branch as the connector role. Locally there is no Hyperdrive service:
// wrangler connects straight to the connection string in this variable.
// Keeping it in .dev.vars (not wrangler.jsonc) keeps the password out of Git.

import { spawn } from "node:child_process";
import { databaseUrl } from "./db-env.mjs";

const env = {
  ...process.env,
  CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE: databaseUrl("APP_DATABASE_URL"),
  // The dedicated enterprise database (step 7), on its own dev branch.
  CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE: databaseUrl("ENTERPRISE_APP_DATABASE_URL"),
};
const child = spawn("npx", ["wrangler", "dev", ...process.argv.slice(2)], { stdio: "inherit", env });
child.on("exit", (code) => process.exit(code ?? 0));
