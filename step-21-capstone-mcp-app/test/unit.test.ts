// Unit tests. Each checks one function on its own, with no MCP
// request or database, so a failure points straight at that function.
import { describe, expect, it } from "vitest";
import { bindingFor, canonicalArgs } from "../src/approvals";
import { errorType, inSpan } from "../src/observability";
import { tenantKey, tenantObjectName } from "../src/tenant";
import { outcomeOf } from "../src/tool-guard";
import { dollars, PLAN_CATALOG, unitsFor, usagePeriod } from "../src/plans";
import { assertTestKey, StripeConfigError } from "../src/stripe";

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
    expect(bindingFor({ orgId: "o1", userId: "u1" }, "clear_po_draft", { email: "a@example.com" })).not.toBe(base);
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

describe("plans and usage periods", () => {
  it("charges one unit for every tool", () => {
    expect(unitsFor("list_stock", {})).toBe(1);
    expect(unitsFor("submit_po_draft", { note: "x" })).toBe(1);
  });

  it("counts usage by UTC calendar month and resets on the 1st", () => {
    expect(usagePeriod(new Date("2026-12-31T23:59:00Z"))).toEqual({ period: "2026-12", resetsAt: "2027-01-01T00:00:00.000Z" });
    expect(usagePeriod(new Date("2027-01-01T00:00:00Z")).period).toBe("2027-01");
  });

  it("lists plans in rank order with growing allowances, and prints prices plainly", () => {
    const units = PLAN_CATALOG.map((p) => p.monthly_units);
    expect([...units].sort((a, b) => a - b)).toEqual(units);
    expect(dollars(0)).toBe("free");
    expect(dollars(1900)).toBe("$19.00 a month");
  });
});

describe("Stripe key check", () => {
  it("takes only a test-mode secret key", () => {
    expect(assertTestKey("sk_test_abc")).toBe("sk_test_abc");
    expect(() => assertTestKey("sk_live_abc")).toThrow(StripeConfigError);
    expect(() => assertTestKey(undefined)).toThrow(StripeConfigError);
  });
});
