// The pages a person sees while connecting Stockroom to Claude or ChatGPT,
// and (step 20) their account and billing page.
// A handful of pages, so a plain switch on the path instead of a router library.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { SignIn } from "./pages/SignIn";
import { SelectCompany } from "./pages/SelectCompany";
import { Consent } from "./pages/Consent";
import { AcceptInvitation } from "./pages/AcceptInvitation";
import { Account } from "./pages/Account";
import { Imports } from "./pages/Imports";
import { authClient, inOAuthFlow } from "./lib/auth-client";

// Step 20: before, "/" always showed the sign-in form, even to someone
// already signed in (the design's report). Now: signed in -> the account page;
// not signed in -> sign in, then the account page. Inside a connect flow
// from Claude or ChatGPT the sign-in form stays, because that flow decides
// where to go next.
// Step 21: where to go after signing in, for the two signed-in pages a chat
// links to (the printable PO and the import upload). Only our own paths.
function nextPath(): string | null {
  const next = new URLSearchParams(window.location.search).get("next");
  return next && /^\/(po\/|imports\?)/.test(next) ? next : null;
}

// The account and imports pages keep the app theme; the connect pages draw
// their own full-page shell (web/components/AuthShell.tsx).
function Centered({ children }: { children: React.ReactNode }) {
  return (
    <main className="flex min-h-svh items-center justify-center p-6">
      <div className="w-full max-w-md">{children}</div>
    </main>
  );
}

function Home() {
  const { data: session, isPending, refetch } = authClient.useSession();
  if (inOAuthFlow()) return <SignIn />;
  if (isPending) return <Centered><p className="text-sm text-muted-foreground">Loading…</p></Centered>;
  const next = nextPath();
  if (session && next) {
    window.location.assign(next);
    return <Centered><p className="text-sm text-muted-foreground">Opening…</p></Centered>;
  }
  if (!session) return <SignIn onSignedIn={() => void refetch()} intro="Sign in or create an account to see your companies, plans and billing." />;
  return <Centered><Account /></Centered>;
}

// The upload page needs a signed-in person; send them through sign-in and back.
function SignedIn({ children }: { children: React.ReactNode }) {
  const { data: session, isPending } = authClient.useSession();
  if (isPending) return <Centered><p className="text-sm text-muted-foreground">Loading…</p></Centered>;
  if (!session) {
    window.location.assign(`/?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
    return <Centered><p className="text-sm text-muted-foreground">Sign in first…</p></Centered>;
  }
  return <Centered>{children}</Centered>;
}

const TITLES: Record<string, string> = {
  "/select-company": "Stockroom: choose a company",
  "/consent": "Stockroom: allow an app",
  "/accept-invitation": "Stockroom: invitation",
  "/imports": "Stockroom: imports",
};

function Page() {
  document.title = TITLES[window.location.pathname] ?? "Stockroom";
  switch (window.location.pathname) {
    case "/select-company":
      return <SelectCompany />;
    case "/consent":
      return <Consent />;
    case "/accept-invitation":
      return <AcceptInvitation />;
    case "/imports":
      return (
        <SignedIn>
          <Imports />
        </SignedIn>
      );
    default:
      return <Home />;
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Page />
  </StrictMode>,
);
