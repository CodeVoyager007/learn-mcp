// Step 17, CI only: a small stand-in for Neon's HTTP query endpoint.
//
// The tests reach the database two ways. The Worker uses Hyperdrive, which
// the Vitest plugin points at a plain Postgres URL. The test helpers use the
// owner role through @neondatabase/serverless, which speaks HTTP to Neon.
// In CI there is no Neon, so this server answers those HTTP queries from the
// Postgres service container. It is never deployed and holds no secrets:
// the connection string arrives with each request, as Neon's protocol sends it.
//
// Usage: node test/ci/neon-http-standin.mjs   (listens on 127.0.0.1:4444)
import { createServer } from "node:http";
import pg from "pg";

const PORT = Number(process.env.NEON_STANDIN_PORT ?? 4444);
// Every value comes back as text, the way Neon's HTTP API returns it; the
// driver parses types itself.
const asText = { getTypeParser: () => (value) => value };

async function runOne(client, { query, params }) {
  const out = await client.query({ text: query, values: params ?? [], rowMode: "array", types: asText });
  return {
    command: out.command,
    rowCount: out.rowCount,
    rows: out.rows,
    fields: out.fields.map(({ name, dataTypeID }) => ({ name, dataTypeID })),
    rowAsArray: true,
  };
}

createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const target = String(request.headers["neon-connection-string"] ?? "").split("?")[0];
  const client = new pg.Client({ connectionString: target });
  try {
    await client.connect();
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    let answer;
    if (Array.isArray(body.queries)) {
      // A batch runs in one transaction, as on Neon.
      await client.query("BEGIN");
      const results = [];
      for (const item of body.queries) results.push(await runOne(client, item));
      await client.query("COMMIT");
      answer = { results };
    } else {
      answer = await runOne(client, body);
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(answer));
  } catch (error) {
    response.writeHead(400, { "content-type": "application/json" });
    response.end(JSON.stringify({ message: error.message, code: error.code, severity: error.severity }));
  } finally {
    await client.end().catch(() => {});
  }
}).listen(PORT, "127.0.0.1", () => console.log(`neon stand-in on 127.0.0.1:${PORT}`));
