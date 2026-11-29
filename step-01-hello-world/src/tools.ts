import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// Registers every tool on a freshly built server. Called once per request
// by createServer(), so tools never share state between callers.
export function registerTools(server: McpServer): void {
  server.registerTool(
    "greet",
    {
      title: "Greet someone",
      description:
        "Return a short, friendly greeting for a person. Use this when the user asks to greet or say hello to someone by name.",
      inputSchema: z.object({
        name: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .describe("The name of the person to greet, for example \"Ayesha\"."),
      }),
      outputSchema: z.object({
        greeting: z.string().describe("The greeting text."),
      }),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom's MCP server.`;
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting },
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Return the current date and time. Pass an IANA timezone such as \"Asia/Karachi\" or \"America/New_York\" to get local time there; leave it out to get UTC.",
      inputSchema: z.object({
        timezone: z
          .string()
          .min(1)
          .max(64)
          .optional()
          .describe("Optional IANA timezone name, for example \"Europe/London\". Defaults to UTC."),
      }),
      outputSchema: z.object({
        timezone: z.string().describe("The timezone used."),
        iso: z.string().describe("The current instant in ISO 8601 (UTC)."),
        local: z.string().describe("The current time formatted for the timezone."),
      }),
      // Not idempotent: each call returns a different time.
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ timezone }) => {
      const tz = timezone ?? "UTC";
      const now = new Date();
      let local: string;
      try {
        local = new Intl.DateTimeFormat("en-US", {
          timeZone: tz,
          dateStyle: "full",
          timeStyle: "long",
        }).format(now);
      } catch {
        // Intl throws a RangeError for unknown zones. Return a recoverable
        // error so the model can retry with a valid name.
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `"${tz}" is not a valid IANA timezone. Try a name like "Asia/Karachi" or "UTC".`,
            },
          ],
        };
      }
      const result = { timezone: tz, iso: now.toISOString(), local };
      return {
        content: [{ type: "text", text: `It is ${local} in ${tz}.` }],
        structuredContent: result,
      };
    },
  );
}
