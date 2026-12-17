import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

// Fetches a client's metadata document (CIMD) for Better Auth.
//
// When a client connects with a URL as its client_id, our server fetches that
// URL. A malicious client could point it at an internal address (SSRF), so
// Better Auth asks the transport to resolve DNS once, refuse private and
// special-use addresses, pin the address and never follow redirects.
//
// Workers can't do DNS pinning themselves: fetch() resolves names inside
// Cloudflare's network. What protects us there is that a Worker's outbound
// fetch cannot reach private networks or loopback at all; they are only
// reachable through explicit bindings. So this transport does the checks a
// Worker *can* do, and NOTES.md records the rest as a platform guarantee:
// - HTTPS only, default port only
// - no IP literals at all (a real client publishes its metadata on a name)
// - no localhost-style names
// - redirects returned unfollowed (Better Auth then rejects them)
// - a time limit and a size limit on the body

const TIMEOUT_MS = 5_000;
const MAX_BYTES = 64 * 1024;

const BLOCKED_HOST = /(^localhost$)|(\.localhost$)|(\.local$)|(\.internal$)|(^\[)|(^\d+\.\d+\.\d+\.\d+$)/i;

export const fetchClientMetadataOnWorkers: ClientMetadataResourceFetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input.toString());
  if (url.protocol !== "https:" || url.port !== "" || url.username || url.password) {
    throw new TypeError("Client metadata must be served over HTTPS on the default port");
  }
  if (BLOCKED_HOST.test(url.hostname)) {
    throw new TypeError("Client metadata host is not allowed");
  }

  const response = await fetch(url, {
    ...init,
    method: "GET",
    redirect: "manual",
    signal: init?.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS),
  });

  // Read at most MAX_BYTES, then hand Better Auth a fresh Response with the
  // same status and headers, so its own validation sees what we fetched.
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > MAX_BYTES) throw new TypeError("Client metadata document is too large");
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (reader) {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) {
        await reader.cancel();
        throw new TypeError("Client metadata document is too large");
      }
      chunks.push(value);
    }
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new Response(response.status === 204 || response.status === 304 ? null : body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
};
