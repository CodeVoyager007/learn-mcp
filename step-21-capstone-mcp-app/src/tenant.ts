import type { AuthInfo } from "@modelcontextprotocol/server";
import { findMembership } from "./memberships";

// Who is calling, resolved ONCE per /mcp request and handed to every tool
// and resource. Nothing here ever comes from tool input:
// - userId and orgId come from the verified token (the company the user
//   picked when they connected; a token speaks for one company all its life),
// - role comes from the membership table on THIS request,
// - tier (and the database binding) comes from the tenants registry on THIS
//   request.
// Membership decides which company's data a call may touch; the role decides
// what the call may do there.
export interface TenantContext {
  userId: string;
  orgId: string;
  role: Role;
  tier: Tier;
  // A dedicated database's Hyperdrive binding. Stockroom Inventory has only
  // the shared tier, so this is always null and the router refuses any other.
  dbBinding: string | null;
  // One id per /mcp request, for logs and traces.
  requestId: string;
}

// Stockroom Inventory's two roles. Better Auth stores them as "admin" (a manager)
// and "member" (staff); toRole() maps one to the other.
export type Role = "manager" | "staff";
// Every Stockroom Inventory company is on the shared tier (NOTES.md says why
// there is no dedicated-database tier); the registry still records it.
export type Tier = "shared";

export interface TenantRecord {
  tier: Tier;
  dbBinding: string | null;
}

// Reads one company's tenants row, or null if it has none.
export type TenantLookup = (orgId: string) => Promise<TenantRecord | null>;

export class TenantError extends Error {
  constructor(
    readonly status: 401 | 403,
    message: string,
  ) {
    super(message);
  }
}

// Turns verified token claims into a tenant context. The token proves who
// the user is and which company they connected; the databases decide whether
// they still belong there, with what role, and where that company's data
// lives. So removing or demoting someone takes effect on their next call,
// without waiting for the token to expire.
export async function resolveTenant(
  db: D1Database,
  claims: Record<string, unknown>,
  lookupTenant: TenantLookup,
  requestId: string = crypto.randomUUID(),
): Promise<TenantContext> {
  const userId = claims.sub;
  const orgId = claims.org_id;
  if (typeof userId !== "string" || userId === "") throw new TenantError(401, "Token has no subject");
  if (typeof orgId !== "string" || orgId === "") {
    // A token without a company can't be scoped, so it is refused outright.
    throw new TenantError(401, "Token has no company. Reconnect to choose one.");
  }
  const membership = await findMembership(db, userId, orgId);
  if (!membership) throw new TenantError(403, "You are no longer a member of this company. Reconnect to choose another.");
  // Fail closed: a company with no tenants row is refused, never assumed to
  // be on the shared tier, so a half-provisioned company can't land anywhere.
  const record = await lookupTenant(orgId);
  if (!record) throw new TenantError(403, "This company is not set up on this server yet. Ask Stockroom support to finish setting it up.");
  return { userId, orgId, role: toRole(membership.role), tier: record.tier, dbBinding: record.dbBinding, requestId };
}

// Better Auth stores roles as text and allows a comma-separated list. Anything
// that isn't clearly admin is treated as the least-privileged role.
function toRole(stored: string): Role {
  const roles = stored.split(",").map((r) => r.trim());
  return roles.includes("admin") ? "manager" : "staff";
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

// ---- Tenant-scoped names. Every later step builds its names here. ----

// A KV key that starts with the company, e.g. tenantKey(ctx, "settings")
// is "org:<orgId>:settings". Parts can't contain ":" so one part can never
// pose as two and reach another key's space.
export function tenantKey(ctx: Pick<TenantContext, "orgId">, ...parts: string[]): string {
  if (parts.length === 0) throw new Error("tenantKey needs at least one part");
  for (const part of parts) {
    if (part === "" || part.includes(":")) throw new Error(`Invalid key part: ${JSON.stringify(part)}`);
  }
  return ["org", ctx.orgId, ...parts].join(":");
}

// The Durable Object name for one user in one company (step 11 on), or for
// the whole company with { scope: "company" }. Built from the verified ids,
// never from tool input.
export function tenantObjectName(ctx: Pick<TenantContext, "orgId" | "userId">, options: { scope?: "user" | "company" } = {}): string {
  return options.scope === "company" ? `org:${ctx.orgId}` : `org:${ctx.orgId}:user:${ctx.userId}`;
}

// Carried with every queue message, Workflow run, task and event (steps 12
// to 15). The handler re-checks the user's membership and role before it
// touches data, because they may have changed since the request.
export interface TenantEnvelope {
  orgId: string;
  userId: string;
  requestId: string;
}

export function tenantEnvelope(ctx: TenantContext): TenantEnvelope {
  return { orgId: ctx.orgId, userId: ctx.userId, requestId: ctx.requestId };
}
