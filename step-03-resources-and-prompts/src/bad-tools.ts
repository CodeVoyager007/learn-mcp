import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// ⚠️ A deliberately BAD tool, kept only for the comparison in NOTES.md.
// It is never registered: nothing calls registerBadTools(), so the live
// server only offers the good tools in tools.ts and the model never has to
// choose between two competing versions.
//
// What is wrong with it, on purpose:
// - a vague name ("notes") that says nothing about the action
// - no title, no description, no parameter descriptions
// - one tool that both reads and deletes, chosen by a free-text "action"
// - a loose schema: any string, any data, no length limits
// - no outputSchema, no annotations, and errors that are thrown, not returned
export function registerBadTools(server: McpServer, kv: KVNamespace): void {
  server.registerTool(
    "notes",
    {
      inputSchema: z.object({
        action: z.string(),
        // z.unknown() rather than z.any(): equally loose for the model, but
        // TypeScript still makes us check the type before using it.
        data: z.unknown(),
      }),
    },
    async ({ action, data }) => {
      if (action === "get") {
        const value = await kv.get(`note:${String(data)}`);
        if (value === null) throw new Error("not found");
        return { content: [{ type: "text", text: value }] };
      }
      if (action === "remove") {
        await kv.delete(`note:${String(data)}`);
        return { content: [{ type: "text", text: "ok" }] };
      }
      throw new Error("bad action");
    },
  );
}
