import { useState } from "react";
import { authClient } from "@/lib/auth-client";
import { SignIn } from "./SignIn";

// The page an invitation link opens (/accept-invitation?id=...), made by the
// invite_member tool. The person signs in, or creates an account, with the
// email the invitation was for, then accepts. Better Auth checks the email,
// that the invitation is still pending and that it hasn't expired, then adds
// them to the company with the invited role.
export function AcceptInvitation() {
  const invitationId = new URLSearchParams(window.location.search).get("id");
  const { data: session, isPending, refetch } = authClient.useSession();
  const [state, setState] = useState<"ready" | "busy" | "joined">("ready");
  const [error, setError] = useState<string | null>(null);

  if (!invitationId) {
    return (
      <>
        <h1>This invitation link is incomplete</h1>
        <p className="lede">Ask your admin to send it again.</p>
      </>
    );
  }
  if (isPending) {
    return (
      <>
        <h1>Join a company</h1>
        <p className="lede">Checking your invite...</p>
      </>
    );
  }
  if (!session) {
    return (
      <SignIn
        intro="You've been invited to a company on Stockroom. Sign in, or create an account, with the email address the invitation was sent to."
        onSignedIn={() => refetch()}
      />
    );
  }

  async function accept() {
    setError(null);
    setState("busy");
    const result = await authClient.organization.acceptInvitation({ invitationId: invitationId! });
    if (result.error) {
      setState("ready");
      setError(result.error.message ?? "This invitation could not be accepted.");
      return;
    }
    setState("joined");
  }

  // A plain fetch, so nothing in it is tied to the OAuth flow this page may
  // have been reached from; then the page asks again who is signed in.
  async function differentAccount() {
    await fetch("/api/auth/sign-out", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
      credentials: "same-origin",
    });
    setState("ready");
    setError(null);
    refetch();
  }

  if (state === "joined") {
    return (
      <>
        <h1>You're in</h1>
        <p className="lede">
          To use its data in Claude or ChatGPT, disconnect Stockroom there and connect it again, then choose this
          company.
        </p>
      </>
    );
  }

  return (
    <>
      <h1>Join a company</h1>
      <p className="lede">The invitation must be for the email you are signed in with.</p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          accept();
        }}
      >
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button className={state === "busy" ? "btn btn-primary is-busy" : "btn btn-primary"} type="submit" disabled={state === "busy"}>
          Accept the invitation
          <span className="arrow" aria-hidden="true">
            →
          </span>
        </button>
      </form>
      <p className="switch">
        <button className="link" type="button" onClick={differentAccount}>
          Use a different account
        </button>
      </p>
    </>
  );
}
