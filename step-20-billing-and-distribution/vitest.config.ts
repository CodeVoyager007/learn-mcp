import { readFileSync } from "node:fs";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Runs the tests inside the real Workers runtime (workerd), using the same
// wrangler.jsonc as `wrangler dev` and `wrangler deploy`. The auth database
// starts empty, so test/setup.ts applies the same migrations as production.
const migrations = await readD1Migrations("./migrations");

// The sales tests run against a real Neon branch, your step-20-dev branches
// from .dev.vars, with BOTH roles, exactly as in production:
// - APP_DATABASE_URL (the stockroom_app connector) backs the HYPERDRIVE
//   binding, so every tool runs under row-level security.
// - OWNER_DATABASE_URL seeds and cleans up throwaway companies, as the seed
//   script does. The demo data is never touched.
// TEST_ variables override them. Never point these at the deployed step-20 database.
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
  throw new Error(`Tests need ${name} in .dev.vars for your step-20-dev branches (see .dev.vars.example).`);
}

// The local stand-in for Hyperdrive, the same variable `npm run dev` sets.
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = devVar("APP_DATABASE_URL");
// The dedicated enterprise database: the step-20-dev branch of the
// learn-mcp-enterprise project, also as its connector role.
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE = devVar("ENTERPRISE_APP_DATABASE_URL");

// Step 15: a stand-in webhook receiver for the event tests. Requests to
// https://hooks.test/<inbox> are answered here and never leave the machine:
// POST stores a delivery (or answers a verification challenge, unless the
// path contains "refuse"), GET lists what an inbox received. Every other
// request goes out as normal (for example the owner role's calls to Neon).
const inboxes = new Map<string, unknown[]>();

// Step 20: a stand-in for Stripe's API, so the billing tests need no Stripe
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
  if (url.hostname !== "hooks.test") {
    // Rebuilt as a plain request, because the runtime's Request object
    // isn't the one Node's fetch expects.
    const body = request.method === "GET" || request.method === "HEAD" ? undefined : await request.arrayBuffer();
    return fetch(request.url, { method: request.method, headers: Object.fromEntries(request.headers), body });
  }
  if (request.method === "GET") return Response.json(inboxes.get(url.pathname) ?? []);
  const text = await request.text();
  const body = JSON.parse(text) as { type?: string; challenge?: string };
  if (body.type === "verification") {
    return url.pathname.includes("refuse") ? new Response("no", { status: 403 }) : Response.json({ challenge: body.challenge });
  }
  const received = {
    id: request.headers.get("webhook-id"),
    timestamp: request.headers.get("webhook-timestamp"),
    signature: request.headers.get("webhook-signature"),
    subscription: request.headers.get("X-MCP-Subscription-Id"),
    text,
  };
  inboxes.set(url.pathname, [...(inboxes.get(url.pathname) ?? []), received]);
  return new Response("ok");
}

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      // Step 8: no remote connection for the AI binding. The tests embed with
      // the test embedder (EMBEDDER below), so they need no network or login.
      remoteBindings: false,
      miniflare: {
        outboundService,
        bindings: {
          TEST_MIGRATIONS: migrations,
          // Test-only values. The real secret is set with `wrangler secret put`.
          BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-real-0123456789",
          BETTER_AUTH_URL: "http://localhost",
          // Step 16: test-only approval sealing key (real one: wrangler secret put).
          REQUEST_STATE_KEY: "test-only-approval-key-0123456789abcdefghij",
          // Step 20: test-only Stripe values. The key goes to the stand-in
          // above, never to Stripe.
          STRIPE_SECRET_KEY: "sk_test_standin",
          STRIPE_WEBHOOK_SECRET: "whsec_test_only_signing_secret",
          STRIPE_PRICE_PRO: "price_testpro",
          STRIPE_PRICE_TEAM: "price_testteam",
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
