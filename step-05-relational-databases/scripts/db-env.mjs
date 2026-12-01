// Finds the Neon connection string for the db: scripts.
// DATABASE_URL in the environment wins (use it to target another branch);
// otherwise it is read from .dev.vars, the same file `wrangler dev` uses.
// The value is never printed: only the host, so you can see which branch.

import { existsSync, readFileSync } from "node:fs";

export function databaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const file = new URL("../.dev.vars", import.meta.url);
  if (existsSync(file)) {
    for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
      const match = line.match(/^\s*DATABASE_URL\s*=\s*"?([^"]+)"?\s*$/);
      if (match) return match[1];
    }
  }
  console.error("No DATABASE_URL: set it in .dev.vars (see .dev.vars.example) or in the environment.");
  process.exit(1);
}

// "ep-cool-name-123456.ap-southeast-1.aws.neon.tech", without user or password.
export function describeTarget(url) {
  return new URL(url).host;
}
