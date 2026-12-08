import { useState, type FormEvent } from "react";
import { authClient, follow } from "@/lib/auth-client";
import { Progress } from "@/shell";

// Shown only to people in more than one company: the company chosen here is
// the one the AI app connects to (it goes into the access token).
export function SelectCompany() {
  const { data: companies, isPending } = authClient.useListOrganizations();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function choose(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const organizationId = String(new FormData(event.currentTarget).get("org") ?? "");
    if (!organizationId) return;
    setError(null);
    setBusy(true);
    // Plain fetch on purpose, NOT authClient.organization.setActive. On this
    // page the Better Auth client adds the signed OAuth request to every POST,
    // and any response that refreshes the session cookie inside an OAuth flow
    // is answered by re-running authorize, which (not yet a continuation)
    // says "go to the picker" and the client follows that redirect by itself.
    // That navigation raced our continue call below: on a fast local server
    // continue won; on the live server (1.6 s round trip to D1) the page
    // reloaded the picker and continue was cancelled, so the user looped.
    // Without the signed request, set-active just sets the company.
    const active = await fetch("/api/auth/organization/set-active", {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ organizationId }),
    });
    if (!active.ok) {
      setBusy(false);
      const body = (await active.json().catch(() => null)) as { message?: string } | null;
      setError(body?.message ?? "Could not select that company.");
      return;
    }
    // Resume the connect flow. The server checks the choice again itself.
    const next = await authClient.oauth2.continue({ postLogin: true });
    if (next.error) {
      setBusy(false);
      setError(next.error.message ?? "Could not continue. Start the connection again.");
      return;
    }
    follow(next);
  }

  return (
    <>
      <Progress step={2} />
      <h1>Choose a company</h1>
      <p className="lede">This connection will only see that company's sales data.</p>
      <form onSubmit={choose}>
        <fieldset className="choices">
          <legend hidden>Company</legend>
          {companies?.map((company, index) => (
            <label className="choice" key={company.id}>
              <input type="radio" name="org" value={company.id} defaultChecked={index === 0} disabled={busy} />
              <span className="choice-title">{company.name}</span>
            </label>
          ))}
        </fieldset>
        {isPending && <p className="hint">Loading your companies...</p>}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button className={busy ? "btn btn-primary is-busy" : "btn btn-primary"} type="submit" disabled={busy || isPending}>
          Continue
          <span className="arrow" aria-hidden="true">
            →
          </span>
        </button>
      </form>
    </>
  );
}
