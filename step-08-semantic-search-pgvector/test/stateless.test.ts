import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer } from "../src/server";
import type { TenantContext } from "../src/tenant";
import { type Caller, callTool, deleteSales, newUser, seedSales } from "./helpers";

let alice: Caller;
let bob: Caller; // no sales
beforeAll(async () => {
  alice = await newUser("alice");
  bob = await newUser("bob");
  await seedSales(alice.orgId);
});
afterAll(async () => {
  await deleteSales(alice.orgId);
});

const tenant: TenantContext = { userId: "u", orgId: "o", role: "member", tier: "shared", dbBinding: null, requestId: "r" };

describe("stateless /mcp", () => {
  it("builds a new McpServer on every factory call", () => {
    expect(createServer(tenant)).not.toBe(createServer(tenant));
  });

  it("answers 20 concurrent calls from two companies, each with its own company's data", async () => {
    // Interleave the two companies so their requests overlap inside one
    // isolate. A server or database handle shared between requests would
    // hand one company's answer to the other.
    const callers = Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? alice : bob));
    const results = await Promise.all(
      callers.map((caller) => callTool(caller, "answer_business_question", { question: "average_order_value" })),
    );
    results.forEach((result, i) => {
      expect(result.isError).toBeFalsy();
      const [row] = result.structuredContent!.rows as { orders: number }[];
      if (callers[i] === alice) expect(row.orders).toBeGreaterThan(0);
      else expect(row.orders).toBe(0);
    });
  });
});
