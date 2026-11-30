import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { createNote, listNotes, type NoteStore } from "../src/notes";
import { type Caller, callTool, listTools, newUser } from "./helpers";

let alice: Caller;
beforeAll(async () => {
  alice = await newUser("alice");
}, 60_000);

const MISSING_ID = "00000000-0000-4000-8000-000000000000";

describe("tool definitions", () => {
  it("offers exactly the four notes tools, with the right annotations", async () => {
    const tools = await listTools(alice);
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
    // The bad tool in bad-tools.ts must never be live.
    expect(Object.keys(byName).sort()).toEqual(["create_note", "delete_note", "get_note", "list_company_members", "list_notes"]);

    expect(byName.list_notes.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(byName.get_note.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(byName.create_note.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(byName.delete_note.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
  }, 30_000);

  it("puts the length limits in the schema the model sees", async () => {
    const tools = await listTools(alice);
    const create = tools.find((t) => t.name === "create_note")!;
    const props = create.inputSchema.properties as Record<string, { maxLength?: number }>;
    expect(props.account.maxLength).toBe(80);
    expect(props.title.maxLength).toBe(100);
    expect(props.body.maxLength).toBe(2000);
  });
});

describe("notes tools", () => {
  it("creates, reads, lists and deletes a note", async () => {
    const created = await callTool(alice, "create_note", {
      account: "Karachi Foods",
      title: "Wants price list by Friday",
      body: "Called Ali at Karachi Foods. Send the wholesale price list before Friday.",
      kind: "call",
    });
    expect(created.isError).toBeFalsy();
    const id = created.structuredContent?.id as string;
    expect(created.content[0].text).toContain(id);

    const read = await callTool(alice, "get_note", { id });
    expect(read.structuredContent).toMatchObject({ id, account: "Karachi Foods", kind: "call" });
    expect(read.structuredContent?.body).toContain("price list");

    // The filter ignores case, and the list leaves out the body.
    const listed = await callTool(alice, "list_notes", { account: "karachi foods" });
    const notes = listed.structuredContent?.notes as Record<string, unknown>[];
    expect(notes.some((n) => n.id === id)).toBe(true);
    expect(notes.every((n) => n.account === "Karachi Foods")).toBe(true);
    expect(notes[0]).not.toHaveProperty("body");

    const deleted = await callTool(alice, "delete_note", { id });
    expect(deleted.structuredContent).toEqual({ id, deleted: true });

    const gone = await callTool(alice, "get_note", { id });
    expect(gone.isError).toBe(true);
  });

  it("returns recoverable errors for a missing note", async () => {
    const get = await callTool(alice, "get_note", { id: MISSING_ID });
    expect(get.isError).toBe(true);
    expect(get.content[0].text).toContain("list_notes");

    const del = await callTool(alice, "delete_note", { id: MISSING_ID });
    expect(del.isError).toBe(true);
    expect(del.content[0].text).toContain("nothing was deleted");
  });

  it("rejects invalid input without crashing", async () => {
    const badId = await callTool(alice, "get_note", { id: "not-a-uuid" });
    expect(badId.isError).toBe(true);

    const tooLong = await callTool(alice, "create_note", { account: "A", title: "T", body: "x".repeat(2001) });
    expect(tooLong.isError).toBe(true);

    const badKind = await callTool(alice, "create_note", { account: "A", title: "T", body: "B", kind: "visit" });
    expect(badKind.isError).toBe(true);
  });

  it("returns a recoverable error for a bad cursor", async () => {
    const result = await callTool(alice, "list_notes", { cursor: "garbage" });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("without a cursor");
  });
});

// Paging is tested on the storage layer directly, with its own account names
// so other tests' notes don't change the counts.
describe("listNotes paging", () => {
  // Its own made-up prefix, so other tests' notes never change the counts.
  const store: NoteStore = { kv: env.NOTES, prefix: "org:paging-org:user:paging-user:note:" };
  it("pages through filtered results without losing or repeating notes", async () => {
    const created = new Set<string>();
    for (let i = 0; i < 7; i++) {
      const note = await createNote(store, { account: "Paging Co", title: `n${i}`, body: "b" });
      created.add(note.id);
      await createNote(store, { account: "Other Co", title: `o${i}`, body: "b" });
    }

    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await listNotes(store, { account: "Paging Co", limit: 3, cursor });
      expect(page.notes.length).toBeLessThanOrEqual(3);
      seen.push(...page.notes.map((n) => n.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);

    expect(seen.length).toBe(7);
    expect(new Set(seen)).toEqual(created);
  });
});
