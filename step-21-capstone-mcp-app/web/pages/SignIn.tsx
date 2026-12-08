import { useState, type FormEvent } from "react";
import { authClient, follow, inOAuthFlow } from "@/lib/auth-client";
import { AuthShell } from "@/components/AuthShell";

// Sign in, or create an account (which also creates your personal company).
// `onSignedIn` lets another page (the invitation page) take over once the
// person is signed in, instead of showing "You're signed in".
export function SignIn({ onSignedIn, intro }: { onSignedIn?: () => void; intro?: string } = {}) {
  const [mode, setMode] = useState<"sign-in" | "sign-up">("sign-in");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    const form = new FormData(event.currentTarget);
    const email = String(form.get("email"));
    const password = String(form.get("password"));
    const result =
      mode === "sign-in"
        ? await authClient.signIn.email({ email, password })
        : await authClient.signUp.email({ email, password, name: String(form.get("name")) });
    setBusy(false);
    if (result.error) {
      setError(result.error.message ?? "Something went wrong. Try again.");
      return;
    }
    // In a connect flow the server says where to go next (company, consent
    // or straight back to Claude or ChatGPT). Otherwise we are done here.
    if (follow(result)) return;
    if (onSignedIn) onSignedIn();
    else setDone(true);
  }

  if (done) {
    return (
      <AuthShell>
        <h1>You're signed in</h1>
        <p className="lede">
          Connect Stockroom from Claude or ChatGPT to ask about your inventory there.
        </p>
      </AuthShell>
    );
  }

  const signUp = mode === "sign-up";
  return (
    <AuthShell step={1}>
      <h1>{signUp ? "Create your Stockroom account" : "Sign in to Stockroom"}</h1>
      <p className="lede">
        {intro ??
          (inOAuthFlow()
            ? "An AI app wants to use your Stockroom inventory. Sign in first."
            : "Use the email and password for your Stockroom account.")}
      </p>
      {error && <p className="error">{error}</p>}
      <form onSubmit={onSubmit}>
        {signUp && (
          <label className="field">
            <span>Name</span>
            <input id="name" name="name" autoComplete="name" required maxLength={100} />
          </label>
        )}
        <label className="field">
          <span>Email</span>
          <input id="email" name="email" type="email" autoComplete="email" required />
        </label>
        <label className="field">
          <span>Password</span>
          <input
            id="password"
            name="password"
            type="password"
            autoComplete={signUp ? "new-password" : "current-password"}
            minLength={12}
            required
          />
        </label>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? "Please wait..." : signUp ? "Create account" : "Sign in"}{" "}
          <span className="arrow" aria-hidden="true">
            →
          </span>
        </button>
      </form>
      <p className="switch">
        {signUp ? "Already have an account? " : "New here? "}
        <button
          type="button"
          className="link"
          onClick={() => {
            setError(null);
            setMode(signUp ? "sign-in" : "sign-up");
          }}
        >
          {signUp ? "Sign in" : "Create an account"}
        </button>
      </p>
    </AuthShell>
  );
}
