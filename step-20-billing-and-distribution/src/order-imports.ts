import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { type Approve, approvalFields } from "./approvals";
import { inSpan } from "./observability";
import type { ForTenant } from "./sales-db";
import { type TenantContext, type TenantEnvelope, tenantEnvelope } from "./tenant";
import { databaseError, toolError } from "./tool-result";
import type { PlanId } from "./plans";

// Step 12: bulk order import through a Cloudflare Queue.
//
// A tool call has to answer quickly, and a few hundred orders don't fit in
// one. So bulk_import_orders only checks the CSV, records the import in Neon
// and puts the rows on the learn-mcp-step-20-order-imports queue in batches
// of 50. The Worker's own queue() handler (src/import-consumer.ts) writes the
// orders later. get_import_status reads the progress back.
//
// The CSV passes through the model's context as text, so it stays small:
// at most MAX_ROWS rows and MAX_CSV_CHARS characters.

export const CSV_HEADER = ["customer_id", "sku", "quantity", "ordered_on"] as const;
export const MAX_ROWS = 500;
export const MAX_CSV_CHARS = 40_000;
export const ROWS_PER_MESSAGE = 50;

// One CSV row as it travels: its line number in the file (the header is
// line 1) and its cells, unchecked. The consumer checks each row itself,
// because a message is data that arrives later and must stand on its own.
export interface ImportRow {
  line: number;
  cells: string[];
}

// Every message carries the tenant envelope (company, user, request), and
// the consumer re-checks it before it writes anything.
export interface ImportQueueBody {
  envelope: TenantEnvelope;
  importId: string;
  part: number;
  rows: ImportRow[];
  // Step 20: the plan the import started on (see planStillCovers).
  startedOnPlan?: PlanId;
}

export const ImportQueueBodySchema = z.object({
  envelope: z.object({ orgId: z.string().min(1), userId: z.string().min(1), requestId: z.string().min(1) }),
  importId: z.uuid(),
  part: z.number().int().min(1),
  rows: z
    .array(z.object({ line: z.number().int().min(2), cells: z.array(z.string().max(100)).max(10) }))
    .min(1)
    .max(ROWS_PER_MESSAGE),
  startedOnPlan: z.enum(["free", "pro", "team"]).optional(),
});

// A CSV with no quoted fields: the import format has none (ids, SKUs,
// numbers and dates), so a quote can only be a mistake, and it fails that row.
export function parseImportCsv(text: string): { rows: ImportRow[] } | { error: string } {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  const header = (lines[0] ?? "").split(",").map((h) => h.trim().toLowerCase());
  if (header.join(",") !== CSV_HEADER.join(",")) {
    return { error: `The first line must be exactly: ${CSV_HEADER.join(",")}. It was: ${(lines[0] ?? "").slice(0, 80) || "(empty)"}` };
  }
  const rows: ImportRow[] = [];
  lines.slice(1).forEach((raw, i) => {
    if (raw.trim() === "") return;
    rows.push({ line: i + 2, cells: raw.split(",").map((c) => c.trim().slice(0, 100)).slice(0, 10) });
  });
  if (rows.length === 0) return { error: "The CSV has a header but no order rows." };
  if (rows.length > MAX_ROWS) return { error: `The CSV has ${rows.length} rows; one import takes at most ${MAX_ROWS}. Split it into smaller files.` };
  return { rows };
}

// What one row must hold. The consumer turns a failure into a reason the
// user can act on, e.g. "line 7: quantity must be a whole number from 1".
export const ImportRowSchema = z.object({
  customer_id: z.coerce.number().int().positive(),
  sku: z.string().min(1).max(40).regex(/^[A-Za-z0-9-]+$/),
  quantity: z.coerce.number().int().min(1).max(10_000),
  ordered_on: z.union([z.literal(""), z.iso.date()]),
});

export function checkImportRow(row: ImportRow): { ok: true; value: z.infer<typeof ImportRowSchema> } | { ok: false; reason: string } {
  if (row.cells.length !== CSV_HEADER.length) {
    return { ok: false, reason: `line ${row.line}: expected ${CSV_HEADER.length} values (${CSV_HEADER.join(",")}), found ${row.cells.length}` };
  }
  const parsed = ImportRowSchema.safeParse(Object.fromEntries(CSV_HEADER.map((name, i) => [name, row.cells[i]])));
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "row");
    const hints: Record<string, string> = {
      customer_id: "customer_id must be a customer id number",
      sku: "sku must be letters, digits and dashes, e.g. RICE-5",
      quantity: "quantity must be a whole number from 1 to 10000",
      ordered_on: "ordered_on must be empty or a date like 2026-12-01",
    };
    return { ok: false, reason: `line ${row.line}: ${hints[field] ?? "invalid row"}` };
  }
  if (parsed.data.ordered_on > new Date().toISOString().slice(0, 10)) return { ok: false, reason: `line ${row.line}: ordered_on can't be in the future` };
  return { ok: true, value: parsed.data };
}

// ---- SQL. Every statement names the company as $1 (sales-db checks). ----

const START_IMPORT = `
  INSERT INTO order_imports (org_id, import_id, requested_by, total_rows, batches)
  SELECT $1, $2::uuid, $3, $4, $5
  WHERE NOT EXISTS (SELECT 1 FROM order_imports WHERE org_id = $1 AND import_id = $2::uuid)`;

const STOP_IMPORT = `
  UPDATE order_imports SET status = 'stopped', stop_reason = $3
  WHERE org_id = $1 AND import_id = $2::uuid AND status <> 'stopped'`;

const IMPORT_SUMMARY = `
  SELECT import_id::text AS import_id, status, stop_reason, total_rows, rows_created, rows_failed,
         created_at::text AS created_at, finished_at::text AS finished_at
  FROM order_imports
  WHERE org_id = $1 AND requested_by = $2 AND ($3::uuid IS NULL OR import_id = $3::uuid)
  ORDER BY created_at DESC
  LIMIT 1`;

const IMPORT_FAILURES = `
  SELECT row_no, reason FROM order_import_rows
  WHERE org_id = $1 AND import_id = $2::uuid AND outcome = 'failed'
  ORDER BY row_no
  LIMIT 200`;

export const IMPORT_SQL = { START_IMPORT, STOP_IMPORT, IMPORT_SUMMARY, IMPORT_FAILURES };

const FAILURES_SHOWN = 10;

export function registerImportTools(
  server: McpServer,
  tenant: TenantContext,
  sales: ForTenant,
  queue: Queue<ImportQueueBody>,
  approve?: Approve,
  planOf?: () => Promise<PlanId>,
): void {
  server.registerTool(
    "bulk_import_orders",
    {
      title: "Import orders from CSV",
      description: `Import many orders at once from CSV text, in the background. Admins only. The first line must be exactly "${CSV_HEADER.join(",")}"; each following line is one order with one product: a customer id, a SKU, a quantity and an optional date (YYYY-MM-DD, empty for today). Up to ${MAX_ROWS} rows. Returns an import_id straight away; the orders are written over the next minute or so. Call get_import_status with the import_id to see progress and which lines failed and why. The server asks the user to type the number of rows before anything is queued, because every valid line becomes a real order.`,
      inputSchema: z.strictObject({
        csv: z.string().min(1).max(MAX_CSV_CHARS).describe(`The CSV text, header first, at most ${MAX_CSV_CHARS} characters.`),
        ...approvalFields,
      }),
      outputSchema: z.object({ import_id: z.string(), rows: z.number(), batches: z.number(), status: z.enum(["queued"]) }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input, ctx) => {
      if (tenant.role !== "admin") return toolError("Only a company admin can import orders in bulk. Use create_order or the draft tools for single orders.");
      const parsed = parseImportCsv(input.csv);
      if ("error" in parsed) return toolError(parsed.error);
      if (approve) {
        const count = String(parsed.rows.length);
        const approval = await approve(ctx, {
          tool: "bulk_import_orders",
          args: input,
          word: count,
          summary: `This imports ${count} order(s) from the CSV into the company's sales records. Imported orders can't be removed by this app.`,
        });
        if (!approval.approved) return approval.result;
      }

      const importId = crypto.randomUUID();
      const parts: ImportRow[][] = [];
      for (let i = 0; i < parsed.rows.length; i += ROWS_PER_MESSAGE) parts.push(parsed.rows.slice(i, i + ROWS_PER_MESSAGE));
      try {
        await sales((db) => db.query(START_IMPORT, [importId, tenant.userId, parsed.rows.length, parts.length]), { write: true });
      } catch (error) {
        return databaseError(error);
      }

      const envelope = tenantEnvelope(tenant);
      const startedOnPlan = await planOf?.();
      const messages = parts.map((rows, i) => ({ body: { envelope, importId, part: i + 1, rows, ...(startedOnPlan && { startedOnPlan }) } satisfies ImportQueueBody }));
      try {
        await inSpan("queue.send", { queue: "order-imports", messages: messages.length, request_id: tenant.requestId }, () => queue.sendBatch(messages));
      } catch (error) {
        console.error("import queue send failed", { orgId: tenant.orgId, requestId: tenant.requestId, importId, message: (error as Error)?.message });
        await sales((db) => db.query(STOP_IMPORT, [importId, "The import couldn't be queued. Nothing was imported."]), { write: true }).catch(() => {});
        return toolError("The import couldn't be queued just now, so nothing was imported. Try the same call again in a minute.");
      }
      return {
        content: [
          {
            type: "text" as const,
            text: `Import ${importId} queued: ${parsed.rows.length} row(s) in ${parts.length} batch(es). The orders are written in the background; call get_import_status with this import_id to follow it.`,
          },
        ],
        structuredContent: { import_id: importId, rows: parsed.rows.length, batches: parts.length, status: "queued" as const },
      };
    },
  );

  server.registerTool(
    "get_import_status",
    {
      title: "See how an order import is going",
      description:
        "Show how one of the user's own bulk imports is going: rows created, rows failed with the reasons, and whether it has finished. Leave import_id out for the user's latest import. Failures are summarized: the most common reasons with counts and the first few line numbers.",
      inputSchema: z.strictObject({ import_id: z.string().max(36).refine((s) => z.uuid().safeParse(s).success, { message: "import_id must be the import_id bulk_import_orders returned." }).optional().describe("The import_id bulk_import_orders returned. Leave out for the latest import.") }),
      outputSchema: z.object({
        import_id: z.string(),
        status: z.enum(["queued", "running", "finished", "stopped"]),
        finished: z.boolean(),
        stop_reason: z.string().nullable(),
        total_rows: z.number(),
        rows_created: z.number(),
        rows_failed: z.number(),
        rows_waiting: z.number(),
        failure_reasons: z.array(z.object({ reason: z.string(), count: z.number(), first_lines: z.array(z.number()) })),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input) => {
      let found;
      try {
        found = await sales(async (db) => {
          const [summary] = await db.query<{
            import_id: string;
            status: "queued" | "running" | "finished" | "stopped";
            stop_reason: string | null;
            total_rows: number;
            rows_created: number;
            rows_failed: number;
          }>(IMPORT_SUMMARY, [tenant.userId, input.import_id ?? null]);
          if (!summary) return null;
          const failures = await db.query<{ row_no: number; reason: string }>(IMPORT_FAILURES, [summary.import_id]);
          return { summary, failures };
        });
      } catch (error) {
        return databaseError(error);
      }
      if (!found) {
        return toolError(input.import_id ? "No import of yours has that import_id." : "You haven't started any imports yet. Use bulk_import_orders first.");
      }
      const { summary, failures } = found;
      // Group by the reason without its "line N: " prefix.
      const groups = new Map<string, number[]>();
      for (const f of failures) {
        const reason = f.reason.replace(/^line \d+: /, "");
        groups.set(reason, [...(groups.get(reason) ?? []), f.row_no]);
      }
      const failure_reasons = [...groups.entries()]
        .sort((a, b) => b[1].length - a[1].length)
        .slice(0, FAILURES_SHOWN)
        .map(([reason, lines]) => ({ reason, count: lines.length, first_lines: lines.slice(0, 5) }));
      const done = summary.rows_created + summary.rows_failed;
      const finished = done >= summary.total_rows;
      const result = {
        import_id: summary.import_id,
        status: summary.status,
        finished,
        stop_reason: summary.stop_reason,
        total_rows: summary.total_rows,
        rows_created: summary.rows_created,
        rows_failed: summary.rows_failed,
        rows_waiting: Math.max(0, summary.total_rows - done),
        failure_reasons,
      };
      const state = finished ? "finished" : `still running, ${result.rows_waiting} row(s) waiting`;
      const stopped = summary.stop_reason ? ` Stopped: ${summary.stop_reason}` : "";
      const text = `Import ${summary.import_id} is ${state}: ${summary.rows_created} created, ${summary.rows_failed} failed of ${summary.total_rows}.${stopped}${failure_reasons.length ? `\nFailures: ${JSON.stringify(failure_reasons)}` : ""}`;
      return { content: [{ type: "text" as const, text }], structuredContent: result };
    },
  );
}
