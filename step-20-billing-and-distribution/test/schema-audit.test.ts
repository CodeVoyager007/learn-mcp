import { describe, expect, it } from "vitest";
import { listTools, newUser } from "./helpers";

// Temporary audit: prints the JSON Schema constructs in tools/list and fails
// if any construct ChatGPT's plugin schema compiler rejects is present.
describe("tools/list schema audit", () => {
  it("has no const, no uuid format, no \\p{ regex, and only email/date formats", async () => {
    const caller = await newUser("audit");
    const tools = await listTools(caller);
    const found = { consts: [] as string[], uuidFormats: [] as string[], pbrace: [] as string[], formats: new Set<string>() };
    const walk = (node: unknown, path: string): void => {
      if (typeof node === "string") {
        if (node.includes("\\p{")) found.pbrace.push(path);
        return;
      }
      if (Array.isArray(node)) {
        node.forEach((v, i) => walk(v, `${path}[${i}]`));
        return;
      }
      if (node && typeof node === "object") {
        for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
          if (k === "const") found.consts.push(`${path}.${k}`);
          if (k === "format" && v === "uuid") found.uuidFormats.push(path);
          if (k === "format" && typeof v === "string") found.formats.add(v);
          walk(v, `${path}.${k}`);
        }
      }
    };
    walk(tools, "$");
    const formats = [...found.formats];
    const unexpectedFormats = formats.filter((f) => f !== "email" && f !== "date");
    console.log(
      "SCHEMA_AUDIT " +
        JSON.stringify({ tools: tools.length, consts: found.consts.length, uuidFormats: found.uuidFormats.length, pbrace: found.pbrace.length, formats, unexpectedFormats, names: tools.map((t) => t.name) }),
    );
    expect(found.consts).toEqual([]);
    expect(found.uuidFormats).toEqual([]);
    expect(found.pbrace).toEqual([]);
    expect(unexpectedFormats).toEqual([]);
  }, 120000);
});
