// Step 14: the sales report as an MCP task. A client that declares the Tasks
// extension gets a task handle from generate_sales_report, follows it with
// tasks/get, answers the size question with tasks/update and can cancel it
// with tasks/cancel. Clients without the extension get a plain result.
import { env, exports } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { daysBetween, monthsIn } from "../src/sales-report-workflow";
import { addMember, type Caller, deleteSales, META, mintToken, newUser, seedSales, setPlan } from "./helpers";

const TASKS = "io.modelcontextprotocol/tasks";
let admin: Caller;
let rep: Caller;
let nextId = 9000;

beforeAll(async () => {
  admin = await newUser("task-admin");
  // Step 20: Pro, so a yearly report is a small share of the plan and
  // needs no cost confirmation (test/billing.test.ts covers that).
  await setPlan(admin.orgId, "pro");
  await seedSales(admin.orgId);
  const user = await newUser("task-rep");
  await addMember(admin.orgId, user.userId, "member");
  rep = { ...user, orgId: admin.orgId, token: await mintToken(user.userId, admin.orgId) };
});

afterAll(async () => {
  await deleteSales(admin.orgId);
});

// A JSON-RPC call from a client that declares (or not) the Tasks extension.
async function call(caller: Caller, method: string, params: Record<string, unknown>, name: string, withTasks = true) {
  const caps = withTasks ? { extensions: { [TASKS]: {} } } : {};
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      Host: "localhost",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": method,
      "Mcp-Name": name,
      Authorization: `Bearer ${caller.token}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: nextId++,
      method,
      params: { ...params, _meta: { ...META, "io.modelcontextprotocol/clientCapabilities": caps } },
    }),
  });
  return { status: response.status, body: (await response.json()) as { result?: Record<string, any>; error?: { code: number; message: string } } };
}

async function startTask(caller: Caller, args: Record<string, unknown>): Promise<string> {
  const { body } = await call(caller, "tools/call", { name: "generate_sales_report", arguments: args }, "generate_sales_report");
  expect(body.result?.resultType, JSON.stringify(body)).toBe("task");
  return body.result!.taskId as string;
}

async function getTask(caller: Caller, taskId: string) {
  const { body } = await call(caller, "tasks/get", { taskId }, taskId);
  return body;
}

async function waitForTask(caller: Caller, taskId: string, statuses: string[]) {
  let task = (await getTask(caller, taskId)).result!;
  for (let i = 0; i < 80 && !statuses.includes(task.status); i++) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    task = (await getTask(caller, taskId)).result!;
  }
  return task;
}

describe("periods", () => {
  it("lists every month and counts the days", () => {
    expect(monthsIn("2025-01-01", "2027-01-01")).toHaveLength(24);
    expect(monthsIn("2026-01-01", "2027-01-01")[11]).toBe("2026-12");
    expect(daysBetween("2026-01-01", "2027-01-01")).toBe(365);
    expect(daysBetween("2025-01-01", "2027-01-01")).toBe(730);
  });
});

describe("the task", () => {
  it("is advertised in server/discover", async () => {
    const { body } = await call(admin, "server/discover", {}, "server/discover");
    expect(body.result?.capabilities?.extensions?.[TASKS]).toEqual({});
  });

  it("starts at once, then completes with the report as its result", async () => {
    const { body } = await call(admin, "tools/call", { name: "generate_sales_report", arguments: { first_year: 2026 } }, "generate_sales_report");
    expect(body.result).toMatchObject({ resultType: "task", status: "working", ttlMs: expect.any(Number), pollIntervalMs: expect.any(Number) });
    expect(body.result!.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    const taskId = body.result!.taskId as string;

    const done = await waitForTask(admin, taskId, ["completed", "failed"]);
    expect(done.status).toBe("completed");
    expect(done.result.structuredContent).toMatchObject({ run_id: taskId, period: "2026", status: "awaiting_approval" });
    expect(done.result.structuredContent.report.orders).toBeGreaterThan(0);
    expect(done.result.content[0].text).toMatch(/needs an admin to approve it/);
  });

  it("falls back to a plain result for a client without Tasks", async () => {
    const { body } = await call(admin, "tools/call", { name: "generate_sales_report", arguments: { first_year: 2026 } }, "generate_sales_report", false);
    expect(body.result?.resultType).not.toBe("task");
    expect(body.result?.structuredContent).toMatchObject({ period: "2026" });
    expect(body.result?.content[0].text).toMatch(/call get_report_status with run_id/);
  });
});

describe("a report longer than a year", () => {
  it("asks for confirmation with a form stating the size, then builds after yes", async () => {
    const taskId = await startTask(admin, { first_year: 2025, last_year: 2026 });
    const waiting = await waitForTask(admin, taskId, ["input_required"]);
    expect(waiting.status).toBe("input_required");
    const ask = waiting.inputRequests.confirm_size;
    expect(ask.method).toBe("elicitation/create");
    expect(ask.params.mode).toBe("form");
    expect(ask.params.message).toMatch(/730 days .* orders, more than a year/);

    const { body } = await call(admin, "tasks/update", { taskId, inputResponses: { confirm_size: { action: "accept", content: { confirm: true } } } }, taskId);
    expect(body.result).toEqual(expect.objectContaining({ resultType: "complete" }));
    const done = await waitForTask(admin, taskId, ["completed", "failed", "cancelled"]);
    expect(done.status).toBe("completed");
    expect(done.result.structuredContent.period).toBe("2025 to 2026");
    expect(done.result.structuredContent.report.from).toBe("2025-01-01");
  });

  it("is cancelled when the user says no", async () => {
    const taskId = await startTask(admin, { first_year: 2025, last_year: 2026 });
    await waitForTask(admin, taskId, ["input_required"]);
    await call(admin, "tasks/update", { taskId, inputResponses: { confirm_size: { action: "decline" } } }, taskId);
    const done = await waitForTask(admin, taskId, ["cancelled", "completed"]);
    expect(done.status).toBe("cancelled");
    expect(done.statusMessage).toMatch(/chose not to build/);
  });

  it("takes the answer only from the user who started the task", async () => {
    const taskId = await startTask(rep, { first_year: 2025, last_year: 2026 });
    await waitForTask(rep, taskId, ["input_required"]);
    const { body } = await call(admin, "tasks/update", { taskId, inputResponses: { confirm_size: { action: "accept", content: { confirm: true } } } }, taskId);
    expect(body.error?.message).toMatch(/Only the user who started this report/);
    expect((await getTask(rep, taskId)).result!.status).toBe("input_required");
  });

  it("is cancelled, not continued, when the user was removed while it waited", async () => {
    const leaver = await newUser("task-leaver");
    await addMember(admin.orgId, leaver.userId, "member");
    const asLeaver: Caller = { ...leaver, orgId: admin.orgId, token: await mintToken(leaver.userId, admin.orgId) };
    const taskId = await startTask(asLeaver, { first_year: 2025, last_year: 2026 });
    await waitForTask(asLeaver, taskId, ["input_required"]);

    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ? AND organizationId = ?").bind(leaver.userId, admin.orgId).run();
    // The removed user can't reach the server any more.
    expect((await call(asLeaver, "tasks/get", { taskId }, taskId)).status).toBe(403);
    // An answer they sent just before being removed still arrives.
    await (await env.SALES_REPORT.get(taskId)).sendEvent({ type: "size-answered", payload: { confirm: true, userId: leaver.userId } });

    const done = await waitForTask(admin, taskId, ["cancelled", "completed"]);
    expect(done.status).toBe("cancelled");
    expect(done.statusMessage).toMatch(/no longer a member/);
  });
});

describe("without Tasks support", () => {
  it("lets the user who started a long report confirm it with a plain tool", async () => {
    const { body } = await call(admin, "tools/call", { name: "generate_sales_report", arguments: { first_year: 2025, last_year: 2026 } }, "generate_sales_report", false);
    const runId = body.result!.structuredContent.run_id as string;
    await waitForTask(admin, runId, ["input_required"]);
    const other = await call(rep, "tools/call", { name: "answer_report_size", arguments: { run_id: runId, confirm: true } }, "answer_report_size", false);
    expect(other.body.result!.isError).toBe(true);
    const mine = await call(admin, "tools/call", { name: "answer_report_size", arguments: { run_id: runId, confirm: true } }, "answer_report_size", false);
    expect(mine.body.result!.isError).toBeFalsy();
    expect((await waitForTask(admin, runId, ["completed", "cancelled"])).status).toBe("completed");
  });
});

describe("cancelling", () => {
  it("terminates the Workflow run behind the task", async () => {
    const taskId = await startTask(admin, { first_year: 2025, last_year: 2026 });
    await waitForTask(admin, taskId, ["input_required"]);
    const { body } = await call(admin, "tasks/cancel", { taskId }, taskId);
    expect(body.result).toEqual(expect.objectContaining({ resultType: "complete" }));
    expect((await getTask(admin, taskId)).result!.status).toBe("cancelled");
    expect((await (await env.SALES_REPORT.get(taskId)).status()).status).toBe("terminated");
  });
});

describe("tenant isolation", () => {
  it("refuses another company's task id, the same way as an unknown one", async () => {
    const outsider = await newUser("task-outsider");
    const taskId = await startTask(admin, { first_year: 2026 });
    const foreign = await getTask(outsider, taskId);
    const missing = await getTask(outsider, crypto.randomUUID());
    expect(foreign.error).toBeDefined();
    expect(foreign.error).toEqual(missing.error);

    const cancel = await call(outsider, "tasks/cancel", { taskId }, taskId);
    expect(cancel.body.error).toEqual(missing.error);
    const update = await call(outsider, "tasks/update", { taskId, inputResponses: { confirm_size: { action: "accept", content: { confirm: true } } } }, taskId);
    expect(update.body.error).toEqual(missing.error);
    expect((await getTask(admin, taskId)).result!.status).not.toBe("cancelled");
  });
});
