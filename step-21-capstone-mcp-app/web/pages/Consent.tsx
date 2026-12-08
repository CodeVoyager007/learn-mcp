import { useEffect, useState } from "react";
import { authClient, follow } from "@/lib/auth-client";
import { AuthShell } from "@/components/AuthShell";

// What each requested scope means, in plain words.
const SCOPE_TEXT: Record<string, string> = {
  openid: "Know who you are",
  profile: "See your name",
  email: "See your email address",
  offline_access: "Stay connected without asking you to sign in again",
  // Step 16: what the app may do in Stockroom (src/platform/scopes.ts enforces them).
  "stockroom:read": "Read your company's inventory",
  "stockroom:write": "Record orders and start imports for you",
  "stockroom:admin": "Manage your company (members, settings, playbook, policies, approvals). Only works if you are an admin",
};

export function Consent() {
  const params = new URLSearchParams(window.location.search);
  const clientId = params.get("client_id") ?? "";
  const scopes = (params.get("scope") ?? "").split(" ").filter(Boolean);
  const [clientName, setClientName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    // The name comes from the client's own metadata document (CIMD), which
    // our server fetched and checked, not from the URL.
    authClient.oauth2
      .publicClient({ query: { client_id: clientId } })
      .then((result) => setClientName(result.data?.client_name ?? clientId));
  }, [clientId]);

  async function answer(accept: boolean) {
    setError(null);
    setBusy(true);
    const result = await authClient.oauth2.consent({ accept });
    if (result.error) {
      setBusy(false);
      setError(result.error.message ?? "Could not save your answer. Start the connection again.");
      return;
    }
    follow(result);
  }

  return (
    <AuthShell step={3}>
      <h1>Allow {clientName ?? "this app"} to use Stockroom?</h1>
      <p className="lede">
        It will be able to read the inventory of the company you chose. You can
        disconnect it at any time from the app's connector settings.
      </p>
      {error && <p className="error">{error}</p>}
      <ul className="scopes">
        <li>Use the Stockroom inventory tools as you (read only)</li>
        {scopes.map((scope) => (
          <li key={scope}>{SCOPE_TEXT[scope] ?? scope}</li>
        ))}
      </ul>
      <div className="actions">
        <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => void answer(false)}>
          Deny
        </button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void answer(true)}>
          Allow{" "}
          <span className="arrow" aria-hidden="true">
            →
          </span>
        </button>
      </div>
    </AuthShell>
  );
}
