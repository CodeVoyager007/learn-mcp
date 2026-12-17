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

// The tests seed and clean up with the owner's connection, the way the seed
// script does. The Worker never has it: it connects as the stockroom_app
// connector role through Hyperdrive.
export function ownerSql() {
  return neon(env.OWNER_DATABASE_URL);
}

// The demo inventory (3 suppliers, 12 products, opening stock, sales, PO-0001
// received and PO-0002 awaiting approval), through the seed script's function.
export async function seedInventory(orgId: string, userId = "seed-user"): Promise<void> {
  await ownerSql().query("SELECT demo.seed_company($1, $2)", [orgId, userId]);
}

export async function clearInventory(orgId: string): Promise<void> {
  await ownerSql().query("SELECT demo.clear_company($1)", [orgId]);
}

// A product's stock on hand, read as the owner (for checking tool results).
export async function onHandOf(orgId: string, sku: string): Promise<number> {
  const [row] = await ownerSql().query(
    "SELECT coalesce(sum(m.change), 0)::int AS qty FROM products p LEFT JOIN stock_movements m ON m.org_id = p.org_id AND m.product_id = p.product_id WHERE p.org_id = $1 AND p.sku = $2",
    [orgId, sku],
  );
  return Number(row.qty);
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
