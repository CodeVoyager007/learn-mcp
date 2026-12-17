// Better Auth configuration: the OAuth server that Claude and ChatGPT sign
// users in to. This file has no Cloudflare imports, so the schema script in
// scripts/ can build the same config in Node to generate the D1 migration.
import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";
import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { findMembership, listMemberships } from "./memberships";

// Where the sign-in pages live. The OAuth provider redirects the browser to
// these during the connect flow (see src/pages/).
export const PAGES = {
  signIn: "/sign-in",
  consent: "/consent",
  selectCompany: "/select-company",
} as const;

export const AUTH_BASE_PATH = "/api/auth";

// Step 16: what a connection may do. stock:read for every tool, stock:write
// as well for tools that change data. A client that asks only for
// stock:read gets a read-only connection. The role inside the company
// (admin or member) is a separate check, made from D1 on every request.
export const SCOPES = { read: "stock:read", write: "stock:write" } as const;
export const OAUTH_SCOPES = ["openid", "profile", "email", "offline_access", SCOPES.read, SCOPES.write];

export interface AuthConfigInput {
  // The Better Auth database. On Workers this is the AUTH_DB D1 binding;
  // the schema script passes an in-memory node:sqlite database instead.
  // Typed loosely because Better Auth accepts several database shapes.
  database: D1Database | object;
  // Signs session cookies and encrypts the JWT private key. Never in code.
  secret: string;
  // The public origin of this Worker, e.g. https://learn-mcp-step-20.<you>.workers.dev
  baseURL: string;
  // The fetch used to read Client ID Metadata Documents (see cimd-fetch.ts).
  fetchClientMetadata: ClientMetadataResourceFetch;
  // Raw D1 access for membership lookups inside hooks. Null in the schema script.
  db: D1Database | null;
  // Registers a new company in the tenants registry, on the shared tier.
  // Null in the schema script. If it fails, the company has no tenants row
  // and /mcp refuses it (fail closed) until it is set up.
  provisionTenant: ((orgId: string) => Promise<void>) | null;
}

export function buildAuth(input: AuthConfigInput) {
  const resource = `${input.baseURL}/mcp`;

  // The user-create hook needs the finished auth instance, which only exists
  // after betterAuth() returns. It calls through this function, filled in
  // just below, and only ever runs during a request, long after setup.
  let createPersonalCompany: (user: { id: string; name: string; email: string }) => Promise<void> = async () => {
    throw new Error("Auth is not ready yet");
  };

  const auth = betterAuth({
    // `database` is typed as D1Database | object; Better Auth detects D1 by
    // its prepare/batch/exec methods. `any` because Better Auth's union type
    // does not include a plain `object`.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    database: input.database as any,
    secret: input.secret,
    baseURL: input.baseURL,
    basePath: AUTH_BASE_PATH,
    // Only our own pages may post to the auth API with cookies.
    trustedOrigins: [input.baseURL],
    // The OAuth token endpoint lives at /oauth2/token. The jwt plugin's own
    // /token endpoint would hand out JWTs to any signed-in browser session,
    // so it is switched off (Better Auth's MCP docs require this).
    disabledPaths: ["/token"],
    emailAndPassword: {
      enabled: true,
      // No email service in this step, so there is no verification email.
      // NOTES.md explains what that means for invitations.
      requireEmailVerification: false,
      minPasswordLength: 10,
    },
    // Counts sign-in attempts in D1, not in Worker memory, because each
    // request may land on a different copy of the Worker.
    rateLimit: { enabled: true, storage: "database" },
    // Cloudflare puts the real client address in cf-connecting-ip, so rate
    // limits count per visitor rather than one shared bucket.
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },
    databaseHooks: {
      user: {
        create: {
          // Every user belongs to a company from the moment they exist, so a
          // first sign-in creates a personal company with them as admin.
          after: async (user) => {
            await createPersonalCompany(user);
          },
        },
      },
    },
    plugins: [
      organization({
        // Roles in this step: admin and member. The creator of a company is
        // its admin (Better Auth's default would be "owner").
        creatorRole: "admin",
        // Users don't create extra companies from the API; they get one
        // personal company and can be invited into others.
        allowUserToCreateOrganization: false,
      }),
      // Signs access tokens as JWTs, published at /api/auth/jwks, so /mcp can
      // check them without a database read.
      jwt({ disableSettingJwtHeader: true }),
      mcp({
        // The token audience. A token minted for any other server is refused.
        resource,
        // Step 16: the scopes a client may ask for. A client that asks for
        // none gets all of them (the provider's default), so existing
        // connectors keep working.
        scopes: OAUTH_SCOPES,
        loginPage: PAGES.signIn,
        consentPage: PAGES.consent,
        // Dynamic Client Registration: the deprecated fallback the 2026-07-28
        // spec still allows for clients that don't send a CIMD URL.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        // After sign-in and before consent, ask which company to connect
        // when the user belongs to more than one.
        postLogin: {
          page: PAGES.selectCompany,
          shouldRedirect: async ({ user, session, isContinuation }) => {
            if (!input.db) return false;
            const memberships = await listMemberships(input.db, user.id);
            if (memberships.length <= 1) return false;
            // A first pass always shows the picker, so a company left active
            // from an earlier visit is never chosen silently.
            if (!isContinuation) return true;
            // The client sends the continuation, so it proves nothing on its
            // own: check the chosen company is really one of theirs.
            const active = activeOrganizationId(session);
            return !(active && memberships.some((m) => m.organizationId === active));
          },
          // The chosen company is stored with the consent, the authorization
          // code and the refresh token as their reference id. Throwing here
          // stops the flow rather than issuing a token with no company.
          consentReferenceId: async ({ user, session }) => {
            if (!input.db) throw new Error("No database for membership lookup");
            const memberships = await listMemberships(input.db, user.id);
            const active = activeOrganizationId(session);
            if (active && memberships.some((m) => m.organizationId === active)) return active;
            // Only one company: that is the user's choice by definition.
            if (memberships.length === 1) return memberships[0].organizationId;
            throw new Error("No company selected for this connection");
          },
        },
        // Puts the chosen company into the access token as `org_id`. It comes
        // from the reference id above, never from anything the client sends.
        customAccessTokenClaims: async ({ user, referenceId }) => {
          if (!referenceId || !user || !input.db) return {};
          // Re-check at issue time too (this also runs on refresh), so a user
          // removed from a company can't refresh their way back in.
          const membership = await findMembership(input.db, user.id, referenceId);
          if (!membership) throw new Error("User is no longer a member of this company");
          return { org_id: referenceId };
        },
      }),
      // Client ID Metadata Documents: the 2026-07-28 spec's preferred way for
      // a client to identify itself (its client_id is a URL to its metadata).
      cimd({
        fetchClientMetadataResource: input.fetchClientMetadata,
        metadataProfile: "mcp-2026-07-28",
      }),
    ],
  });

  createPersonalCompany = async (user) => {
    const org = await auth.api.createOrganization({
      // No headers: a server-side "system" call, allowed even though users
      // may not create companies themselves (allowUserToCreateOrganization).
      body: {
        name: `${user.name || user.email}'s company`,
        slug: `personal-${user.id.toLowerCase()}`,
        userId: user.id,
      },
    });
    if (org && input.provisionTenant) {
      try {
        await input.provisionTenant(org.id);
      } catch (error) {
        // Sign-up still succeeds; the company just can't use /mcp yet.
        const e = error as { code?: string; message?: string };
        console.error("tenant provisioning failed", { orgId: org.id, code: e?.code, message: e?.message });
      }
    }
  };

  return auth;
}

export type Auth = ReturnType<typeof buildAuth>;

// Better Auth adds activeOrganizationId to the session through the
// organization plugin; the hook context types it as unknown.
function activeOrganizationId(session: Record<string, unknown>): string | null {
  const value = session.activeOrganizationId;
  return typeof value === "string" && value.length > 0 ? value : null;
}
