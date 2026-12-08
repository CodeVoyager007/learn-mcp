import { useState, type FormEvent } from "react";
import { authClient, follow, inOAuthFlow } from "@/lib/auth-client";
import { Progress } from "@/shell";

// Sign in, or create an account (which also creates your personal company).
// `onSignedIn` lets another page (the invitation page) take over once the
// person is signed in, instead of showing "You're signed in".
export function SignIn({ onSignedIn, intro }: { onSignedIn?: () => void; intro?: string } = {}) {
  const [mode, setMode] = useState<"sign-in" | "sign-up">("sign-in");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [show, setShow] = useState(false);
  const [done, setDone] = useState(false);
  const flow = inOAuthFlow();
  const signUp = mode === "sign-up";

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    const form = new FormData(event.currentTarget);
    const email = String(form.get("email")).trim();
    const password = String(form.get("password"));
    const result =
      mode === "sign-in"
        ? await authClient.signIn.email({ email, password })
        : await authClient.signUp.email({ email, password, name: String(form.get("name")).trim() || email });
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
      <>
        <h1>You're signed in</h1>
        <p className="lede">Connect Stockroom from Claude or ChatGPT to ask about your sales there.</p>
      </>
    );
  }

  return (
    <>
      {flow && <Progress step={1} />}
      <h1>{signUp ? "Create an account" : "Sign in"}</h1>
      <p className="lede">
        {intro ??
          (signUp
            ? "Your account comes with its own company. You can invite your team later."
            : flow
              ? "Sign in so your AI assistant can use your sales data."
              : "Sign in to manage your Stockroom team.")}
      </p>
      <form onSubmit={onSubmit}>
        {signUp && (
          <label className="field">
            <span>Name</span>
            <input name="name" autoComplete="name" maxLength={80} required />
          </label>
        )}
        <label className="field">
          <span>Email</span>
          <input name="email" type="email" autoComplete="email" required maxLength={254} />
        </label>
        <label className="field">
          <span>Password</span>
          <span className="control">
            <input
              name="password"
              type={show ? "text" : "password"}
              autoComplete={signUp ? "new-password" : "current-password"}
              required
              minLength={12}
              maxLength={128}
            />
            <button
              className="reveal"
              type="button"
              aria-label={show ? "Hide password" : "Show password"}
              onClick={() => setShow(!show)}
            >
              {show ? "Hide" : "Show"}
            </button>
          </span>
        </label>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button className={busy ? "btn btn-primary is-busy" : "btn btn-primary"} type="submit" disabled={busy}>
          {signUp ? "Create account" : "Continue"}
          <span className="arrow" aria-hidden="true">
            →
          </span>
        </button>
      </form>
      <p className="switch">
        {signUp ? "Have an account? " : "No account? "}
        <button
          className="link"
          type="button"
          onClick={() => {
            setError(null);
            setMode(signUp ? "sign-in" : "sign-up");
          }}
        >
          {signUp ? "Sign in" : "Create one"}
        </button>
      </p>
    </>
  );
}
