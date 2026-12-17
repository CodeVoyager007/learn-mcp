import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "agents/mcp/server";
import { getAuth } from "./auth";
import { AUTH_BASE_PATH, OAUTH_SCOPES } from "./auth-config";
import { handleFont } from "./fonts";
import { handleImportQueue } from "./import-consumer";
import { handleEventsQueue } from "./event-publisher";
import { handlePage } from "./pages";
import { createServer } from "./server";
import { resolveTenant, TenantError, tenantAuthInfo, tenantFromAuthInfo } from "./tenant";
import { readTenantRecord } from "./tenant-registry";
import { connectionStringFor, routeTenant, TenantRoutingError } from "./tenant-router";
import { maybeStartReportTask } from "./report-tasks";
import { userStateFor } from "./user-state";
import { RELEASE } from "./release";
import { handleStripeWebhook } from "./stripe-webhook";
import { handleBillingPage } from "./billing-pages";
import { usageDepsFor } from "./billing-tools";

// Step 11: the Durable Object class must be exported from the Worker's main
// module so the USER_STATE binding can find it.
export { UserState } from "./user-state";
// Step 13: the Workflow class, for the SALES_REPORT binding.
export { SalesReportWorkflow } from "./sales-report-workflow";
// Step 15: one object per company for webhook subscriptions.
export { CompanyEvents } from "./company-events";
// Step 20: one object per company that counts its monthly usage.
export { CompanyUsage } from "./company-usage";

// Created once, when the Worker starts. The handler holds no request data:
// it calls the factory for every request with that request's verified
// tenant, so each request gets its own McpServer scoped to one user.
const handler = createMcpHandler((ctx) => createServer(tenantFromAuthInfo(ctx.authInfo)), {
  route: "/mcp",
  // Clients on pre-2026-07-28 protocol versions get a fresh server per POST
  // and no session, so older Claude or ChatGPT builds can still connect.
  legacy: "stateless",
});

// Wraps /mcp: no valid token, no MCP. requireMcpAuth checks the token's
// signature against our own JWKS, its issuer, its audience (this /mcp URL)
// and expiry. A missing or bad token gets a 401 whose WWW-Authenticate
// header points to our protected-resource metadata, which is how Claude and
// ChatGPT discover where to sign the user in.
let protectedMcp: ((request: Request) => Promise<Response>) | null = null;

function getProtectedMcp(env: Env): (request: Request) => Promise<Response> {
  protectedMcp ??= requireMcpAuth(
    getAuth(),
    async (request, claims) => {
      let tenant;
      try {
        tenant = await resolveTenant(env.AUTH_DB, claims, (orgId) => readTenantRecord(env.HYPERDRIVE.connectionString, orgId));
      } catch (error) {
        if (error instanceof TenantError) return jsonRpcError(error.status, error.message);
        throw error;
      }
      // Check the route before any tool runs, so a company whose database
      // binding is missing gets one clear error instead of a failure per tool.
      try {
        connectionStringFor(env, tenant);
      } catch (error) {
        if (!(error instanceof TenantRoutingError)) throw error;
        console.error("tenant routing failed", { orgId: tenant.orgId, requestId: tenant.requestId, message: error.message });
        return jsonRpcError(503, "This company's database isn't reachable right now. Contact Stockroom support.");
      }
      // Step 14: a Tasks-aware client calling generate_sales_report gets a
      // task handle from here (see src/report-tasks.ts for why).
      const task = await maybeStartReportTask(request, tenant, {
        sales: routeTenant(env, tenant),
        workflow: env.SALES_REPORT,
        checkWrite: () => userStateFor(env.USER_STATE, tenant).checkWrite(),
        // Step 20: the task path charges the company's units too.
        billing: usageDepsFor(env, tenant),
      });
      if (task) return task;
      // Step 16: a cap on all calls per user, reads included. The key is the
      // verified company and user, never anything the client sends.
      const limit = await env.MCP_RATE_LIMIT.limit({ key: `${tenant.orgId}:${tenant.userId}` });
      if (!limit.success) {
        return Response.json(
          { jsonrpc: "2.0", id: null, error: { code: -32001, message: "Too many requests from this user. Wait a minute and try again." } },
          { status: 429, headers: { "Retry-After": "60" } },
        );
      }
      const token = request.headers.get("Authorization")?.replace(/^Bearer\s+/i, "") ?? "";
      return handler.fetch(request, { authInfo: tenantAuthInfo(token, claims, tenant) });
    },
    {
      resource: `${env.BETTER_AUTH_URL}/mcp`,
      issuer: `${env.BETTER_AUTH_URL}${AUTH_BASE_PATH}`,
      // Step 16: tells a client which scopes to ask for when it signs in.
      challengeScopes: OAUTH_SCOPES,
    },
  );
  return protectedMcp;
}

export function refuseOrigin(request: Request, env: Env): Response | null {
  const origin = request.headers.get("Origin");
  if (!origin) return null;
  const allowed = new Set([new URL(env.BETTER_AUTH_URL).origin, ...(env.ALLOWED_ORIGINS ?? "").split(",").map((o) => o.trim()).filter(Boolean)]);
  if (allowed.has(origin)) return null;
  return jsonRpcError(403, "This origin may not call the MCP endpoint.");
}

function jsonRpcError(status: 401 | 403 | 503, message: string): Response {
  return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message } }, { status });
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);

    // Step 18: a cheap, public health check for deploy scripts and uptime
    // monitors. It names the Worker, the environment and the release, and
    // touches no database, token or secret.
    if (pathname === "/healthz" && request.method === "GET") {
      return Response.json({ ok: true, server: "stockroom", environment: env.ENVIRONMENT ?? "dev", version: RELEASE }, { headers: { "Cache-Control": "no-store" } });
    }

    if (pathname === "/mcp") {
      // Step 16: a browser page on another site must not drive this server
      // with the visitor's cookies or through DNS rebinding. Server-to-server
      // clients send no Origin header and are not affected.
      const refused = refuseOrigin(request, env);
      if (refused) return refused;
      return getProtectedMcp(env)(request);
    }

    // Step 20: Stripe's webhook (signed; see src/stripe-webhook.ts) and the
    // public plans pages.
    if (pathname === "/stripe/webhook") return handleStripeWebhook(request, env);
    const billingPage = handleBillingPage(request, env);
    if (billingPage) return billingPage;

    // Better Auth serves its API under /api/auth, plus the discovery
    // documents clients fetch from the root (/.well-known/...).
    if (pathname.startsWith(`${AUTH_BASE_PATH}/`) || pathname.startsWith("/.well-known/")) {
      return getAuth().handler(request);
    }

    const font = handleFont(request);
    if (font) return font;

    const page = await handlePage(request, env);
    if (page) return page;

    return new Response("Not found", { status: 404 });
  },

  // Step 12: the consumer for the order-imports queue and its dead-letter
  // queue. Both are bound to this same Worker in wrangler.jsonc.
  // Step 15 adds the events queue and its dead-letter queue.
  async queue(batch, env) {
    if (batch.queue.includes("-events")) await handleEventsQueue(batch, env);
    else await handleImportQueue(batch, env);
  },
} satisfies ExportedHandler<Env>;
