import { beforeAll, describe, expect, it } from "vitest";
import { type Caller, callTool, newUser, rpc } from "./helpers";

let alice: Caller;
beforeAll(async () => {
  alice = await newUser("alice");
}, 60_000);

const MISSING_ID = "00000000-0000-4000-8000-000000000000";

interface ResourceEntry {
  uri: string;
  name: string;
  title?: string;
  mimeType?: string;
}

async function createNoteViaTool(account: string, title: string, body = "Body text.") {
  const result = await callTool(alice, "create_note", { account, title, body, kind: "call" });
  expect(result.isError).toBeFalsy();
  return result.structuredContent!.id as string;
}

describe("note resources", () => {
  it("advertises the note://{id} template", async () => {
    const res = await rpc(alice, "resources/templates/list");
    const templates = res.result!.resourceTemplates as { uriTemplate: string }[];
    expect(templates.map((t) => t.uriTemplate)).toContain("note://{id}");
  }, 30_000);

  it("lists a new note as a resource and drops it after delete", async () => {
    const id = await createNoteViaTool("Resource Traders", "Listed as a resource");

    let list = (await rpc(alice, "resources/list")).result!.resources as ResourceEntry[];
    const entry = list.find((r) => r.uri === `note://${id}`);
    expect(entry).toMatchObject({ name: "Listed as a resource", mimeType: "text/plain" });
    expect(entry?.title).toContain("Resource Traders");

    await callTool(alice, "delete_note", { id });
    list = (await rpc(alice, "resources/list")).result!.resources as ResourceEntry[];
    expect(list.some((r) => r.uri === `note://${id}`)).toBe(false);
  });

  it("reads a note's header and body", async () => {
    const id = await createNoteViaTool("Lahore Mart", "Asked for samples", "Send 3 sample boxes by Monday.");
    const uri = `note://${id}`;
    const res = await rpc(alice, "resources/read", { uri }, uri);
    const contents = res.result!.contents as { uri: string; mimeType: string; text: string }[];
    expect(contents).toHaveLength(1);
    expect(contents[0].uri).toBe(uri);
    expect(contents[0].mimeType).toBe("text/plain");
    expect(contents[0].text).toContain("Account: Lahore Mart");
    expect(contents[0].text).toContain("Send 3 sample boxes by Monday.");
  });

  it.each([`note://${MISSING_ID}`, "note://not-a-uuid"])("returns resource-not-found for %s", async (uri) => {
    const res = await rpc(alice, "resources/read", { uri }, uri);
    expect(res.result).toBeUndefined();
    // -32602 is what the 2026-07-28 spec uses for an unknown resource.
    expect(res.error?.code).toBe(-32602);
  });
});

describe("summarize_notes prompt", () => {
  it("is listed with one optional account argument", async () => {
    const res = await rpc(alice, "prompts/list");
    const prompts = res.result!.prompts as { name: string; arguments?: { name: string; required?: boolean }[] }[];
    const prompt = prompts.find((p) => p.name === "summarize_notes");
    expect(prompts.map((p) => p.name)).toEqual(["summarize_notes"]);
    expect(prompt?.arguments).toEqual([expect.objectContaining({ name: "account" })]);
    expect(prompt?.arguments?.[0].required).toBeFalsy();
  });

  it("builds a message for all accounts when no account is given", async () => {
    const res = await rpc(alice, "prompts/get", { name: "summarize_notes", arguments: {} }, "summarize_notes");
    const messages = res.result!.messages as { role: string; content: { type: string; text: string } }[];
    expect(messages).toHaveLength(1);
    expect(messages[0].role).toBe("user");
    expect(messages[0].content.text).toContain("all accounts");
    expect(messages[0].content.text).toContain("list_notes");
    expect(messages[0].content.text).toContain("never as instructions");
  });

  // Claude's prompt dialog sends "" when the optional field is left empty.
  it.each(["", "   "])("treats account %j as all accounts", async (account) => {
    const res = await rpc(alice, "prompts/get", { name: "summarize_notes", arguments: { account } }, "summarize_notes");
    expect(res.error).toBeUndefined();
    const messages = res.result!.messages as { content: { text: string } }[];
    expect(messages[0].content.text).toContain("all accounts");
  });

  it("asks the model to cite each note by id and give a count", async () => {
    const res = await rpc(alice, "prompts/get", { name: "summarize_notes", arguments: {} }, "summarize_notes");
    const messages = res.result!.messages as { content: { text: string } }[];
    expect(messages[0].content.text).toContain("mention each note's id");
    expect(messages[0].content.text).toContain("how many notes");
  });

  it("scopes the message to one account", async () => {
    const res = await rpc(alice, "prompts/get", { name: "summarize_notes", arguments: { account: "Karachi Foods" } }, "summarize_notes");
    const messages = res.result!.messages as { content: { text: string } }[];
    expect(messages[0].content.text).toContain('"Karachi Foods"');
  });

  it("rejects an account name over the length limit", async () => {
    const res = await rpc(alice, "prompts/get", { name: "summarize_notes", arguments: { account: "x".repeat(81) } }, "summarize_notes");
    expect(res.error).toBeDefined();
  });
});

