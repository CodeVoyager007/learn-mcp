import type { AuthInfo } from "@modelcontextprotocol/server";
import { findMembership } from "./memberships";
import type { NoteStore } from "./notes";

// Who is calling, resolved once per /mcp request and handed to every tool,
// resource and prompt. Nothing here ever comes from tool input.
export interface TenantContext {
  userId: string; // the token's subject
  orgId: string; // the company chosen at connect, from the token's org_id claim
  role: Role; // looked up in D1 on this request, never cached from the token
}

export type Role = "admin" | "member";

export class TenantError extends Error {
  constructor(
    readonly status: 401 | 403,
    message: string,
  ) {
    super(message);
  }
}

// Turns verified token claims into a tenant context. The token proves who
// the user is and which company they connected; the database decides whether
// they still belong there and with what role. So removing or demoting someone
// takes effect on their next call, without waiting for the token to expire.
export async function resolveTenant(db: D1Database, claims: Record<string, unknown>): Promise<TenantContext> {
  const userId = claims.sub;
  const orgId = claims.org_id;
  if (typeof userId !== "string" || userId === "") throw new TenantError(401, "Token has no subject");
  if (typeof orgId !== "string" || orgId === "") {
    // A token without a company can't be scoped, so it is refused outright.
    throw new TenantError(401, "Token has no company. Reconnect to choose one.");
  }
  const membership = await findMembership(db, userId, orgId);
  if (!membership) throw new TenantError(403, "You are no longer a member of this company. Reconnect to choose another.");
  return { userId, orgId, role: toRole(membership.role) };
}

// Better Auth stores roles as text and allows a comma-separated list. Anything
// that isn't clearly admin is treated as the least-privileged role.
function toRole(stored: string): Role {
  const roles = stored.split(",").map((r) => r.trim());
  return roles.includes("admin") ? "admin" : "member";
}

// The tenant rides to the server factory inside the SDK's AuthInfo, which
// the MCP handler passes through untouched.
export function tenantAuthInfo(token: string, claims: Record<string, unknown>, tenant: TenantContext): AuthInfo {
  return {
    token,
    clientId: typeof claims.azp === "string" ? claims.azp : "unknown",
    scopes: typeof claims.scope === "string" ? claims.scope.split(" ") : [],
    expiresAt: typeof claims.exp === "number" ? claims.exp : undefined,
    extra: { tenant },
  };
}

export function tenantFromAuthInfo(authInfo: AuthInfo | undefined): TenantContext {
  const tenant = authInfo?.extra?.tenant as TenantContext | undefined;
  // Unreachable through /mcp, which always sets it. Failing closed here means
  // a wiring mistake can never run a tool without a tenant.
  if (!tenant) throw new Error("No tenant context on this request");
  return tenant;
}

// Every KV key for a user's data is built here and only here, from the
// verified tenant: org:<orgId>:user:<userId>:<kind>:
export function userKeyPrefix(tenant: TenantContext, kind: string): string {
  return `org:${tenant.orgId}:user:${tenant.userId}:${kind}:`;
}

export function noteStoreFor(kv: KVNamespace, tenant: TenantContext): NoteStore {
  return { kv, prefix: userKeyPrefix(tenant, "note") };
}
