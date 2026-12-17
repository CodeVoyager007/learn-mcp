// Step 18: checks wrangler.jsonc so that no two environments share anything a
// tenant's data or settings could live in. Runs in CI before any deploy.
//
// For dev, staging and production it collects the Worker name, the auth D1
// database, the KV namespace, the Hyperdrive configs, every queue, the
// Workflow and the rate-limit namespace, and fails if any value appears in
// two environments, if an environment lacks a binding the Worker needs, or if
// BETTER_AUTH_URL and ENVIRONMENT don't match the environment.
import { readFileSync } from "node:fs";

// Removes // and /* */ comments outside strings, then trailing commas.
function parseJsonc(text) {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === "\\") out += text[++i];
      else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true;
      out += c;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      i = text.indexOf("*/", i + 2) + 1;
    } else {
      out += c;
    }
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

const config = parseJsonc(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"));
const environments = { dev: config, staging: config.env?.staging, production: config.env?.production };
const problems = [];
const seen = new Map();

function claim(kind, value, envName) {
  if (!value) {
    problems.push(`${envName}: no ${kind}`);
    return;
  }
  const key = `${kind}=${value}`;
  if (seen.has(key) && seen.get(key) !== envName) problems.push(`${kind} ${value} is shared by ${seen.get(key)} and ${envName}`);
  seen.set(key, envName);
}

for (const [envName, env] of Object.entries(environments)) {
  if (!env) {
    problems.push(`${envName}: environment missing`);
    continue;
  }
  claim("worker name", env.name, envName);
  claim("D1 database", env.d1_databases?.find((d) => d.binding === "AUTH_DB")?.database_name, envName);
  if (!envName.startsWith("dev")) claim("D1 id", env.d1_databases?.find((d) => d.binding === "AUTH_DB")?.database_id, envName);
  claim("KV namespace", env.kv_namespaces?.find((k) => k.binding === "TENANT_KV")?.id, envName);
  for (const binding of ["HYPERDRIVE", "HYPERDRIVE_ENTERPRISE"]) claim(`Hyperdrive ${binding}`, env.hyperdrive?.find((h) => h.binding === binding)?.id, envName);
  for (const producer of env.queues?.producers ?? []) claim("queue", producer.queue, envName);
  for (const consumer of env.queues?.consumers ?? []) claim("consumed queue", consumer.queue, envName);
  claim("Workflow", env.workflows?.find((w) => w.binding === "SALES_REPORT")?.name, envName);
  claim("rate-limit namespace", env.ratelimits?.find((r) => r.name === "MCP_RATE_LIMIT")?.namespace_id, envName);
  for (const name of ["USER_STATE", "COMPANY_EVENTS"]) {
    if (!env.durable_objects?.bindings?.some((b) => b.name === name)) problems.push(`${envName}: no Durable Object binding ${name}`);
  }
  if ((env.queues?.producers ?? []).length !== 2 || (env.queues?.consumers ?? []).length !== 4) problems.push(`${envName}: expected 2 queue producers and 4 consumers`);
  const url = env.vars?.BETTER_AUTH_URL ?? "";
  if (!url.startsWith(`https://${env.name}.`)) problems.push(`${envName}: BETTER_AUTH_URL ${url} doesn't start with https://${env.name}.`);
  if (env.vars?.ENVIRONMENT !== envName) problems.push(`${envName}: ENVIRONMENT is ${env.vars?.ENVIRONMENT}`);
}

if (problems.length > 0) {
  for (const problem of problems) console.error(`ENVIRONMENTS: ${problem}`);
  process.exit(1);
}
console.log("Environments check passed: dev, staging and production share nothing.");
