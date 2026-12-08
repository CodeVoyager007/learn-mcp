**Live MCP URL:** https://learn-mcp-step-01.ayeshamughal2162.workers.dev/mcp

# Step 01 notes

A minimal remote MCP server on Cloudflare Workers with two tools, `greet` and `get_time`. There's no auth yet, so anyone with the URL can call these harmless, read-only tools.

## How it works

- `src/index.ts` creates the handler once with `createMcpHandler(createServer, { route: "/mcp", legacy: "stateless" })` from `agents/mcp/server`, and wraps it in a `fetch` export.
- `src/server.ts` is the factory. The handler calls it on **every request**, and it builds a fresh `McpServer` (MCP SDK v2) and registers the tools. Nothing about a request lives in module scope.
- `src/tools.ts` defines the tools with Zod input and output schemas, read-only annotations, and a recoverable error for an unknown timezone.
- `legacy: "stateless"` lets clients on older protocol versions connect too. Each of their POSTs gets a fresh server and no session.

## Environment

Windows Smart App Control blocks Cloudflare's local runtime (`workerd.exe`), so I run every command in **WSL (Ubuntu, Node 24)** from `/mnt/d/learn-mcp/step-01-hello-world`. `node_modules` holds Linux builds, so npm and Wrangler on the Windows side won't work in this folder. My npm only runs install scripts I've approved, which is why `package.json` has an `allowScripts` entry for `workerd` and `esbuild`.

## Run, test and deploy

All commands run from the step folder inside WSL:

```bash
npm ci               # install the pinned dependencies
npm run typecheck    # wrangler types && tsc (type-check only, Wrangler bundles)
npm run dev          # local server at http://localhost:8787/mcp
npm test             # Vitest inside the Workers runtime
npx wrangler login   # once, with the bootcamp-only Cloudflare account
npm run deploy       # wrangler deploy
```

To inspect locally, run `npx -y @modelcontextprotocol/inspector@2.17.0` in WSL and open the printed URL (keep its token) in the Windows browser. Then connect with **Streamable HTTP** to `http://localhost:8787/mcp`.

If you call `/mcp` with curl, the 2026-07-28 spec needs `Mcp-Method` (plus `Mcp-Name` for `tools/call`) and `MCP-Protocol-Version` headers, and `_meta` with the protocol version, client info and capabilities in `params`. Without them the server answers with error -32020.

## Tests

`test/stateless.test.ts` runs in the Workers runtime through `@cloudflare/vitest-plugin`:

1. `createServer()` must return a new instance on every call.
2. One warm-up `greet` call. The first request loads the Worker, which takes about 6 seconds.
3. 20 concurrent `greet` calls with different names. Each response must carry its own id and its own name, and no other caller's name.

The race alone would still pass with one shared server, because `greet` keeps no per-request data, so test 1 is the check that catches that mistake. A shared server would be a real leak from step 4 on: it would keep the first caller's identity and serve it to every later user and company.

## Checked in clients (2026-11-29)

- **Claude (claude.ai, Free plan):** custom connector with no sign-in. `greet` returned the welcome text. See `claude.png`.
- **ChatGPT (Free plan):** custom MCP server at chatgpt.com/plugins, no authentication. `greet` returned the welcome text. See `chatgpt.png`.

## Reflection

- What I learned: a remote MCP server is a fetch handler plus a server factory, and the factory has to run on every request. Keeping nothing in module scope looked like a detail here, but it is what stops one caller's identity from being served to the next one in a later step.
- What was hard, and how I got past it: Windows Smart App Control blocked `workerd`, so the project would not run on Windows at all. I moved the whole workflow into WSL with Linux `node_modules`, and then had to learn the newer protocol headers before curl could call `/mcp` without error -32020.
- What I will learn next on my own: how sessions and per-user state work, because statelessness is easy now and gets harder once a server has to remember something.
