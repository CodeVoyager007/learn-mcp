// Node-side helpers for `npm run embed` and `npm run eval:retrieval`, which
// run in plain Node (scripts/vitest.node.config.ts), not in the Worker.
//
// They reach Workers AI through its REST API with the token of your
// `wrangler login`, fetched at run time with `wrangler auth token` and kept
// in memory only: never printed, never written to a file. Set
// CLOUDFLARE_API_TOKEN instead to use an API token (Workers AI Read).
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { checkVectors, EMBEDDING_MODEL, type Embedder } from "../src/embeddings";

export function devVar(name: string): string | undefined {
  if (process.env[name]) return process.env[name];
  if (!existsSync(".dev.vars")) return undefined;
  for (const line of readFileSync(".dev.vars", "utf8").split(/\r?\n/)) {
    const [key, ...rest] = line.split("=");
    if (key.trim() === name) return rest.join("=").trim().replace(/^"|"$/g, "");
  }
  return undefined;
}

export function requireVar(name: string): string {
  const value = devVar(name);
  if (!value) throw new Error(`Set ${name} in .dev.vars or the environment (see .dev.vars.example).`);
  return value;
}

// Every tenant database, as in scripts/db-env.mjs.
export const TENANT_DATABASES = [
  { name: "shared", prefix: "" },
  { name: "enterprise", prefix: "ENTERPRISE_" },
] as const;

// Only the host, so you can see which branch, never the credentials.
export function host(url: string): string {
  return new URL(url).host;
}

function cloudflareToken(): string {
  if (process.env.CLOUDFLARE_API_TOKEN) return process.env.CLOUDFLARE_API_TOKEN;
  const out = execFileSync("npx", ["wrangler", "auth", "token"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const token = out.trim().split(/\r?\n/).pop()?.trim();
  if (!token || /\s/.test(token)) throw new Error("No wrangler login. Run `npx wrangler login` first.");
  return token;
}

export function restEmbedder(): Embedder {
  const account = requireVar("CF_ACCOUNT_ID");
  const token = cloudflareToken();
  return {
    model: EMBEDDING_MODEL,
    async embed(texts) {
      const out: number[][] = [];
      for (let i = 0; i < texts.length; i += 100) {
        const batch = texts.slice(i, i + 100);
        const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${EMBEDDING_MODEL}`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ text: batch }),
        });
        const body = (await response.json()) as { success?: boolean; result?: { data?: unknown } };
        if (!response.ok || !body.success) throw new Error(`Workers AI returned ${response.status}`);
        out.push(...checkVectors(body.result?.data, batch.length));
      }
      return out;
    },
  };
}
