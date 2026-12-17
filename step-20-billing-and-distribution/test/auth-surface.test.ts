// Checks on the parts of the auth server a client or a browser can reach.
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const get = (path: string, headers: Record<string, string> = {}) =>
  exports.default.fetch(`http://localhost${path}`, { headers: { Host: "localhost", ...headers }, redirect: "manual" });

describe("auth server surface", () => {
  it("advertises CIMD, PKCE and our endpoints in its metadata", async () => {
    const meta = (await (await get("/.well-known/oauth-authorization-server/api/auth")).json()) as Record<string, unknown>;
    expect(meta.issuer).toBe("http://localhost/api/auth");
    expect(meta.client_id_metadata_document_supported).toBe(true);
    expect(meta.code_challenge_methods_supported).toContain("S256");
    expect(meta.registration_endpoint).toBe("http://localhost/api/auth/oauth2/register");
  }, 30_000);

  it("keeps the jwt plugin's /token endpoint switched off", async () => {
    // It would hand a JWT to any signed-in browser session, outside OAuth.
    const res = await get("/api/auth/token");
    expect(res.status).toBe(404);
  });

  it("serves the sign-in page with a strict Content-Security-Policy and no framing", async () => {
    const res = await get("/sign-in");
    expect(res.status).toBe(200);
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain("unsafe-inline");
    // Fonts are served by this Worker: the pages load nothing from other sites.
    expect(csp).toContain("font-src 'self'");
    expect(csp).not.toMatch(/https?:\/\//);
  });

  it("serves the self-hosted fonts and nothing else under /fonts/", async () => {
    const font = await get("/fonts/5.3.0/inter-400.woff2");
    expect(font.status).toBe(200);
    expect(font.headers.get("content-type")).toBe("font/woff2");
    expect((await font.arrayBuffer()).byteLength).toBeGreaterThan(10_000);
    expect((await get("/fonts/5.3.0/inter-400.woff2.map")).status).toBe(404);
    expect((await get("/fonts/5.3.0/missing.woff2")).status).toBe(404);
  });

  it("only follows same-site paths after sign-in", async () => {
    const html = await (await get("/sign-in?next=//evil.example/steal")).text();
    expect(html).not.toContain("evil.example");
    expect(html).toContain('"/invite"');
  });

  it("sends signed-out visitors of a protected page to sign-in", async () => {
    const res = await get("/invite");
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/sign-in?next=/invite");
  });
});
