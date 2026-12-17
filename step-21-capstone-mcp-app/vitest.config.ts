import { readFileSync } from "node:fs";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Runs the tests inside the real Workers runtime (workerd), using the same
// wrangler.jsonc as `wrangler dev` and `wrangler deploy`. The auth database
// starts empty, so test/setup.ts applies the same migrations as production.
const migrations = await readD1Migrations("./migrations");

// The inventory tests run against a real Postgres (your step-21 dev
// database on Neon, from .dev.vars) with BOTH roles, exactly as in production:
// - APP_DATABASE_URL (the stockroom_app connector) backs the HYPERDRIVE
//   binding, so every tool runs under row-level security.
// - OWNER_DATABASE_URL seeds and clears throwaway companies through the
//   demo functions, as the seed script does.
// TEST_ variables override them. Never point these at the production database.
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
  throw new Error(`Tests need ${name} in .dev.vars for your step-21 dev database (see .dev.vars.example).`);
}

// The local stand-in for Hyperdrive, the same variable `npm run dev` sets.
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = devVar("APP_DATABASE_URL");

// A stand-in for Stripe's API, so the billing tests need no Stripe
// account and no network. POST /v1/checkout/sessions answers like Stripe
// does in test mode (a cs_test_ id and a checkout.stripe.com URL) and keeps
// the form the Worker sent; GET https://stripe.test/requests lists them.
const stripeRequests: Array<{ authorization: string | null; form: Record<string, string> }> = [];
async function stripeStandIn(request: Request, url: URL): Promise<Response> {
  if (url.hostname === "stripe.test") return Response.json(stripeRequests);
  if (request.method === "POST" && url.pathname === "/v1/checkout/sessions") {
    const form = Object.fromEntries(new URLSearchParams(await request.text()));
    stripeRequests.push({ authorization: request.headers.get("Authorization"), form });
    const id = `cs_test_${crypto.randomUUID().replace(/-/g, "")}`;
    return Response.json({ id, object: "checkout.session", url: `https://checkout.stripe.com/c/pay/${id}` });
  }
  return Response.json({ error: { message: "not in the stand-in" } }, { status: 404 });
}

async function outboundService(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.hostname === "api.stripe.com" || url.hostname === "stripe.test") return stripeStandIn(request, url);
  // Everything else goes out as normal (for example the owner role's calls
  // to Postgres), rebuilt as a plain request, because the runtime's Request
  // object isn't the one Node's fetch expects.
  const body = request.method === "GET" || request.method === "HEAD" ? undefined : await request.arrayBuffer();
  return fetch(request.url, { method: request.method, headers: Object.fromEntries(request.headers), body });
}

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      // No remote bindings: the tests need no Cloudflare login or network
      // beyond the test database.
      remoteBindings: false,
      miniflare: {
        outboundService,
        bindings: {
          TEST_MIGRATIONS: migrations,
          // Test-only values. The real secret is set with `wrangler secret put`.
          BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-real-0123456789",
          BETTER_AUTH_URL: "http://localhost",
          // Test-only approval sealing key (real one: wrangler secret put).
          REQUEST_STATE_KEY: "test-only-approval-key-0123456789abcdefghij",
          // Test-only Stripe values. The key goes to the stand-in
          // above, never to Stripe.
          STRIPE_SECRET_KEY: "sk_test_standin",
          STRIPE_WEBHOOK_SECRET: "whsec_test_only_signing_secret",
          STRIPE_PRICE_PRO: "price_testpro",
          STRIPE_PRICE_TEAM: "price_testteam",
          OWNER_DATABASE_URL: devVar("OWNER_DATABASE_URL"),
        },
      },
    }),
  ],
  test: { setupFiles: ["./test/setup.ts"], testTimeout: 30_000, hookTimeout: 60_000 },
});
