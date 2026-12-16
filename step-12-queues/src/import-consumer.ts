import { findMembership } from "./memberships";
import { checkImportRow, type ImportQueueBody, ImportQueueBodySchema, IMPORT_SQL } from "./order-imports";
import { OrderInputError, saveOrder } from "./order-tools";
import type { ForTenant, SalesDb } from "./sales-db";
import type { TenantContext } from "./tenant";
import { readTenantRecord } from "./tenant-registry";
import { routeTenant, TenantRoutingError } from "./tenant-router";

// Step 12: the queue consumer for bulk imports, in the same Worker as /mcp.
//
// Queues deliver at least once, so any message may arrive twice. Each CSV
// row's order and its order_import_rows record are written in ONE
// transaction, and a row that already has a record is skipped. A retried
// message therefore never creates a duplicate order.
//
// What retries and what doesn't:
// - A database or sign-in-database error is probably temporary: the
//   message is retried (and goes to the dead-letter queue after the last
//   try).
// - A bad row (unknown customer, unknown SKU, a typo) will never get
//   better: it is recorded as failed with a reason, and not retried.
// - A user who is no longer an admin of the company stops the import:
//   every row not yet written is recorded as failed with the reason.

const ROW_DONE = `
  SELECT row_no FROM order_import_rows
  WHERE org_id = $1 AND import_id = $2::uuid AND row_no = ANY($3::int[])`;

// Only writes a row for an import that exists in THIS company, which also
// stops a message from pointing an import id at another company.
const RECORD_ROW = `
  INSERT INTO order_import_rows (org_id, import_id, row_no, outcome, order_id, reason)
  SELECT $1, $2::uuid, $3, $4, $5, $6
  FROM order_imports WHERE org_id = $1 AND import_id = $2::uuid
  ON CONFLICT DO NOTHING`;

const IMPORT_FOR_MESSAGE = `
  SELECT status, stop_reason FROM order_imports
  WHERE org_id = $1 AND import_id = $2::uuid AND requested_by = $3`;

const REFRESH_COUNTS = `
  UPDATE order_imports AS i SET
    rows_created = c.created,
    rows_failed = c.failed,
    status = CASE WHEN i.status = 'stopped' THEN 'stopped'
                  WHEN c.created + c.failed >= i.total_rows THEN 'finished'
                  ELSE 'running' END,
    finished_at = CASE WHEN c.created + c.failed >= i.total_rows THEN coalesce(i.finished_at, now()) END
  FROM (SELECT count(*) FILTER (WHERE outcome = 'created')::int AS created,
               count(*) FILTER (WHERE outcome = 'failed')::int AS failed
        FROM order_import_rows WHERE org_id = $1 AND import_id = $2::uuid) AS c
  WHERE i.org_id = $1 AND i.import_id = $2::uuid`;

export const CONSUMER_SQL = { ROW_DONE, RECORD_ROW, IMPORT_FOR_MESSAGE, REFRESH_COUNTS };

// Thrown when the message can't be processed and never will be (the company
// is gone, or the import isn't this company's). Acknowledged, not retried.
class DropMessage extends Error {}

export function isDeadLetterQueue(queueName: string): boolean {
  return queueName.endsWith("-dlq");
}

export async function handleImportQueue(batch: MessageBatch<unknown>, env: Env): Promise<void> {
  const deadLetter = isDeadLetterQueue(batch.queue);
  // One message at a time, so a slow company never holds another's
  // connection, and each message is acknowledged or retried on its own.
  for (const delivery of batch.messages) {
    const parsed = ImportQueueBodySchema.safeParse(delivery.body);
    if (!parsed.success) {
      console.error("import message dropped: wrong shape", { queue: batch.queue, id: delivery.id });
      delivery.ack();
      continue;
    }
    const body = parsed.data as ImportQueueBody;
    const log = { queue: batch.queue, orgId: body.envelope.orgId, requestId: body.envelope.requestId, importId: body.importId, part: body.part };
    try {
      if (deadLetter) await failLeftoverRows(env, body, `This batch could not be written after ${delivery.attempts} tries and was set aside. Import these lines again.`);
      else await importPart(env, body);
      delivery.ack();
    } catch (error) {
      if (error instanceof DropMessage) {
        console.error("import message dropped", { ...log, reason: error.message });
        delivery.ack();
      } else {
        console.error("import message will be retried", { ...log, attempts: delivery.attempts, code: (error as { code?: string })?.code });
        delivery.retry({ delaySeconds: Math.min(60, 5 * delivery.attempts) });
      }
    }
  }
}

// The company's own database, from the tenants registry, whoever the user is
// now. The role here is a placeholder: authority is checked separately.
async function companyDatabase(env: Env, msg: ImportQueueBody): Promise<ForTenant> {
  const record = await readTenantRecord(env.HYPERDRIVE.connectionString, msg.envelope.orgId);
  if (!record) throw new DropMessage("the company has no tenants row");
  const tenant: TenantContext = { ...msg.envelope, role: "member", tier: record.tier, dbBinding: record.dbBinding };
  try {
    return routeTenant(env, tenant);
  } catch (error) {
    if (error instanceof TenantRoutingError) throw new DropMessage(error.message);
    throw error;
  }
}

// Right before writing: is the user who started the import STILL an admin
// of that company? Read from D1 now, never from the message.
async function authorityProblem(env: Env, msg: ImportQueueBody): Promise<string | null> {
  const membership = await findMembership(env.AUTH_DB, msg.envelope.userId, msg.envelope.orgId);
  if (!membership) return "the user who started it is no longer a member of the company";
  const roles = membership.role.split(",").map((r) => r.trim());
  if (!roles.includes("admin")) return "the user who started it is no longer an admin of the company";
  return null;
}

async function importPart(env: Env, msg: ImportQueueBody): Promise<void> {
  const sales = await companyDatabase(env, msg);
  const problem = await authorityProblem(env, msg);
  await sales(
    async (db) => {
      const [current] = await db.query<{ status: string; stop_reason: string | null }>(IMPORT_FOR_MESSAGE, [msg.importId, msg.envelope.userId]);
      if (!current) throw new DropMessage("no such import for this company and user");

      if (problem) await db.query(IMPORT_SQL.STOP_IMPORT, [msg.importId, `Import stopped because ${problem}.`]);
      const stopped = problem ? `Import stopped because ${problem}.` : current.status === "stopped" ? (current.stop_reason ?? "Import stopped.") : null;

      const done = new Set((await db.query<{ row_no: number }>(ROW_DONE, [msg.importId, msg.rows.map((r) => r.line)])).map((r) => r.row_no));
      for (const row of msg.rows) {
        if (done.has(row.line)) continue;
        if (stopped) {
          await record(db, msg.importId, row.line, null, `line ${row.line}: not imported. ${stopped}`);
          continue;
        }
        const checked = checkImportRow(row);
        if (!checked.ok) {
          await record(db, msg.importId, row.line, null, checked.reason);
          continue;
        }
        const { customer_id, sku, quantity, ordered_on } = checked.value;
        try {
          const order = await saveOrder(db, { customer_id, items: [{ sku, quantity }], ordered_on: ordered_on || undefined });
          await record(db, msg.importId, row.line, order.order_id, null);
        } catch (error) {
          // Thrown before any write, so the transaction is still good.
          if (!(error instanceof OrderInputError)) throw error;
          await record(db, msg.importId, row.line, null, `line ${row.line}: ${error.message.replace(/ Use .*$/, "")}`);
        }
      }
      await db.query(REFRESH_COUNTS, [msg.importId]);
    },
    { write: true },
  );
}

// The dead-letter consumer: the message ran out of retries. Record its rows
// that never got an outcome as failed, so the import still finishes instead
// of waiting forever. This writes only failure records, never orders.
async function failLeftoverRows(env: Env, msg: ImportQueueBody, reason: string): Promise<void> {
  const sales = await companyDatabase(env, msg);
  await sales(
    async (db) => {
      const [current] = await db.query(IMPORT_FOR_MESSAGE, [msg.importId, msg.envelope.userId]);
      if (!current) throw new DropMessage("no such import for this company and user");
      const done = new Set((await db.query<{ row_no: number }>(ROW_DONE, [msg.importId, msg.rows.map((r) => r.line)])).map((r) => r.row_no));
      for (const row of msg.rows) {
        if (!done.has(row.line)) await record(db, msg.importId, row.line, null, `line ${row.line}: ${reason}`);
      }
      await db.query(REFRESH_COUNTS, [msg.importId]);
    },
    { write: true },
  );
}

async function record(db: SalesDb, importId: string, line: number, orderId: number | null, reason: string | null): Promise<void> {
  await db.query(RECORD_ROW, [importId, line, orderId === null ? "failed" : "created", orderId, reason === null ? null : reason.slice(0, 300)]);
}
