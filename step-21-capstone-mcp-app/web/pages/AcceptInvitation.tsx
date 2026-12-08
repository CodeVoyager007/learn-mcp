import { useState } from "react";
import { authClient } from "@/lib/auth-client";
import { SignIn } from "./SignIn";
import { AuthShell } from "@/components/AuthShell";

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
      <AuthShell>
        <h1>Invitation link incomplete</h1>
        <p className="lede">Ask your admin to send it again.</p>
      </AuthShell>
    );
  }
  if (isPending) {
    return (
      <AuthShell>
        <p className="hint">Loading...</p>
      </AuthShell>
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

  if (state === "joined") {
    return (
      <AuthShell>
        <h1>You've joined the company</h1>
        <p className="lede">
          To use its data in Claude or ChatGPT, disconnect Stockroom there and
          connect it again, then choose this company.
        </p>
      </AuthShell>
    );
  }

  return (
    <AuthShell>
      <h1>Join a company on Stockroom</h1>
      <p className="lede">
        Signed in as <strong>{session.user.email}</strong>. The invitation must be for this email.
      </p>
      {error && <p className="error">{error}</p>}
      <button type="button" className="btn btn-primary" onClick={() => void accept()} disabled={state === "busy"}>
        {state === "busy" ? "Joining..." : "Accept the invitation"}{" "}
        <span className="arrow" aria-hidden="true">
          →
        </span>
      </button>
      <p className="switch">
        <button type="button" className="link" onClick={() => void authClient.signOut().then(() => refetch())}>
          Use a different account
        </button>
      </p>
    </AuthShell>
  );
}
