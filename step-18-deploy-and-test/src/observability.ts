import { tracing } from "cloudflare:workers";

// Step 17: structured logs and custom trace spans.
//
// Workers Logs indexes every field of an object passed to console.log, so a
// log line is data you can filter and count ("all tool_call lines where
// outcome = failed in the last hour"). The rule for every line: ids, names,
// counts and durations only. Never arguments, results, emails, tokens or
// connection strings.
//
// Traces: with "traces" on in wrangler.jsonc, Cloudflare records one trace
// per request, including every fetch, D1, KV, Durable Object, queue and
// Workflow call. inSpan() adds our own named spans around the steps we care
// about, so a slow tool call shows which part was slow. Where the runtime has
// no tracing API (older local runtimes), inSpan just runs the function.

export type Attributes = Record<string, string | number | boolean | undefined>;

export type ToolCallLog = {
  tool: string;
  org_id: string;
  user_id: string;
  request_id: string;
  duration_ms: number;
  outcome: string;
  error_type?: string;
};

export function logToolCall(line: ToolCallLog): void {
  console.log({ event: "tool_call", ...line });
}

// A short, fixed name for what went wrong, never the error's message (a
// message can quote a value, such as a row or an email).
export function errorType(error: unknown): string {
  if (error && typeof error === "object") {
    const e = error as { code?: unknown; name?: unknown };
    if (typeof e.code === "string" && /^[0-9A-Z]{5}$/.test(e.code)) return `postgres_${e.code}`;
    if (typeof e.name === "string" && /^[A-Za-z]{1,40}$/.test(e.name)) return e.name;
  }
  return "unknown";
}

type SpanLike = { setAttributes(a: Attributes): unknown; setAttribute(k: string, v: string | number | boolean): unknown; end(): void };

export async function inSpan<T>(name: string, attributes: Attributes, fn: () => Promise<T>): Promise<T> {
  const api = tracing as unknown as { startActiveSpan?: (n: string, cb: (span: SpanLike) => Promise<T>) => Promise<T> } | undefined;
  if (!api || typeof api.startActiveSpan !== "function") return fn();
  return api.startActiveSpan(name, async (span) => {
    span.setAttributes(attributes);
    try {
      const result = await fn();
      span.setAttribute("outcome", "ok");
      return result;
    } catch (error) {
      span.setAttribute("outcome", "error");
      span.setAttribute("error_type", errorType(error));
      throw error;
    } finally {
      span.end();
    }
  });
}
