// Storage for account notes in Workers KV. The tools in tools.ts call these
// functions; nothing here knows about MCP.
//
// Layout: one KV entry per note, key
//   org:<orgId>:user:<userId>:note:<id>
// value = the whole note as JSON. The list fields (account, title, kind,
// createdAt) are also stored as KV metadata, so listing never reads values.
//
// Every function takes a NoteStore, whose prefix is built from the verified
// tenant (see noteStoreFor in tenant.ts). There is no function here that
// reads a key without that prefix, so one user can never reach another's note.

export const NOTE_KINDS = ["call", "meeting", "email", "follow_up"] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];

// Limits shared by the tool schemas and the storage layer. They keep the KV
// metadata under its 1,024-byte cap and keep tool responses small.
export const LIMITS = {
  account: 80,
  title: 100,
  body: 2000,
  pageSizeDefault: 20,
  pageSizeMax: 50,
} as const;

export interface Note {
  id: string;
  account: string;
  title: string;
  body: string;
  kind: NoteKind | null;
  createdAt: string;
}

export type NoteSummary = Omit<Note, "body">;
type NoteMetadata = Omit<NoteSummary, "id">;

// The KV namespace plus the caller's own key prefix. Build one with
// noteStoreFor(); never by hand.
export interface NoteStore {
  kv: KVNamespace;
  prefix: string; // org:<orgId>:user:<userId>:note:
}

// KV returns up to 1,000 keys per list call. Capping the calls per request
// keeps a filtered search inside the Workers CPU and subrequest limits.
const KV_PAGE = 1000;
const MAX_KV_PAGES_PER_CALL = 3;

const keyFor = (store: NoteStore, id: string) => `${store.prefix}${id}`;

export async function createNote(
  store: NoteStore,
  input: { account: string; title: string; body: string; kind?: NoteKind },
): Promise<Note> {
  const note: Note = {
    // The server makes the id, so a create can never overwrite another note.
    id: crypto.randomUUID(),
    account: input.account,
    title: input.title,
    body: input.body,
    kind: input.kind ?? null,
    createdAt: new Date().toISOString(),
  };
  const { id, body, ...metadata } = note;
  await store.kv.put(keyFor(store, id), JSON.stringify(note), { metadata: metadata satisfies NoteMetadata });
  return note;
}

export async function getNote(store: NoteStore, id: string): Promise<Note | null> {
  return store.kv.get<Note>(keyFor(store, id), "json");
}

// Returns false when there was nothing to delete, so the tool can say so.
export async function deleteNote(store: NoteStore, id: string): Promise<boolean> {
  const key = keyFor(store, id);
  // KV's delete succeeds even for a missing key, so check first. Another
  // caller could delete in between; the worst case is a "deleted" reply
  // for a note that someone else removed a moment earlier.
  if ((await store.kv.get(key)) === null) return false;
  await store.kv.delete(key);
  return true;
}

// The cursor the model passes back. KV's own cursor marks a page of up to
// 1,000 keys, but a filtered page can stop halfway through one, so we also
// remember how many matches on that KV page were already returned.
interface ListCursor {
  kv: string | null; // KV cursor for the page we stopped in (null = first page)
  skip: number; // matches on that page already returned
}

export class InvalidCursorError extends Error {}

function encodeCursor(cursor: ListCursor): string {
  return btoa(JSON.stringify(cursor));
}

function decodeCursor(raw: string): ListCursor {
  try {
    const parsed: unknown = JSON.parse(atob(raw));
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "kv" in parsed &&
      "skip" in parsed &&
      (typeof parsed.kv === "string" || parsed.kv === null) &&
      Number.isInteger(parsed.skip) &&
      (parsed.skip as number) >= 0
    ) {
      return { kv: parsed.kv, skip: parsed.skip as number };
    }
  } catch {
    // fall through
  }
  throw new InvalidCursorError();
}

const sameAccount = (a: string, b: string) =>
  // toLowerCase, not toLocaleLowerCase: the result must not depend on the
  // server's locale (Turkish "I" lowercases differently).
  a.trim().toLowerCase() === b.trim().toLowerCase();

export async function listNotes(
  store: NoteStore,
  options: { account?: string; limit: number; cursor?: string },
): Promise<{ notes: NoteSummary[]; nextCursor: string | null }> {
  let position: ListCursor = options.cursor ? decodeCursor(options.cursor) : { kv: null, skip: 0 };
  const notes: NoteSummary[] = [];

  for (let pages = 0; pages < MAX_KV_PAGES_PER_CALL; pages++) {
    const page = await store.kv.list<NoteMetadata>({
      prefix: store.prefix,
      limit: KV_PAGE,
      cursor: position.kv ?? undefined,
    });

    const matches = page.keys
      .filter((k) => k.metadata !== null)
      .map((k) => ({ id: k.name.slice(store.prefix.length), ...(k.metadata as NoteMetadata) }))
      .filter((n) => options.account === undefined || sameAccount(n.account, options.account));

    const remaining = matches.slice(position.skip);
    const room = options.limit - notes.length;
    notes.push(...remaining.slice(0, room));

    // The page had more matches than we had room for: resume inside it.
    if (remaining.length > room) {
      return { notes, nextCursor: encodeCursor({ kv: position.kv, skip: position.skip + room }) };
    }
    if (page.list_complete) return { notes, nextCursor: null };

    position = { kv: page.cursor, skip: 0 };
    if (notes.length === options.limit) break;
  }
  // Stopped at the page cap or exactly at the limit; more keys remain.
  return { notes, nextCursor: encodeCursor(position) };
}
