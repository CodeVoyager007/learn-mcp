import { useEffect, useState } from "react";
import { authClient, follow } from "@/lib/auth-client";
import { Progress } from "@/shell";

// What each requested scope means, in plain words.
const SCOPE_TEXT: Record<string, string> = {
  openid: "Confirm who you are",
  profile: "See your name",
  email: "See your email address",
  offline_access: "Stay connected until you disconnect it",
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
    <>
      <Progress step={3} />
      <h1>Allow {clientName ?? "this app"}?</h1>
      <p className="lede">
        It will be able to read the sales data of the company you chose. You can disconnect it at any time from the app's
        connector settings.
      </p>
      <ul className="scopes" aria-label="It can also">
        <li>Use the Stockroom sales tools as you (read only)</li>
        {scopes.map((scope) => (
          <li key={scope}>{SCOPE_TEXT[scope] ?? scope}</li>
        ))}
      </ul>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          answer(true);
        }}
      >
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
          <button className="btn btn-quiet" type="button" disabled={busy} onClick={() => answer(false)}>
            Deny
          </button>
          <button className={busy ? "btn btn-primary is-busy" : "btn btn-primary"} type="submit" disabled={busy}>
            Allow
            <span className="arrow" aria-hidden="true">
              →
            </span>
          </button>
        </div>
      </form>
    </>
  );
}
