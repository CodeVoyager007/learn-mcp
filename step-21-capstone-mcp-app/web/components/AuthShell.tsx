import type { ReactNode } from "react";
import { authClient } from "@/lib/auth-client";

// The shell of the connect pages, the same "monogram" look as step 7: one
// centered column on near-black, an outlined "S" watermark and a crimson "S"
// logo. The styles live in web/index.css, scoped to .mono. Sign-out is in the
// foot, so someone on the wrong account can switch without hunting for it.
export function AuthShell({ step, children }: { step?: 1 | 2 | 3; children: ReactNode }) {
  const { data: session } = authClient.useSession();

  async function signOut() {
    await authClient.signOut();
    window.location.assign("/sign-in");
  }

  return (
    <div className="mono">
      <div className="watermark" aria-hidden="true">
        S
      </div>
      <header>
        <a className="monogram" href="/sign-in" aria-label="Stockroom">
          S
        </a>
      </header>
      <main>
        <div className="column">
          {step && (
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
          )}
          {children}
        </div>
      </main>
      {session && (
        <footer className="foot">
          <span>{session.user.email}</span>
          <button type="button" className="link" onClick={() => void signOut()}>
            Sign out
          </button>
        </footer>
      )}
    </div>
  );
}
