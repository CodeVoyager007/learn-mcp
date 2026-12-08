// The per-user write limit (Step 11), kept in one place instead of in every
// tool that writes.
//
// createServer calls limitWrites(server, tenant) before it registers
// anything. From then on the wrapper checks every tool that is not marked
// readOnlyHint: true, and registerAppTool (step 09) goes through the same
// path, so a new write tool is covered the moment it is registered.
// test/write-limit.test.ts fails if the list ever gets a hole.
//
// The tokens are kept in the caller's own UserState object (src/user-state.ts),
// named from the verified company and user, so one person's script cannot
// spend another person's writes, or another company's.
import type { McpServer } from "@modelcontextprotocol/server";
import { logEvent, type TenantContext } from "./tenant";
import { userState } from "./user-state";

type ToolResult = { content: { type: "text"; text: string }[]; isError: true };

export function rateLimited(retryAfterSeconds: number): ToolResult {
  return {
    content: [
      {
        type: "text",
        text:
          `Rate limit reached (429): this user may make at most 20 changes a minute, in bursts of up to 10. Nothing was changed. ` +
          `Wait ${retryAfterSeconds} second${retryAfterSeconds === 1 ? "" : "s"}, then make the same call again. Read-only tools are not limited.`,
      },
    ],
    isError: true,
  };
}

export function limitWrites(server: McpServer, tenant: TenantContext): void {
  const register = server.registerTool.bind(server);
  // The SDK's registerTool is generic over each tool's schemas; we only add a
  // check in front of the handler and pass every argument through unchanged,
  // so a loose signature here loses nothing the tools themselves declare.
  const wrapped = (name: string, config: { annotations?: { readOnlyHint?: boolean } }, handler: (...args: never[]) => unknown) => {
    if (config.annotations?.readOnlyHint === true) return register(name, config as never, handler as never);
    const guarded = async (...args: never[]) => {
      let check;
      try {
        check = await userState(tenant).spendWriteToken();
      } catch (error) {
        // Fail closed: if the limit can't be checked, nothing is written.
        // A limiter that switches itself off when its store hiccups is
        // exactly when a runaway script gets through.
        logEvent(tenant, "user_state_failed", { tool: name, kind: error instanceof Error ? error.name : "unknown" });
        return { content: [{ type: "text", text: "This change could not be checked against your rate limit just now. Nothing was changed. Try again in a moment." }], isError: true };
      }
      if (!check.ok) {
        logEvent(tenant, "rate_limited", { tool: name, retryAfterSeconds: check.retryAfterSeconds });
        return rateLimited(check.retryAfterSeconds);
      }
      return handler(...args);
    };
    return register(name, config as never, guarded as never);
  };
  server.registerTool = wrapped as typeof server.registerTool;
}
