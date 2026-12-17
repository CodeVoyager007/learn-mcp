// Step 17: the architecture rule a text search can't check (ARCHITECTURE.md,
// rule A7): no tool takes a company or user id as input. The company and the
// user always come from the verified token.
import { describe, expect, it } from "vitest";
import { listTools, newUser } from "./helpers";

const FORBIDDEN = /^(org|organization|company|tenant|user)_?id$/i;

describe("A7 no tool input names a company or user", () => {
  it("finds no such field in any tool's input schema", async () => {
    const user = await newUser("arch-rules");
    const found: string[] = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const walk = (schema: any, path: string) => {
      if (!schema || typeof schema !== "object") return;
      for (const [key, value] of Object.entries(schema.properties ?? {})) {
        if (FORBIDDEN.test(key)) found.push(`${path}.${key}`);
        walk(value, `${path}.${key}`);
      }
      if (schema.items) walk(schema.items, `${path}[]`);
    };
    for (const tool of await listTools(user)) walk(tool.inputSchema, tool.name);
    expect(found).toEqual([]);
  });
});
