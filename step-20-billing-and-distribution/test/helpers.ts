import { PRODUCT_DESCRIPTIONS, POLICY_SETS, type PolicySetName, splitIntoPassages } from "../src/policy-data";
import { TEST_EMBEDDING_MODEL, testEmbed, toVectorLiteral } from "../src/embeddings";
import { env, exports } from "cloudflare:workers";
import { neon } from "@neondatabase/serverless";
import { getAuth } from "../src/auth";
import { AUTH_BASE_PATH } from "../src/auth-config";

// Every 2026-07-28 request carries its protocol version, client info and
// capabilities in _meta, because there is no initialize handshake.
export const META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "0" },
  "io.modelcontextprotocol/clientCapabilities": {},
};

export interface ToolResult {
  isError?: boolean;
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
}

export interface RpcResponse {
  id: number;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

// A signed-in test user, with an access token for one company.
export interface Caller {
  userId: string;
  orgId: string;
  email: string;
  token: string;
}

let nextId = 1;
let nextUser = 1;

// Signs a user up through Better Auth (which also creates their personal
// company through our hook), then mints an access token for that company.
export async function newUser(label = "user"): Promise<Caller> {
  const email = `${label}-${nextUser++}-${crypto.randomUUID().slice(0, 8)}@example.com`;
  const { user } = await getAuth().api.signUpEmail({ body: { email, password: "correct-horse-battery", name: label } });
  const membership = await env.AUTH_DB.prepare("SELECT organizationId FROM member WHERE userId = ?")
    .bind(user.id)
    .first<{ organizationId: string }>();
  if (!membership) throw new Error("sign-up did not create a personal company");
  return { userId: user.id, orgId: membership.organizationId, email, token: await mintToken(user.id, membership.organizationId) };
}

// Mints an access token signed with the server's own keys, shaped like the
// ones the OAuth flow issues. Tests use it to skip the browser part of the
// flow; /mcp still checks it exactly like a real one.
export async function mintToken(userId: string, orgId: string | undefined, overrides: Record<string, unknown> = {}): Promise<string> {
  const { token } = await getAuth().api.signJWT({
    body: {
      payload: {
        sub: userId,
        ...(orgId !== undefined && { org_id: orgId }),
        aud: `${env.BETTER_AUTH_URL}/mcp`,
        azp: "vitest-client",
        scope: "openid profile email stock:read stock:write",
        ...overrides,
      },
      overrideOptions: { jwt: { issuer: `${env.BETTER_AUTH_URL}${AUTH_BASE_PATH}`, expirationTime: "15m" } },
    },
  });
  return token;
}

// Adds an existing user to another company, the way an accepted invite does.
export async function addMember(orgId: string, userId: string, role: "admin" | "member"): Promise<void> {
  await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)")
    .bind(crypto.randomUUID(), orgId, userId, role, new Date().toISOString())
    .run();
}

// Sends an MCP request through the Worker's own fetch handler, exactly as a
// client would over HTTP. Pass `token: null` to send no Authorization header.
export async function mcpFetch(token: string | null, method: string, params: Record<string, unknown>, name?: string): Promise<Response> {
  return exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      // In-runtime fetch doesn't add a Host header, and the handler rejects
      // requests without one (DNS-rebinding protection), so set it here.
      Host: "localhost",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": method,
      ...(name !== undefined && { "Mcp-Name": name }),
      ...(token !== null && { Authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params: { ...params, _meta: META } }),
  });
}

// Sends any MCP request and returns the whole JSON-RPC response, so tests
// can check errors as well as results. `name` fills the Mcp-Name header
// (the prompt name for prompts/get, the URI for resources/read).
export async function rpc(caller: Caller, method: string, params: Record<string, unknown> = {}, name?: string): Promise<RpcResponse> {
  const response = await mcpFetch(caller.token, method, params, name);
  if (response.status !== 200) throw new Error(`${response.status}: ${await response.text()}`);
  return (await response.json()) as RpcResponse;
}

export async function callTool(caller: Caller, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const body = await rpc(caller, "tools/call", { name, arguments: args }, name);
  if (!body.result) throw new Error(`JSON-RPC error: ${JSON.stringify(body.error)}`);
  return body.result as unknown as ToolResult;
}

export async function listTools(caller: Caller): Promise<
  { name: string; annotations?: Record<string, boolean>; inputSchema: Record<string, unknown> }[]
> {
  const body = await rpc(caller, "tools/list");
  return (body.result as { tools: Awaited<ReturnType<typeof listTools>> }).tools;
}

// The sales tests seed and clean up with the owner's connection, the way
// the seed script does. The Worker never has it: it connects as the
// stockroom_app connector role through Hyperdrive.
export function ownerSql() {
  return neon(env.OWNER_DATABASE_URL);
}

// Copies the demo sales into a test company, through the same function the
// seed script uses.
export async function seedSales(orgId: string): Promise<number> {
  const [row] = await ownerSql().query("SELECT staging.copy_demo_sales($1) AS orders", [orgId]);
  return Number(row.orders);
}

// Removes every sales row a test company owns.
export async function deleteSales(orgId: string): Promise<void> {
  await ownerSql().query("SELECT staging.delete_company_sales($1)", [orgId]);
}

// Step 7: the dedicated enterprise database, as its owner.
export function enterpriseOwnerSql() {
  return neon(env.ENTERPRISE_OWNER_DATABASE_URL);
}

// Moves a fresh (empty) test company to the enterprise tier and copies the
// demo sales into ITS OWN database, the way the set-tier and seed scripts do.
export async function makeEnterprise(orgId: string, options: { seed?: boolean } = {}): Promise<void> {
  await ownerSql().query("UPDATE tenants SET tier = 'enterprise', db_binding = 'HYPERDRIVE_ENTERPRISE' WHERE org_id = $1", [orgId]);
  if (options.seed !== false) await enterpriseOwnerSql().query("SELECT staging.copy_demo_sales($1)", [orgId]);
}

// Removes a test company's sales from the enterprise database.
export async function deleteEnterpriseSales(orgId: string): Promise<void> {
  await enterpriseOwnerSql().query("SELECT staging.delete_company_sales($1)", [orgId]);
}

// Step 8: loads a company's policies and product descriptions with the TEST
// embedder (the one the Worker uses in tests), as the owner, the way
// `npm run embed` does. `sql` picks the tenant database (shared by default).
type OwnerSql = ReturnType<typeof ownerSql>;

export async function seedPolicies(orgId: string, set: PolicySetName, sql: OwnerSql = ownerSql()): Promise<void> {
  for (const doc of POLICY_SETS[set]) {
    await addPolicyPassages(orgId, doc.id, doc.title, splitIntoPassages(doc).map((p) => ({ line: p.line, content: p.content })), sql);
  }
  for (const [sku, description] of Object.entries(PRODUCT_DESCRIPTIONS)) {
    await sql.query(
      "UPDATE products SET description = $3, description_model = $4, description_embedding = $5::vector WHERE org_id = $1 AND sku = $2",
      [orgId, sku, description, TEST_EMBEDDING_MODEL, toVectorLiteral(testEmbed(description))],
    );
  }
}

// One document with the given passages, e.g. a canary only one company has.
export async function addPolicyPassages(
  orgId: string,
  documentId: string,
  title: string,
  passages: { line: number; content: string }[],
  sql: OwnerSql = ownerSql(),
): Promise<void> {
  await sql.query("INSERT INTO policy_documents (org_id, document_id, title, embedding_model) VALUES ($1, $2, $3, $4)", [
    orgId,
    documentId,
    title,
    TEST_EMBEDDING_MODEL,
  ]);
  for (const p of passages) {
    await sql.query("INSERT INTO policy_passages (org_id, document_id, line, content, embedding) VALUES ($1, $2, $3, $4, $5::vector)", [
      orgId,
      documentId,
      p.line,
      p.content,
      toVectorLiteral(testEmbed(p.content)),
    ]);
  }
}

export async function deletePolicies(orgId: string, sql: OwnerSql = ownerSql()): Promise<void> {
  // Passages go with their documents (ON DELETE CASCADE).
  await sql.query("DELETE FROM policy_documents WHERE org_id = $1", [orgId]);
}

// Step 16: calls a tool that asks for the user's approval, the way a client
// without forms does it: the first call returns a sealed token and the word
// to type, the second sends both back. A tool that refuses before asking
// (wrong role, unknown member) returns its first answer unchanged.
export async function callApproved(caller: Caller, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const first = await callTool(caller, name, args);
  const text = first.content[0]?.text ?? "";
  const token = /confirmation_token: (\S+)/.exec(text)?.[1];
  if (!token) return first;
  const word = /type "([^"]*)"/.exec(text)?.[1];
  return callTool(caller, name, { ...args, confirmation_token: token, confirm_text: word });
}

// Step 20: puts a test company straight on a plan, the way a Stripe webhook
// would leave it (owner connection, test-only).
export async function setPlan(orgId: string, plan: "free" | "pro" | "team", status: "active" | "past_due" | "canceled" = "active"): Promise<void> {
  await ownerSql().query(
    `INSERT INTO company_billing (org_id, plan_id, status) VALUES ($1, $2, $3)
     ON CONFLICT (org_id) DO UPDATE SET plan_id = excluded.plan_id, status = excluded.status, updated_at = now()`,
    [orgId, plan, status],
  );
}
