import { DurableObject } from "cloudflare:workers";
import { type TenantContext, tenantObjectName } from "./tenant";

// UserState, one Durable Object per signed-in user in one company: their
// purchase-order draft, their write limit and their one-time approvals.
//
// Why a Durable Object: every request for one name reaches the same object,
// and the object runs one request at a time. So a draft built over several
// tool calls, and a count of write calls, are exact: two parallel calls
// can't both read the same old count. KV can be a minute out of date, and
// Neon is the wrong place for short-lived drafts and counters.
//
// The /mcp handler stays stateless (createMcpHandler, a new McpServer per
// request). This object holds APPLICATION state behind the verified user,
// not an MCP session: there is no session to keep.
//
// Storage is the object's own SQLite database. `sql.exec` is synchronous, so
// a method that reads and then writes, with no `await` between, can never be
// interleaved with another call to the same object.

export const DRAFT_MAX_LINES = 20;
export const LINE_MAX_QUANTITY = 10_000;
export const WRITE_LIMIT = 20;
export const WRITE_WINDOW_MS = 60_000;
export const DRAFT_IDLE_MS = 3 * 24 * 60 * 60 * 1000;

export interface DraftItem {
  sku: string;
  quantity: number; // units, 1 to LINE_MAX_QUANTITY
}

export interface Draft {
  // A new id each time a draft starts; submit_po_draft stores it with the order.
  draft_id: string;
  supplier_id: number | null;
  lines: DraftItem[]; // in the order they were first added
  updated_at: string;
}

export type WriteVerdict = { allowed: true; remaining: number } | { allowed: false; retryAfterSeconds: number; limit: number };

export type DraftChange = { ok: true; draft: Draft } | { ok: false; error: string };

export class UserState extends DurableObject<Env> {
  private readonly sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    // Runs before any request reaches the object, and is cheap when the
    // tables already exist.
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS draft (
        id          INTEGER PRIMARY KEY CHECK (id = 1),
        draft_id    TEXT NOT NULL,
        supplier_id INTEGER,
        updated_at  INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS draft_line (
        sku      TEXT PRIMARY KEY,
        quantity INTEGER NOT NULL CHECK (quantity > 0),
        position INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS write_call (at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS used_approval (
        nonce      TEXT PRIMARY KEY,
        expires_at INTEGER NOT NULL
      );
    `);
  }

  // ---- The purchase-order draft ----

  viewDraft(): Draft | null {
    const head = this.sql.exec<{ draft_id: string; supplier_id: number | null; updated_at: number }>(
      "SELECT draft_id, supplier_id, updated_at FROM draft WHERE id = 1",
    ).toArray()[0];
    if (!head) return null;
    const lines = this.sql.exec<{ sku: string; quantity: number }>("SELECT sku, quantity FROM draft_line ORDER BY position").toArray();
    return { draft_id: head.draft_id, supplier_id: head.supplier_id, lines, updated_at: new Date(head.updated_at).toISOString() };
  }

  // Adds lines to the draft (creating it if there is none). A SKU already in
  // the draft gets the new quantity added, unless `replace` is set, which
  // sets it instead (and a quantity of 0 removes the line). The caller has
  // already checked that the supplier and SKUs exist in the company.
  async addToDraft(change: { supplier_id?: number; items: DraftItem[]; replace?: boolean }): Promise<DraftChange> {
    const at = Date.now();
    const current = this.viewDraft();
    const lines = new Map((current?.lines ?? []).map((l) => [l.sku, l.quantity]));
    for (const item of change.items) {
      const next = change.replace ? item.quantity : (lines.get(item.sku) ?? 0) + item.quantity;
      if (next <= 0) lines.delete(item.sku);
      else lines.set(item.sku, next);
    }
    for (const [sku, quantity] of lines) {
      if (quantity > LINE_MAX_QUANTITY) return { ok: false, error: `${sku} would have ${quantity} units; one line can hold at most ${LINE_MAX_QUANTITY}.` };
    }
    if (lines.size > DRAFT_MAX_LINES) return { ok: false, error: `A draft can hold at most ${DRAFT_MAX_LINES} products. Submit or clear this one first.` };

    // All of this is synchronous, so the draft is rewritten in one go.
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(
        "INSERT INTO draft (id, draft_id, supplier_id, updated_at) VALUES (1, ?, ?, ?) " +
          "ON CONFLICT (id) DO UPDATE SET supplier_id = excluded.supplier_id, updated_at = excluded.updated_at",
        current?.draft_id ?? crypto.randomUUID(),
        change.supplier_id ?? current?.supplier_id ?? null,
        at,
      );
      this.sql.exec("DELETE FROM draft_line");
      let position = 0;
      for (const [sku, quantity] of lines) this.sql.exec("INSERT INTO draft_line (sku, quantity, position) VALUES (?, ?, ?)", sku, quantity, position++);
    });
    await this.ctx.storage.setAlarm(at + DRAFT_IDLE_MS);
    return { ok: true, draft: this.viewDraft()! };
  }

  // Clears the draft. With `onlyDraftId`, only if it is still that draft, so
  // submit_po_draft never wipes a newer draft the user started meanwhile.
  clearDraft(onlyDraftId?: string): boolean {
    const current = this.viewDraft();
    if (!current) return false;
    if (onlyDraftId !== undefined && current.draft_id !== onlyDraftId) return false;
    this.ctx.storage.transactionSync(() => {
      this.sql.exec("DELETE FROM draft_line");
      this.sql.exec("DELETE FROM draft");
    });
    return true;
  }

  // ---- The per-user write limit ----

  // A sliding window: at most WRITE_LIMIT write calls in any WRITE_WINDOW_MS.
  // Counting and recording happen in one synchronous step, so of N truly
  // simultaneous calls exactly WRITE_LIMIT get through.
  checkWrite(limit: number = WRITE_LIMIT, windowMs: number = WRITE_WINDOW_MS): WriteVerdict {
    const at = Date.now();
    this.sql.exec("DELETE FROM write_call WHERE at <= ?", at - windowMs);
    const calls = this.sql.exec<{ at: number }>("SELECT at FROM write_call ORDER BY at").toArray();
    if (calls.length >= limit) {
      const freesAt = calls[calls.length - limit].at + windowMs;
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((freesAt - at) / 1000)), limit };
    }
    this.sql.exec("INSERT INTO write_call (at) VALUES (?)", at);
    return { allowed: true, remaining: limit - calls.length - 1 };
  }

  // ---- Step 16: one-time approvals ----

  // A sealed confirmation carries a random nonce. The first time it is used
  // this records the nonce and returns true; any later use, even inside the
  // expiry window and with a valid seal, returns false. Synchronous, so two
  // parallel retries with the same approval can't both get through.
  useApproval(nonce: string, expiresAtMs: number): boolean {
    this.sql.exec("DELETE FROM used_approval WHERE expires_at <= ?", Date.now());
    const seen = this.sql.exec("SELECT 1 FROM used_approval WHERE nonce = ?", nonce).toArray().length > 0;
    if (seen) return false;
    this.sql.exec("INSERT INTO used_approval (nonce, expires_at) VALUES (?, ?)", nonce, expiresAtMs);
    return true;
  }

  // ---- Clean-up ----

  // Fires about three days after the draft was last changed. A draft touched since
  // then gets a fresh alarm instead. When no request arrives, the object is
  // evicted from memory and costs nothing; its storage waits until the next
  // call (or this alarm) wakes it.
  override async alarm(): Promise<void> {
    const head = this.sql.exec<{ updated_at: number }>("SELECT updated_at FROM draft WHERE id = 1").toArray()[0];
    this.sql.exec("DELETE FROM write_call WHERE at <= ?", Date.now() - WRITE_WINDOW_MS);
    this.sql.exec("DELETE FROM used_approval WHERE expires_at <= ?", Date.now());
    if (!head) return;
    const expires = head.updated_at + DRAFT_IDLE_MS;
    if (expires <= Date.now()) this.clearDraft();
    else await this.ctx.storage.setAlarm(expires);
  }
}

// The one way tools reach a user's object. The name comes from the verified
// company and user (step 7's helper), never from tool input, so a user can
// only ever reach their own object, and the same user in two companies has
// two separate objects.
export function userStateFor(namespace: DurableObjectNamespace<UserState>, tenant: Pick<TenantContext, "orgId" | "userId">): DurableObjectStub<UserState> {
  return namespace.get(namespace.idFromName(tenantObjectName(tenant)));
}
