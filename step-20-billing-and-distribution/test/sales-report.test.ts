// Step 13: the year-end sales report Workflow. Started by a tool, checked by
// a tool, paused until an admin approves, and re-checked right before it
// publishes. The demo data runs from December 2025 to November 2026.
import { env } from "cloudflare:workers";
import { introspectWorkflowInstance } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mergeTotals, type ReportRunParams, yearsPeriod } from "../src/sales-report-workflow";
import { addMember, type Caller, callTool, deleteSales, mintToken, newUser, ownerSql, seedSales, callApproved, setPlan } from "./helpers";

const YEAR = 2026;

let admin: Caller;
let member: Caller;

beforeAll(async () => {
  admin = await newUser("year-end-admin");
  // Step 20: Pro, so a yearly report is a small share of the plan and
  // needs no cost confirmation (test/billing.test.ts covers that).
  await setPlan(admin.orgId, "pro");
  await seedSales(admin.orgId);
  const rep = await newUser("report-member");
  await addMember(admin.orgId, rep.userId, "member");
  member = { ...rep, orgId: admin.orgId, token: await mintToken(rep.userId, admin.orgId) };
});

afterAll(async () => {
  await deleteSales(admin.orgId);
});

interface Status {
  run_id: string;
  status: string;
  finished: boolean;
  current_step: string;
  problem: string | null;
  report: { orders: number; revenue: number; best_month: string | null; top_products: { sku: string }[]; top_customers: unknown[] } | null;
}

async function status(caller: Caller, runId?: string): Promise<Status> {
  const result = await callTool(caller, "get_report_status", runId ? { run_id: runId } : {});
  expect(result.isError, result.content[0]?.text).toBeFalsy();
  return result.structuredContent as unknown as Status;
}

async function waitFor(caller: Caller, runId: string, wanted: string[]): Promise<Status> {
  let current = await status(caller, runId);
  for (let i = 0; i < 80 && !wanted.includes(current.status); i++) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    current = await status(caller, runId);
  }
  return current;
}

// Starts a run the way start_sales_report does, but with an id the test
// knows, so it can watch or change the run before it begins.
async function startRun(caller: Caller, runId = crypto.randomUUID()): Promise<string> {
  const { from, to } = yearsPeriod(YEAR, YEAR);
  await ownerSql().query("INSERT INTO sales_reports (org_id, run_id, requested_by, report_year, period_start, period_end) VALUES ($1, $2, $3, $4, $5, $6)", [
    caller.orgId,
    runId,
    caller.userId,
    YEAR,
    from,
    to,
  ]);
  const params: ReportRunParams = { envelope: { orgId: caller.orgId, userId: caller.userId, requestId: crypto.randomUUID() }, runId, from, to };
  await env.SALES_REPORT.create({ id: runId, params }); // the Workflow starts now
  return runId;
}

describe("adding up the pages", () => {
  it("merges page totals into one report, counting each order once", () => {
    const summary = mergeTotals("2026-01-01", "2027-01-01", [
      { months: { "2026-01": { orders: 2, revenue: 100 } }, products: { "RICE-5": { name: "Rice", units: 3, revenue: 100 } }, customers: { "7": { name: "A", orders: 2, revenue: 100 } } },
      { months: { "2026-01": { orders: 1, revenue: 50.5 }, "2026-03": { orders: 1, revenue: 10 } }, products: { "TEA-950": { name: "Tea", units: 1, revenue: 60.5 } }, customers: { "7": { name: "A", orders: 2, revenue: 60.5 } } },
    ]);
    expect(summary).toMatchObject({ from: "2026-01-01", to: "2027-01-01", orders: 4, revenue: 160.5 });
    expect(summary.by_month).toHaveLength(12);
    expect(summary.by_month[0]).toEqual({ month: "2026-01", orders: 3, revenue: 150.5 });
    expect(summary.top_products.map((p) => p.sku)).toEqual(["RICE-5", "TEA-950"]);
    expect(summary.top_customers).toEqual([{ customer_id: 7, name: "A", orders: 4, revenue: 160.5 }]);
  });
});

describe("start, check and approve", () => {
  it("builds the report, waits for an admin, then publishes it", async () => {
    const started = await callTool(member, "start_sales_report", { year: YEAR });
    expect(started.isError, started.content[0]?.text).toBeFalsy();
    const { run_id } = started.structuredContent as { run_id: string };

    const built = await waitFor(member, run_id, ["awaiting_approval", "failed"]);
    expect(built.status).toBe("awaiting_approval");
    const [expected] = await ownerSql().query(
      "SELECT count(DISTINCT o.order_id)::int AS orders, round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id WHERE o.org_id = $1 AND extract(year FROM o.ordered_on) = $2",
      [admin.orgId, YEAR],
    );
    expect(built.report).toMatchObject({ orders: expected.orders, revenue: expected.revenue });
    expect(built.report!.top_products.length).toBeLessThanOrEqual(3);

    // A member can start and read, but only an admin approves.
    const refused = await callTool(member, "approve_report", { run_id });
    expect(refused.isError, "a member approving").toBe(true);
    expect(refused.content[0].text).toMatch(/Only a company admin/);

    const approved = await callApproved(admin, "approve_report", { run_id });
    expect(approved.isError, approved.content[0]?.text).toBeFalsy();
    const done = await waitFor(admin, run_id, ["published", "refused"]);
    expect(done).toMatchObject({ status: "published", finished: true });
    const [row] = await ownerSql().query("SELECT approver_id, published_at FROM sales_reports WHERE org_id = $1 AND run_id = $2", [admin.orgId, run_id]);
    expect(row.approver_id).toBe(admin.userId);
    expect(row.published_at).not.toBeNull();

    // Once published, there is nothing left to approve.
    const again = await callApproved(admin, "approve_report", { run_id });
    expect(again.isError).toBe(true);
    expect(again.content[0].text).toMatch(/is published, so it can't be approved now/);
  });
});

describe("company boundaries", () => {
  it("never shows or approves another company's run", async () => {
    const outsider = await newUser("other-company-user");
    const runId = await startRun(admin);
    const read = await callTool(outsider, "get_report_status", { run_id: runId });
    expect(read.isError).toBe(true);
    expect(read.content[0].text).toMatch(/no report run with that run_id/);
    await waitFor(admin, runId, ["awaiting_approval"]);
    const approve = await callTool(outsider, "approve_report", { run_id: runId });
    expect(approve.isError).toBe(true);
    expect((await status(admin, runId)).status).toBe("awaiting_approval");
  });
});

describe("rights checked right before publishing", () => {
  it("doesn't publish when the approver is demoted between approval and publish", async () => {
    const approver = await newUser("approver");
    await addMember(admin.orgId, approver.userId, "admin");
    const runId = await startRun(admin);
    await waitFor(admin, runId, ["awaiting_approval"]);

    // The approval was given while they were an admin; by the time the
    // publish step runs, they no longer are.
    await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?").bind(approver.userId, admin.orgId).run();
    await (await env.SALES_REPORT.get(runId)).sendEvent({ type: "report-approved", payload: { approverId: approver.userId } });

    const done = await waitFor(admin, runId, ["published", "refused"]);
    expect(done.status).toBe("refused");
    expect(done.problem).toMatch(/no longer an admin/);
    const [row] = await ownerSql().query("SELECT published_at FROM sales_reports WHERE org_id = $1 AND run_id = $2", [admin.orgId, runId]);
    expect(row.published_at).toBeNull();
  });

  it("doesn't publish when the person who asked has left the company", async () => {
    const asker = await newUser("asker");
    await addMember(admin.orgId, asker.userId, "member");
    const runId = await startRun({ ...asker, orgId: admin.orgId });
    await waitFor(admin, runId, ["awaiting_approval"]);
    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ? AND organizationId = ?").bind(asker.userId, admin.orgId).run();
    await (await env.SALES_REPORT.get(runId)).sendEvent({ type: "report-approved", payload: { approverId: admin.userId } });
    const done = await waitFor(admin, runId, ["published", "refused"]);
    expect(done.status).toBe("refused");
    expect(done.problem).toMatch(/no longer a member/);
  });
});

describe("durable steps", () => {
  it("retries a failed step and carries on", async () => {
    const runId = crypto.randomUUID();
    await using instance = await introspectWorkflowInstance(env.SALES_REPORT, runId);
    await instance.modify(async (mod) => {
      await mod.disableRetryDelays();
      await mod.mockStepError({ name: "read orders, page 1" }, new Error("Neon timeout"), 2);
    });
    await startRun(admin, runId);
    expect((await waitFor(admin, runId, ["awaiting_approval", "failed"])).status).toBe("awaiting_approval");
  });

  it("reports which step failed, and what to do, when the retries run out", async () => {
    const runId = crypto.randomUUID();
    await using instance = await introspectWorkflowInstance(env.SALES_REPORT, runId);
    await instance.modify(async (mod) => {
      await mod.disableRetryDelays();
      await mod.mockStepError({ name: "read orders, page 1" }, new Error("Neon timeout"));
    });
    await startRun(admin, runId);
    const failed = await waitFor(admin, runId, ["failed"]);
    expect(failed).toMatchObject({ status: "failed", finished: true });
    expect(failed.problem).toMatch(/Neon timeout/);
    expect(failed.problem).toMatch(/Start a new report/);
  });

  it("expires a report nobody approves in time", async () => {
    const runId = crypto.randomUUID();
    await using instance = await introspectWorkflowInstance(env.SALES_REPORT, runId);
    await instance.modify(async (mod) => {
      await mod.forceEventTimeout({ name: "wait for approval" });
    });
    await startRun(admin, runId);
    const expired = await waitFor(admin, runId, ["expired"]);
    expect(expired.status).toBe("expired");
    expect(expired.problem).toMatch(/within 7 days/);
  });
});
