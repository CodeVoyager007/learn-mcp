import type { McpServer } from "@modelcontextprotocol/server";
import { toolError } from "./tool-result";
import type { WriteVerdict } from "./user-state";

// Step 11: every write tool checks the caller's rate limit first.
//
// Rather than remember to add a check to each write tool (and forget one
// later), this wraps server.registerTool: any tool registered afterwards
// whose annotations say readOnlyHint: false gets the check in front of its
// handler. Read-only tools are never counted. The count itself lives in the
// caller's UserState Durable Object, so it is exact across every copy of
// the Worker.

export type WriteCheck = () => Promise<WriteVerdict>;

export function rateLimitedMessage(verdict: Extract<WriteVerdict, { allowed: false }>): string {
  return `Rate limit reached: at most ${verdict.limit} changes per minute for each user. Wait ${verdict.retryAfterSeconds} second(s), then try this call again. Retrying sooner will fail the same way. Nothing was changed by this call.`;
}

export function limitWriteTools(server: McpServer, check: WriteCheck): void {
  const originalRegister = server.registerTool.bind(server);
  // registerTool is generic over each tool's schemas. The wrapper passes
  // every argument through unchanged, so the loose type here is safe.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (server as any).registerTool = (name: string, config: { annotations?: { readOnlyHint?: boolean } }, handler: (...args: any[]) => unknown) => {
    if (config.annotations?.readOnlyHint !== false) return originalRegister(name, config as never, handler as never);
    return originalRegister(name, config as never, (async (...args: unknown[]) => {
      const verdict = await check();
      if (!verdict.allowed) return toolError(rateLimitedMessage(verdict));
      return await handler(...args);
    }) as never);
  };
}
