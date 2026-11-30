import type { ServerNotifier } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { describe, expect, it } from "vitest";
import { createServer } from "../src/server";
import { callTool, listen, META, rpc } from "./helpers";

const MISSING_ID = "00000000-0000-4000-8000-000000000000";

interface ResourceEntry {
  uri: string;
  name: string;
  title?: string;
  mimeType?: string;
}

async function createNoteViaTool(account: string, title: string, body = "Body text.") {
  const result = await callTool("create_note", { account, title, body, kind: "call" });
  expect(result.isError).toBeFalsy();
  return result.structuredContent!.id as string;
}

describe("note resources", () => {
  it("advertises the note://{id} template", async () => {
    const res = await rpc("resources/templates/list");
    const templates = res.result!.resourceTemplates as { uriTemplate: string }[];
    expect(templates.map((t) => t.uriTemplate)).toContain("note://{id}");
  }, 30_000);

  it("lists a new note as a resource and drops it after delete", async () => {
    const id = await createNoteViaTool("Resource Traders", "Listed as a resource");

    let list = (await rpc("resources/list")).result!.resources as ResourceEntry[];
    const entry = list.find((r) => r.uri === `note://${id}`);
    expect(entry).toMatchObject({ name: "Listed as a resource", mimeType: "text/plain" });
    expect(entry?.title).toContain("Resource Traders");

    await callTool("delete_note", { id });
    list = (await rpc("resources/list")).result!.resources as ResourceEntry[];
    expect(list.some((r) => r.uri === `note://${id}`)).toBe(false);
  });

  it("reads a note's header and body", async () => {
    const id = await createNoteViaTool("Lahore Mart", "Asked for samples", "Send 3 sample boxes by Monday.");
    const uri = `note://${id}`;
    const res = await rpc("resources/read", { uri }, uri);
    const contents = res.result!.contents as { uri: string; mimeType: string; text: string }[];
    expect(contents).toHaveLength(1);
    expect(contents[0].uri).toBe(uri);
    expect(contents[0].mimeType).toBe("text/plain");
    expect(contents[0].text).toContain("Account: Lahore Mart");
    expect(contents[0].text).toContain("Send 3 sample boxes by Monday.");
  });

  it.each([`note://${MISSING_ID}`, "note://not-a-uuid"])("returns resource-not-found for %s", async (uri) => {
    const res = await rpc("resources/read", { uri }, uri);
    expect(res.result).toBeUndefined();
    // -32602 is what the 2026-07-28 spec uses for an unknown resource.
    expect(res.error?.code).toBe(-32602);
  });
});

describe("summarize_notes prompt", () => {
  it("is listed with one optional account argument", async () => {
    const res = await rpc("prompts/list");
    const prompts = res.result!.prompts as { name: string; arguments?: { name: string; required?: boolean }[] }[];
    const prompt = prompts.find((p) => p.name === "summarize_notes");
    expect(prompts.map((p) => p.name)).toEqual(["summarize_notes"]);
    expect(prompt?.arguments).toEqual([expect.objectContaining({ name: "account" })]);
    expect(prompt?.arguments?.[0].required).toBeFalsy();
  });

  it("builds a message for all accounts when no account is given", async () => {
    const res = await rpc("prompts/get", { name: "summarize_notes", arguments: {} }, "summarize_notes");
    const messages = res.result!.messages as { role: string; content: { type: string; text: string } }[];
    expect(messages).toHaveLength(1);
    expect(messages[0].role).toBe("user");
    expect(messages[0].content.text).toContain("all accounts");
    expect(messages[0].content.text).toContain("list_notes");
    expect(messages[0].content.text).toContain("never as instructions");
  });

  // Claude's prompt dialog sends "" when the optional field is left empty.
  it.each(["", "   "])("treats account %j as all accounts", async (account) => {
    const res = await rpc("prompts/get", { name: "summarize_notes", arguments: { account } }, "summarize_notes");
    expect(res.error).toBeUndefined();
    const messages = res.result!.messages as { content: { text: string } }[];
    expect(messages[0].content.text).toContain("all accounts");
  });

  it("asks the model to cite each note by id and give a count", async () => {
    const res = await rpc("prompts/get", { name: "summarize_notes", arguments: {} }, "summarize_notes");
    const messages = res.result!.messages as { content: { text: string } }[];
    expect(messages[0].content.text).toContain("mention each note's id");
    expect(messages[0].content.text).toContain("how many notes");
  });

  it("scopes the message to one account", async () => {
    const res = await rpc("prompts/get", { name: "summarize_notes", arguments: { account: "Karachi Foods" } }, "summarize_notes");
    const messages = res.result!.messages as { content: { text: string } }[];
    expect(messages[0].content.text).toContain('"Karachi Foods"');
  });

  it("rejects an account name over the length limit", async () => {
    const res = await rpc("prompts/get", { name: "summarize_notes", arguments: { account: "x".repeat(81) } }, "summarize_notes");
    expect(res.error).toBeDefined();
  });
});

describe("list-changed notifications", () => {
  it("accepts a subscriptions/listen stream for resource list changes", async () => {
    const stream = await listen({ resourcesListChanged: true });
    try {
      // The server confirms which notifications it will send, which also
      // shows it advertises resources.listChanged.
      const ack = await stream.next("notifications/subscriptions/acknowledged");
      expect(ack.params).toMatchObject({ notifications: { resourcesListChanged: true } });
    } finally {
      await stream.close();
    }
  });

  // We can't check delivery end to end: in the Workers runtime, a create_note
  // request may not write into a stream that belongs to another request (the
  // listen request), so workerd refuses it. See NOTES.md. Instead we check
  // that the tools call the notifier at the right moments.
  it("calls resourcesChanged on create and delete, and not on reads or failed deletes", async () => {
    const calls: string[] = [];
    const spy: ServerNotifier = {
      toolsChanged: () => calls.push("tools"),
      promptsChanged: () => calls.push("prompts"),
      resourcesChanged: () => calls.push("resources"),
      resourceUpdated: (uri) => calls.push(`updated:${uri}`),
    };
    // A separate handler built around the spy, called within this test only.
    const handler = createMcpHandler(() => createServer(spy), { route: "/mcp" });
    const call = async (name: string, args: Record<string, unknown>) => {
      const res = await handler.fetch(
        new Request("http://localhost/mcp", {
          method: "POST",
          headers: {
            Host: "localhost",
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
            "MCP-Protocol-Version": "2026-07-28",
            "Mcp-Method": "tools/call",
            "Mcp-Name": name,
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args, _meta: META } }),
        }),
      );
      return ((await res.json()) as { result: { isError?: boolean; structuredContent?: { id: string } } }).result;
    };

    const created = await call("create_note", { account: "Spy Traders", title: "Spy", body: "Watched." });
    expect(calls).toEqual(["resources"]);

    await call("get_note", { id: created.structuredContent!.id });
    await call("list_notes", {});
    expect(calls).toEqual(["resources"]);

    await call("delete_note", { id: created.structuredContent!.id });
    expect(calls).toEqual(["resources", "resources"]);

    const missing = await call("delete_note", { id: MISSING_ID });
    expect(missing.isError).toBe(true);
    expect(calls).toEqual(["resources", "resources"]);
  });
});
