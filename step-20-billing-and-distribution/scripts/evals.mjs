// Step 17: `npm run evals`. Two automated checks of tool choice, against your
// deployed STAGING server (never production data you care about).
//
// Part 1, choice only: reads the tool definitions from the server's
// tools/list, sends each of the 30 prompts in evals/tool-choice.json to the
// Claude API with those definitions, and records which tool and arguments the
// model picks. Nothing runs: the model's tool call is only read.
//
// Part 2, live read-only run: a few read-only prompts with the server attached
// through the MCP connector, so Claude really calls the tools. The connector
// returns no widgets, so widgets are checked in the manual pass
// (evals/manual-pass.md). Write tools are never sent here.
//
// Needs in .dev.vars (or the environment):
//   EVAL_MCP_URL    https://learn-mcp-step-20.<subdomain>.workers.dev/mcp
//   EVAL_MCP_TOKEN  an access token for a test account on that server (see NOTES.md)
// and Claude API credentials: `ant auth login`, or ANTHROPIC_API_KEY.
// It costs a little per run (about 40 short requests).
//
// Writes evals/results/<set>-<date>.md and .json (set: tools or dashboard).
import { readFileSync, writeFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";

const MODEL = "claude-opus-5-5";
const LIVE_PROMPTS = 8;

function devVar(name) {
  if (process.env[name]) return process.env[name];
  try {
    for (const line of readFileSync(".dev.vars", "utf8").split(/\r?\n/)) {
      const at = line.indexOf("=");
      if (at > 0 && line.slice(0, at).trim() === name) return line.slice(at + 1).trim().replace(/^"|"$/g, "");
    }
  } catch {
    // no .dev.vars
  }
  return undefined;
}

const mcpUrl = devVar("EVAL_MCP_URL");
const mcpToken = devVar("EVAL_MCP_TOKEN");
if (!mcpUrl || !mcpToken) {
  console.error("Set EVAL_MCP_URL and EVAL_MCP_TOKEN in .dev.vars first (see NOTES.md, Evals).");
  process.exit(1);
}
// The SDK reads ANTHROPIC_API_KEY itself; also take it from .dev.vars.
const apiKey = devVar("ANTHROPIC_API_KEY");
const client = apiKey ? new Anthropic({ apiKey }) : new Anthropic();

// Step 19: `--set dashboard` runs the 20 dashboard intents instead.
const setAt = process.argv.indexOf("--set");
const SET = setAt > 0 ? process.argv[setAt + 1] : "tools";
const SET_FILES = { tools: "evals/tool-choice.json", dashboard: "evals/dashboard-intents.json" };
if (!SET_FILES[SET]) {
  console.error(`--set must be one of ${Object.keys(SET_FILES).join(", ")}`);
  process.exit(1);
}
const { prompts } = JSON.parse(readFileSync(SET_FILES[SET], "utf8"));

async function listServerTools() {
  const response = await fetch(mcpUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${mcpToken}`,
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": "tools/list",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientInfo": { name: "stockroom-evals", version: "1" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
  if (!response.ok) throw new Error(`tools/list answered ${response.status}. Is EVAL_MCP_TOKEN still valid?`);
  const body = await response.json();
  return body.result.tools;
}

function widgetOf(tool) {
  const uri = tool?._meta?.ui?.resourceUri;
  if (typeof uri !== "string") return null;
  return uri.replace(/^ui:\/\/stockroom\//, "").replace(/-[0-9a-f]+\.html$/, "");
}

// The expected arguments are a subset: each must be present with the same
// value (strings compared without case).
function argsMatch(expected, actual) {
  return Object.entries(expected).every(([key, want]) => {
    const got = actual?.[key];
    if (typeof want === "string" && typeof got === "string") return got.toLowerCase().includes(want.toLowerCase());
    return JSON.stringify(got) === JSON.stringify(want);
  });
}

const SYSTEM =
  "You are an assistant for a small wholesale business using the Stockroom app. Use the Stockroom tools to answer. Today is 2026-12-11.";

async function choose(tools, prompt) {
  const message = await client.beta.messages.create({
    model: MODEL,
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "low" },
    system: SYSTEM,
    tools,
    messages: [{ role: "user", content: prompt }],
  });
  if (message.stop_reason === "refusal") return { refused: true };
  const call = message.content.find((block) => block.type === "tool_use");
  return call ? { tool: call.name, args: call.input } : { tool: null, args: null };
}

async function liveRun(prompt) {
  const message = await client.beta.messages.create({
    model: MODEL,
    max_tokens: 16000,
    betas: ["mcp-client-2025-11-20", "server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "low" },
    system: SYSTEM,
    mcp_servers: [{ type: "url", url: mcpUrl, name: "stockroom", authorization_token: mcpToken }],
    tools: [{ type: "mcp_toolset", mcp_server_name: "stockroom" }],
    messages: [{ role: "user", content: prompt }],
  });
  const calls = message.content.filter((block) => block.type === "mcp_tool_use").map((block) => block.name);
  const errors = message.content.filter((block) => block.type === "mcp_tool_result" && block.is_error).length;
  return { calls, errors, refused: message.stop_reason === "refusal" };
}

const serverTools = await listServerTools();
const byName = Object.fromEntries(serverTools.map((t) => [t.name, t]));
const apiTools = serverTools.map((t) => ({ name: t.name, description: t.description ?? "", input_schema: t.inputSchema }));

const rows = [];
for (const item of prompts) {
  let result;
  try {
    result = await choose(apiTools, item.prompt);
  } catch (error) {
    result = { error: error instanceof Anthropic.APIError ? `${error.status} ${error.name}` : String(error) };
  }
  const toolOk = result.tool === item.expected_tool;
  const argsOk = toolOk && argsMatch(item.expected_args, result.args);
  const widget = widgetOf(byName[result.tool]);
  const widgetOk = toolOk && widget === item.expected_widget;
  rows.push({ ...item, chosen: result.tool ?? null, args: result.args ?? null, refused: !!result.refused, error: result.error, toolOk, argsOk, widget, widgetOk });
  process.stdout.write(toolOk ? "." : "x");
}
process.stdout.write("\n");

const live = [];
for (const item of prompts.filter((p) => p.read_only).slice(0, LIVE_PROMPTS)) {
  try {
    const run = await liveRun(item.prompt);
    live.push({ id: item.id, prompt: item.prompt, expected: item.expected_tool, ...run, ok: run.calls.includes(item.expected_tool) && run.errors === 0 });
  } catch (error) {
    live.push({ id: item.id, prompt: item.prompt, expected: item.expected_tool, calls: [], errors: 1, ok: false, error: String(error) });
  }
}

const date = new Date().toISOString().slice(0, 10);
const passTool = rows.filter((r) => r.toolOk).length;
const passArgs = rows.filter((r) => r.argsOk).length;
const passWidget = rows.filter((r) => r.widgetOk).length;
const md = [
  `# Automated eval results, ${date}`,
  "",
  `Model: ${MODEL}, effort low. Server: ${new URL(mcpUrl).host}.`,
  "",
  `Part 1, choice only: right tool ${passTool}/${rows.length}, right arguments ${passArgs}/${rows.length}, right widget ${passWidget}/${rows.length}.`,
  "",
  "| id | prompt | expected | chosen | args | widget |",
  "|----|--------|----------|--------|------|--------|",
  ...rows.map((r) => `| ${r.id} | ${r.prompt.replace(/\|/g, "/")} | ${r.expected_tool} | ${r.chosen ?? (r.refused ? "refused" : r.error ?? "none")} | ${r.argsOk ? "ok" : "no"} | ${r.expected_widget ? (r.widgetOk ? "ok" : "no") : "-"} |`),
  "",
  `Part 2, live read-only run through the MCP connector: ${live.filter((l) => l.ok).length}/${live.length} called the expected tool without an error.`,
  "",
  "| id | expected | tools called | ok |",
  "|----|----------|--------------|----|",
  ...live.map((l) => `| ${l.id} | ${l.expected} | ${l.calls.join(", ") || "none"} | ${l.ok ? "yes" : "no"} |`),
  "",
].join("\n");
writeFileSync(`evals/results/${SET}-${date}.md`, md);
writeFileSync(`evals/results/${SET}-${date}.json`, JSON.stringify({ model: MODEL, set: SET, rows, live }, null, 2));
console.log(md);

// Step 18: `--gate` makes this a release gate: exit 1 if a pass rate falls
// below evals/gate.json, so CI stops before production.
if (process.argv.includes("--gate")) {
  const gate = JSON.parse(readFileSync("evals/gate.json", "utf8"));
  const rates = {
    tool: passTool / rows.length,
    args: passArgs / rows.length,
    live: live.length === 0 ? 0 : live.filter((l) => l.ok).length / live.length,
  };
  const failed = [
    rates.tool < gate.min_tool_pass_rate && `right tool ${rates.tool.toFixed(2)} < ${gate.min_tool_pass_rate}`,
    rates.args < gate.min_args_pass_rate && `right arguments ${rates.args.toFixed(2)} < ${gate.min_args_pass_rate}`,
    rates.live < gate.min_live_pass_rate && `live run ${rates.live.toFixed(2)} < ${gate.min_live_pass_rate}`,
  ].filter(Boolean);
  if (failed.length > 0) {
    console.error(`Release gate failed: ${failed.join("; ")}`);
    process.exit(1);
  }
  console.log("Release gate passed.");
}
