import { type McpServer, requireScopes } from "@modelcontextprotocol/server";
import { z } from "zod";
import { SCOPES } from "./auth-config";
import type { ForTenant } from "./inventory-db";
import type { TenantContext } from "./tenant";
import { databaseError, toolError } from "./tool-result";
import type { WriteVerdict } from "./user-state";
import { rateLimitedMessage } from "./write-limit";
import { errorType, inSpan, logToolCall } from "./observability";
import type { Meter } from "./billing-tools";

// Step 16: one wrapper in front of every tool, so no tool can forget a guard.
//
// It replaces server.registerTool before any tool is registered (the same
// idea as step 11's write limit, which it now includes). For each tool it:
//
// 1. Adds a scope check. Read-only tools need stock:read; anything that
//    changes data needs stock:read and stock:write. A token without them gets
//    an HTTP 403 with an insufficient_scope challenge before the tool runs
//    (the SDK's requireScopes), so a client connected read-only can look but
//    never change anything. Scopes say what the CONNECTION may do; the role
//    in the company (admin or member) is still checked inside each tool from
//    D1 on this request. Two separate guards.
// 2. Applies the per-user write limit to tools that change data.
// 3. Writes one audit row per call: company, user, tool, outcome, duration.
//    Never the arguments or the result.
// 4. Step 20: checks the company's plan and monthly usage (the meter in
//    src/billing-tools.ts) before the tool runs, on every call.

export { OAUTH_SCOPES, SCOPES } from "./auth-config";

export type Outcome = "ok" | "error" | "needs_approval" | "rate_limited" | "failed" | "over_limit";

export interface GuardDeps {
  tenant: Pick<TenantContext, "orgId" | "userId" | "requestId">;
  checkWrite: () => Promise<WriteVerdict>;
  inventory: ForTenant;
  // Step 20: the plan and usage check. Left out only by tests of other guards.
  meter?: Meter;
  giveBack?: (period: string, units: number) => Promise<unknown>;
}

// Written as INSERT ... SELECT so the statement names org_id = $1, like every
// other tenant query (inventory-db refuses one that doesn't). Row-level security
// would refuse a row for another company anyway.
const INSERT_AUDIT = `INSERT INTO tool_audit (org_id, user_id, tool, outcome, duration_ms, request_id)
SELECT c.org_id, $2, $3, $4, $5, $6 FROM (SELECT $1::text AS org_id) AS c WHERE c.org_id = $1`;

export function outcomeOf(result: unknown): Outcome {
  const r = result as { isError?: boolean; resultType?: string } | undefined;
  if (r?.resultType === "input_required") return "needs_approval";
  return r?.isError ? "error" : "ok";
}

export async function recordToolCall(deps: GuardDeps, tool: string, outcome: Outcome, startedAt: number, failure?: string): Promise<void> {
  const ms = Math.max(0, Math.round(Date.now() - startedAt));
  // Step 17: the same facts as one structured log line, for Workers Logs.
  logToolCall({
    tool,
    org_id: deps.tenant.orgId,
    user_id: deps.tenant.userId,
    request_id: deps.tenant.requestId,
    duration_ms: ms,
    outcome,
    ...(failure !== undefined && { error_type: failure }),
  });
  try {
    await deps.inventory((db) => db.query(INSERT_AUDIT, [deps.tenant.userId, tool, outcome, ms, deps.tenant.requestId]), { write: true });
  } catch (error) {
    // The call itself already happened; losing one audit row must not turn a
    // finished write into an error. The log line has no arguments either.
    const e = error as { code?: string };
    console.error("audit write failed", { orgId: deps.tenant.orgId, tool, outcome, code: e?.code });
  }
}

export function guardTools(server: McpServer, deps: GuardDeps): void {
  const register = server.registerTool.bind(server);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (server as any).registerTool = (name: string, config: { annotations?: { readOnlyHint?: boolean } }, handler: (...args: any[]) => unknown) => {
    const writes = config.annotations?.readOnlyHint === false;
    const guarded = {
      ...config,
      scopeChallenge: writes ? requireScopes(SCOPES.read, SCOPES.write) : requireScopes(SCOPES.read),
    };
    return register(name, guarded as never, (async (...args: unknown[]) =>
      inSpan("mcp.tool", { tool: name, writes, org_id: deps.tenant.orgId, request_id: deps.tenant.requestId }, async () => {
      const startedAt = Date.now();
      if (writes) {
        const verdict = await deps.checkWrite();
        if (!verdict.allowed) {
          await recordToolCall(deps, name, "rate_limited", startedAt);
          return toolError(rateLimitedMessage(verdict));
        }
      }
      let charged: { period: string; units: number } | null = null;
      if (deps.meter) {
        const metered = await deps.meter(name, (args[0] ?? {}) as Record<string, unknown>, args[1] as never);
        if ("stop" in metered) {
          const text = JSON.stringify((metered.stop as { content?: unknown }).content ?? "");
          const outcome: Outcome = outcomeOf(metered.stop) === "needs_approval" ? "needs_approval" : text.includes("Monthly limit reached") ? "over_limit" : "error";
          await recordToolCall(deps, name, outcome, startedAt);
          return metered.stop;
        }
        charged = metered.charged;
      }
      try {
        const result = await handler(...args);
        const outcome = outcomeOf(result);
        // A call that only asked the user, or did nothing and said why,
        // gets its units back. The retry that does the work pays.
        if (charged && outcome !== "ok") await deps.giveBack?.(charged.period, charged.units);
        await recordToolCall(deps, name, outcome, startedAt, outcome === "error" ? "tool_error" : undefined);
        return result;
      } catch (error) {
        if (charged) await deps.giveBack?.(charged.period, charged.units);
        await recordToolCall(deps, name, "failed", startedAt, errorType(error));
        throw error;
      }
    })) as never);
  };
}

const AUDIT_SHOWN = 50;
const LIST_AUDIT = `SELECT tool, outcome, duration_ms, user_id, to_char(called_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS called_at
FROM tool_audit WHERE org_id = $1 AND ($2::text IS NULL OR tool = $2)
ORDER BY called_at DESC, entry DESC LIMIT $3`;

const auditRow = z.object({ tool: z.string(), outcome: z.string(), duration_ms: z.number(), user_id: z.string(), called_at: z.string() });

export function registerAuditTools(server: McpServer, tenant: TenantContext, inventory: ForTenant): void {
  server.registerTool(
    "list_audit_log",
    {
      title: "See recent tool calls",
      description: `List this company's most recent tool calls (up to ${AUDIT_SHOWN}): which tool, who called it (user id), when, how long it took and how it ended (ok, error, needs_approval, rate_limited, failed). Admins only. It never shows arguments or results.`,
      inputSchema: z.strictObject({
        tool: z.string().regex(/^[a-z_]{1,64}$/).optional().describe("Only calls to this tool, e.g. remove_member."),
      }),
      outputSchema: z.object({ calls: z.array(auditRow) }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ tool }) => {
      if (tenant.role !== "manager") return toolError("Forbidden (403): list_audit_log is only for company managers.");
      try {
        const calls = await inventory((db) => db.query<z.infer<typeof auditRow>>(LIST_AUDIT, [tool ?? null, AUDIT_SHOWN]));
        const text = calls.length === 0 ? "No tool calls recorded yet." : `${calls.length} recent tool call(s), newest first.`;
        return { content: [{ type: "text" as const, text }], structuredContent: { calls } };
      } catch (error) {
        return databaseError(error);
      }
    },
  );
}
