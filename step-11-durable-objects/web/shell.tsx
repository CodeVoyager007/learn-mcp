// The frame every page sits in, and the small pieces they share: the step
// lines of the connect flow, and the foot that says who is signed in and
// offers a way out. Same shell, type and colours as the step 9 pages.
import { authClient } from "@/lib/auth-client";

// Three thin lines under the header; the ones reached turn ivory.
export function Progress({ step }: { step: 1 | 2 | 3 }) {
  return (
    <div
      className="progress"
      role="progressbar"
      aria-label={`Connecting, step ${step} of 3`}
      aria-valuemin={1}
      aria-valuemax={3}
      aria-valuenow={step}
    >
      {[1, 2, 3].map((n) => (
        <span key={n} className={n <= step ? "on" : undefined} />
      ))}
    </div>
  );
}

// Shown once someone is signed in, so a person on the wrong account (say, an
// invitation sent to another email) can switch without hunting for a link.
export function Foot() {
  const { data } = authClient.useSession();
  if (!data?.user) return null;
  return (
    <footer className="foot">
      <span>{data.user.email}</span>
      <button className="link" type="button" onClick={signOut}>
        Sign out
      </button>
    </footer>
  );
}

// A plain fetch, not authClient.signOut: inside an OAuth flow the signed
// client request can be answered by re-running authorize, and the person
// would land back on the page they were leaving.
async function signOut() {
  await fetch("/api/auth/sign-out", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
    credentials: "same-origin",
  });
  window.location.assign("/sign-in");
}
