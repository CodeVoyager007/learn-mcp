import { companyDatabase, TenantGone } from "./background-tenant";
import { companyEventsFor } from "./company-events";
import { type EventName, type Occurrence, toOccurrence } from "./events";
import type { TenantEnvelope } from "./tenant";
import { inSpan } from "./observability";

// Step 15: publishing the outbox.
//
// After a write commits, the tool sends a small "publish" message for its
// company to the learn-mcp-step-19-events queue and returns at once. This
// consumer reads the company's unpublished outbox rows and hands them to
// the company's CompanyEvents object, which sends them to webhook
// subscribers. Rows are marked published only when every send worked; a
// failed send retries the message later, and the object skips the sends
// that already worked, so nobody gets a copy.
//
// If the publish message itself is lost, nothing is lost: the rows stay
// unpublished in Neon, the next write in that company publishes them, and
// poll clients and list_recent_events read the outbox directly.

export interface PublishMessage {
  envelope: TenantEnvelope;
}

const UNPUBLISHED = `
  SELECT position::text AS position, event_id::text AS event_id, name, payload,
         to_char(happened_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS happened_at
  FROM event_outbox
  WHERE org_id = $1 AND published_at IS NULL
  ORDER BY event_outbox.position
  LIMIT 100`;

const MARK_PUBLISHED = "UPDATE event_outbox SET published_at = now() WHERE org_id = $1 AND position = ANY($2::bigint[]) AND published_at IS NULL";

export const PUBLISH_SQL = { UNPUBLISHED, MARK_PUBLISHED };

export async function nudgeEvents(queue: Queue<PublishMessage>, envelope: TenantEnvelope): Promise<void> {
  try {
    await inSpan("queue.send", { queue: "events", request_id: envelope.requestId }, () => queue.send({ envelope }));
  } catch (error) {
    // The write already committed and its events are safe in the outbox.
    console.error("event publish nudge failed", { orgId: envelope.orgId, requestId: envelope.requestId, message: (error as Error)?.message });
  }
}

export async function handleEventsQueue(batch: MessageBatch<unknown>, env: Env): Promise<void> {
  const deadLetter = batch.queue.endsWith("-dlq");
  const done = new Set<string>();
  for (const delivery of batch.messages) {
    const body = delivery.body as Partial<PublishMessage> | null;
    const envelope = body?.envelope;
    if (!envelope || typeof envelope.orgId !== "string" || typeof envelope.userId !== "string" || typeof envelope.requestId !== "string") {
      delivery.ack();
      continue;
    }
    // One publish per company per batch is enough: it takes all its rows.
    if (done.has(envelope.orgId)) {
      delivery.ack();
      continue;
    }
    try {
      const outcome = await publishCompany(env, envelope, deadLetter);
      done.add(envelope.orgId);
      if (outcome === "retry") delivery.retry({ delaySeconds: Math.min(300, 15 * delivery.attempts) });
      else delivery.ack();
    } catch (error) {
      if (error instanceof TenantGone) delivery.ack();
      else delivery.retry({ delaySeconds: Math.min(300, 15 * delivery.attempts) });
    }
  }
}

// Step 16: publishing has no person behind it. The order's writer started
// it, but the job doesn't act as them: it opens the company's database as
// this service identity, and all it can do is read the outbox, mark rows
// sent and hand them to CompanyEvents, which checks each subscriber's own
// membership before every delivery.
export const EVENTS_PUBLISHER = "service:events-publisher";

export async function publishCompany(env: Env, envelope: TenantEnvelope, giveUp = false): Promise<"done" | "retry"> {
  const sales = await companyDatabase(env, { ...envelope, userId: EVENTS_PUBLISHER });
  const rows = await sales((db) => db.query<{ position: string; event_id: string; name: EventName; payload: Record<string, unknown>; happened_at: string }>(UNPUBLISHED));
  if (rows.length === 0) return "done";
  const events: Occurrence[] = rows.map(toOccurrence);
  // From the dead-letter queue: stop trying to send, so the rows don't wait
  // forever. They stay readable by polling and list_recent_events.
  const report = giveUp ? { failed: 0 } : await companyEventsFor(env.COMPANY_EVENTS, envelope.orgId).deliver(envelope.orgId, events);
  if (report.failed > 0) return "retry";
  await sales((db) => db.query(MARK_PUBLISHED, [rows.map((r) => r.position)]), { write: true });
  return "done";
}
