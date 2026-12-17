// Step 17: unit tests. Each checks one function on its own, with no MCP
// request, database or queue, so a failure points straight at that function.
import { describe, expect, it } from "vitest";
import { bindingFor, canonicalArgs } from "../src/approvals";
import { secretProblem, signWebhook, webhookUrlProblem } from "../src/company-events";
import { errorType, inSpan } from "../src/observability";
import { parseImportCsv } from "../src/order-imports";
import { daysBetween, monthsIn } from "../src/sales-report-workflow";
import { tenantKey, tenantObjectName } from "../src/tenant";
import { outcomeOf } from "../src/tool-guard";
import { percentChange, resolvePeriod } from "../src/periods";

describe("approval binding", () => {
  it("ignores key order and the two fallback fields", () => {
    const a = canonicalArgs({ email: "x@example.com", confirmation_token: "t", confirm_text: "x" });
    const b = canonicalArgs({ confirm_text: "y", email: "x@example.com" });
    expect(a).toBe(b);
  });

  it("changes when the company, user, tool or any argument changes", () => {
    const base = bindingFor({ orgId: "o1", userId: "u1" }, "remove_member", { email: "a@example.com" });
    expect(bindingFor({ orgId: "o2", userId: "u1" }, "remove_member", { email: "a@example.com" })).not.toBe(base);
    expect(bindingFor({ orgId: "o1", userId: "u2" }, "remove_member", { email: "a@example.com" })).not.toBe(base);
    expect(bindingFor({ orgId: "o1", userId: "u1" }, "clear_draft", { email: "a@example.com" })).not.toBe(base);
    expect(bindingFor({ orgId: "o1", userId: "u1" }, "remove_member", { email: "b@example.com" })).not.toBe(base);
  });
});

describe("tool outcomes and error names for logs", () => {
  it("names how a call ended", () => {
    expect(outcomeOf({ content: [] })).toBe("ok");
    expect(outcomeOf({ isError: true, content: [] })).toBe("error");
    expect(outcomeOf({ resultType: "input_required" })).toBe("needs_approval");
  });

  it("gives a short error name and never the message", () => {
    expect(errorType({ code: "23505", message: "duplicate key (email)=(a@example.com)" })).toBe("postgres_23505");
    expect(errorType(new TypeError("secret thing"))).toBe("TypeError");
    expect(errorType("just a string")).toBe("unknown");
  });

  it("runs the function inside a span and passes errors through", async () => {
    expect(await inSpan("unit", { a: 1 }, async () => 42)).toBe(42);
    await expect(inSpan("unit", {}, async () => Promise.reject(new RangeError("x")))).rejects.toThrow(RangeError);
  });
});

describe("tenant names", () => {
  it("starts every KV key and object name with the company", () => {
    expect(tenantKey({ orgId: "org1" }, "settings")).toMatch(/^org:org1:/);
    expect(tenantObjectName({ orgId: "org1", userId: "u1" })).toBe("org:org1:user:u1");
    expect(tenantObjectName({ orgId: "org1", userId: "u1" }, { scope: "company" })).toBe("org:org1");
  });
});

describe("CSV import parsing", () => {
  it("reads good rows and refuses a wrong header", () => {
    const ok = parseImportCsv("customer_id,sku,quantity,ordered_on\n1,RICE-5,2,2026-12-01\n2,TEA-950,1,");
    expect("rows" in ok && ok.rows.length).toBe(2);
    const bad = parseImportCsv("id,product,qty\n1,RICE-5,2");
    expect("error" in bad).toBe(true);
  });
});

describe("report periods", () => {
  // `to` is exclusive: the report's period ends the day before it.
  it("lists the months and counts the days of a period, with the end left out", () => {
    expect(monthsIn("2026-11-15", "2027-01-02")).toEqual(["2026-11", "2026-12"]);
    expect(monthsIn("2026-01-01", "2027-01-01")).toHaveLength(12);
    expect(daysBetween("2026-01-01", "2027-01-01")).toBe(365);
  });
});

describe("webhook checks", () => {
  it("refuses private, plain-http and odd-port URLs, accepts a public https one", () => {
    expect(webhookUrlProblem("https://hooks.example.com/in")).toBeNull();
    for (const url of ["http://hooks.example.com/in", "https://10.0.0.5/in", "https://[::1]/in", "https://hooks.example.com:8443/in", "https://user:pw@hooks.example.com/"]) {
      expect(webhookUrlProblem(url), url).not.toBeNull();
    }
  });

  it("checks secrets and signs the Standard Webhooks way", async () => {
    expect(secretProblem("short")).not.toBeNull();
    const secret = `whsec_${btoa("0123456789abcdef0123456789abcdef")}`;
    expect(secretProblem(secret)).toBeNull();
    const sig = await signWebhook(secret, "msg_1", 1_700_000_000, '{"a":1}');
    expect(sig).toMatch(/^v1,[A-Za-z0-9+/]+=*$/);
    expect(await signWebhook(secret, "msg_1", 1_700_000_000, '{"a":2}')).not.toBe(sig);
  });
});

describe("dashboard periods (step 19)", () => {
  it("turns period names into exact dates and the period before", () => {
    expect(resolvePeriod("last_month", "2026-12-11")).toEqual({
      current: { name: "last_month", label: "November 2026", start: "2026-11-01", end: "2026-11-30" },
      previous: { name: "last_month", label: "October 2026", start: "2026-10-01", end: "2026-10-31" },
    });
    expect(resolvePeriod("this_month", "2026-01-15").previous).toMatchObject({ start: "2025-12-01", end: "2025-12-31" });
    expect(resolvePeriod("this_quarter", "2026-02-10").current).toMatchObject({ label: "Q1 2026", start: "2026-01-01", end: "2026-03-31" });
    expect(resolvePeriod("last_quarter", "2026-02-10").current).toMatchObject({ label: "Q4 2025", start: "2025-10-01", end: "2025-12-31" });
    expect(resolvePeriod("last_year", "2026-06-01").current).toMatchObject({ start: "2025-01-01", end: "2025-12-31" });
    expect(resolvePeriod("last_30_days", "2026-12-11").current).toMatchObject({ start: "2026-11-12", end: "2026-12-11" });
    expect(resolvePeriod("custom", "2026-12-11", { start_date: "2026-11-01", end_date: "2026-11-30" }).previous).toMatchObject({ start: "2026-10-02", end: "2026-10-31" });
  });

  it("gives a percentage change, or null with nothing to compare", () => {
    expect(percentChange(150, 100)).toBe(50);
    expect(percentChange(90, 120)).toBe(-25);
    expect(percentChange(5, 0)).toBeNull();
  });
});
