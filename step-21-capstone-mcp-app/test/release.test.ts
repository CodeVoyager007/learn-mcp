// The health check deploy scripts and monitors use.
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import pkg from "../package.json";
import { RELEASE } from "../src/release";

describe("/healthz", () => {
  it("names the environment and the release, and needs no token", async () => {
    const res = await exports.default.fetch("http://localhost/healthz", { headers: { Host: "localhost" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ ok: true, server: "stockroom-inventory", environment: "dev", version: RELEASE });
  });

  it("keeps the release in src/release.ts and package.json the same", () => {
    expect(RELEASE).toBe(pkg.version);
  });
});
