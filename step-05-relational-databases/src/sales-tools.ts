import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { COMPARISON_NAMES, compareDesigns } from "./compare-designs";
import type { Row, SalesDb } from "./sales-db";
import { QUESTION_NAMES, QUESTIONS } from "./sales-questions";
import { toolError } from "./tool-result";

// Three read-only tools over the company's sales database. Each one runs SQL
// that we wrote, through the caller's SalesDb, which fixes the company to the
// verified tenant and runs every query in a READ ONLY transaction. None of
// them accepts SQL, a table name, or a company id from the model.

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

// The five tables of the 3NF design, in the order a person would explain them.
const TABLES = ["customers", "categories", "products", "orders", "order_items"] as const;

const TABLE_PURPOSE: Record<(typeof TABLES)[number], string> = {
  customers: "One row per customer: name, email (unique per company) and current city.",
  categories: "One row per product category, with its sales-tax rate.",
  products: "The catalog: one row per product (SKU), its category and today's list price.",
  orders: "One row per order: which customer, and on what date.",
  order_items:
    "One row per product on an order: quantity, and unit_price, the price it SOLD at. unit_price is a copy on purpose: it must not change when the catalog price does.",
};

const LIMIT_MAX = 50;
const isoDate = z.iso.date();

function describeError(error: unknown) {
  // The details go to the Worker's logs, not to the model: they can include
  // the database host. The model gets a short, recoverable message.
  console.error("sales database error", error instanceof Error ? error.message : error);
  return toolError("The sales database didn't answer just now. Try the same call again in a moment.");
}

export function registerSalesTools(server: McpServer, db: SalesDb): void {
  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "Describe the company's sales database: each table, what it is for, its columns and types, its primary, foreign and unique keys and CHECK constraints, and how many rows this company has in it. Use it when the user asks how the data is organized, what a table or column means, or how tables relate. Takes no input.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        tables: z.array(
          z.object({
            name: z.string(),
            purpose: z.string(),
            rows: z.number().describe("Rows this company has in the table."),
            columns: z.array(z.object({ name: z.string(), type: z.string(), nullable: z.boolean() })),
            constraints: z.array(z.object({ kind: z.string(), definition: z.string() })),
          }),
        ),
      }),
      annotations: READ_ONLY,
    },
    async () => {
      try {
        const columns = await db.catalog(
          `SELECT table_name, column_name, data_type, is_nullable = 'YES' AS nullable
           FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = ANY($1::text[])
           ORDER BY table_name, ordinal_position`,
          [TABLES],
        );
        const constraints = await db.catalog(
          `SELECT rel.relname AS table_name, con.contype AS kind, pg_get_constraintdef(con.oid) AS definition
           FROM pg_catalog.pg_constraint AS con
           JOIN pg_catalog.pg_class AS rel ON rel.oid = con.conrelid
           JOIN pg_catalog.pg_namespace AS ns ON ns.oid = rel.relnamespace
           WHERE ns.nspname = 'public' AND rel.relname = ANY($1::text[])
           ORDER BY rel.relname, con.contype, con.conname`,
          [TABLES],
        );
        const [counts] = await db.query(
          `SELECT (SELECT count(*) FROM customers WHERE org_id = $1)::int AS customers,
                  (SELECT count(*) FROM categories WHERE org_id = $1)::int AS categories,
                  (SELECT count(*) FROM products WHERE org_id = $1)::int AS products,
                  (SELECT count(*) FROM orders WHERE org_id = $1)::int AS orders,
                  (SELECT count(*) FROM order_items WHERE org_id = $1)::int AS order_items`,
        );
        const KIND: Record<string, string> = { p: "primary key", f: "foreign key", u: "unique", c: "check" };
        const tables = TABLES.map((name) => ({
          name,
          purpose: TABLE_PURPOSE[name],
          rows: Number(counts?.[name] ?? 0),
          columns: columns
            .filter((c) => c.table_name === name)
            .map((c) => ({ name: String(c.column_name), type: String(c.data_type), nullable: Boolean(c.nullable) })),
          constraints: constraints
            .filter((c) => c.table_name === name)
            // NOT NULL checks are already shown per column.
            .filter((c) => !/^CHECK \(\(?\w+ IS NOT NULL/.test(String(c.definition)))
            .map((c) => ({ kind: KIND[String(c.kind)] ?? String(c.kind), definition: String(c.definition) })),
        }));
        const text = [
          "The sales data is in third normal form (3NF): five tables, each fact stored once. Every table's keys include org_id, the company, so rows can only point at rows of the same company.",
          ...tables.map((t) => `- ${t.name} (${t.rows} rows): ${t.purpose}`),
        ].join("\n");
        return { content: [{ type: "text", text }], structuredContent: { tables } };
      } catch (error) {
        return describeError(error);
      }
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a sales question",
      description: [
        "Answer one of ten fixed business questions from the company's sales data. Pick the question that matches what the user asked:",
        ...QUESTION_NAMES.map((name) => `- ${name}: ${QUESTIONS[name].summary}`),
        "Revenue is in PKR and uses the price each line sold at. Dates are YYYY-MM-DD; leave start_date and end_date out for all time. For \"last month\" or a quarter, work out the dates first (call monthly_revenue first to see which months have data; the demo data runs from December 2025 to November 2026). If no question fits, say so rather than stretching one.",
      ].join("\n"),
      inputSchema: z
        .object({
          question: z.enum(QUESTION_NAMES).describe("Which business question to answer."),
          start_date: isoDate.optional().describe("First day to include, YYYY-MM-DD. Leave out for no lower bound."),
          end_date: isoDate
            .optional()
            .describe("Last day to include, YYYY-MM-DD. Leave out for no upper bound. For lapsed_customers it is the 'as of' day."),
          limit: z
            .number()
            .int()
            .min(1)
            .max(LIMIT_MAX)
            .default(10)
            .describe(`For ranked lists, how many rows to return, 1 to ${LIMIT_MAX}. Defaults to 10.`),
        })
        .refine((i) => !i.start_date || !i.end_date || i.start_date <= i.end_date, {
          message: "start_date must be on or before end_date",
        }),
      outputSchema: z.object({
        question: z.enum(QUESTION_NAMES),
        period: z.object({ start_date: z.string().nullable(), end_date: z.string().nullable() }),
        rows: z.array(z.record(z.string(), z.unknown())),
      }),
      annotations: READ_ONLY,
    },
    async (input) => {
      const question = QUESTIONS[input.question];
      let rows: Row[];
      try {
        rows = await db.query(question.sql, question.args(input));
      } catch (error) {
        return describeError(error);
      }
      const period = { start_date: input.start_date ?? null, end_date: input.end_date ?? null };
      const when =
        period.start_date || period.end_date ? ` from ${period.start_date ?? "the start"} to ${period.end_date ?? "today"}` : " for all time";
      const text =
        rows.length === 0
          ? `${input.question}${when}: no matching sales. The company may have no data for this period.`
          : // The rows go in the text too: some clients (Claude among them)
            // show the model only the text, not structuredContent. At most 50
            // short rows, so it stays small.
            `${input.question}${when}: ${rows.length} row(s). ${question.summary}\n${JSON.stringify(rows)}`;
      return { content: [{ type: "text", text }], structuredContent: { question: input.question, period, rows } };
    },
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare the spreadsheet with the normalized design",
      description: [
        "Run the same check against the original flat sales spreadsheet and against the normalized (3NF) tables, and list the anomalies the spreadsheet causes in this company's data. Use it when the user asks why the old spreadsheet gave inconsistent answers, or why normalization matters. Comparisons:",
        "- customer_cities: customers with more than one city in the spreadsheet (update anomaly).",
        "- customer_names: one customer spelled several ways, so name counts are wrong.",
        "- product_names: one SKU with several names, and cells holding two products (1NF).",
        "- category_tax_rates: a category with more than one tax rate (3NF, transitive dependency).",
        "- total_revenue: revenue the spreadsheet can't sum because cells hold two values.",
      ].join("\n"),
      inputSchema: z.object({
        comparison: z.enum(COMPARISON_NAMES).describe("Which check to run on both designs."),
      }),
      outputSchema: z.object({
        comparison: z.enum(COMPARISON_NAMES),
        flat: z.array(z.record(z.string(), z.unknown())),
        normalized: z.array(z.record(z.string(), z.unknown())),
        anomalies: z.array(z.string()),
        explanation: z.string(),
      }),
      annotations: READ_ONLY,
    },
    async ({ comparison }) => {
      try {
        const result = await compareDesigns(db, comparison);
        const found = result.anomalies.length === 0 ? "No anomalies found." : result.anomalies.join(" ");
        return { content: [{ type: "text", text: `${comparison}: ${found} ${result.explanation}` }], structuredContent: { ...result } };
      } catch (error) {
        return describeError(error);
      }
    },
  );
}
