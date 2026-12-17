// The browser pages of the connect flow: sign in, pick a company, consent,
// plus invite and accept-invite for adding a second user to a company.
//
// They are plain server-rendered HTML with one small script each, so the
// Worker ships no UI framework. All the real decisions (passwords, sessions,
// which company, consent) happen in Better Auth's API; these pages only
// collect input and post it there.
import { getAuth } from "./auth";
import { AUTH_BASE_PATH, PAGES } from "./auth-config";
import { layout, type PageParts } from "./page-layout";

interface OrgRow {
  id: string;
  name: string;
  role: string;
}

async function companiesOf(db: D1Database, userId: string): Promise<OrgRow[]> {
  const { results } = await db
    .prepare(
      `SELECT o.id AS id, o.name AS name, m.role AS role
       FROM member m JOIN organization o ON o.id = m.organizationId
       WHERE m.userId = ? ORDER BY o.name`,
    )
    .bind(userId)
    .all<OrgRow>();
  return results;
}

async function sessionOf(request: Request) {
  return getAuth().api.getSession({ headers: request.headers });
}

// Only same-site paths are allowed as a "next" target, so a crafted link
// can't use our sign-in page to bounce someone to another site.
function safeNext(raw: string | null, fallback: string): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\")) return fallback;
  return raw;
}

function redirect(to: string): Response {
  return new Response(null, { status: 303, headers: { Location: to } });
}

const isAdmin = (role: string) => role.split(",").map((r) => r.trim()).includes("admin");

export async function handlePage(request: Request, env: Env): Promise<Response | null> {
  if (request.method !== "GET") return null;
  const url = new URL(request.url);

  switch (url.pathname) {
    case "/":
      return redirect(PAGES.signIn);

    case PAGES.signIn: {
      // Better Auth adds a signed query (with `sig`) when it sends a client's
      // user here mid-connect; otherwise this is a plain visit.
      const inConnectFlow = url.searchParams.has("sig");
      return render(signInPage(safeNext(url.searchParams.get("next"), "/invite"), inConnectFlow));
    }

    case PAGES.selectCompany: {
      const session = await sessionOf(request);
      if (!session) return redirect(`${PAGES.signIn}${url.search}`);
      const companies = await companiesOf(env.AUTH_DB, session.user.id);
      return render(selectCompanyPage(companies, session.user.email));
    }

    case PAGES.consent: {
      const session = await sessionOf(request);
      if (!session) return redirect(`${PAGES.signIn}${url.search}`);
      const clientId = url.searchParams.get("client_id") ?? "";
      const client = await env.AUTH_DB.prepare("SELECT name FROM oauthClient WHERE clientId = ?")
        .bind(clientId)
        .first<{ name: string | null }>();
      const companies = await companiesOf(env.AUTH_DB, session.user.id);
      const activeId = (session.session as Record<string, unknown>).activeOrganizationId;
      const company = companies.find((c) => c.id === activeId) ?? (companies.length === 1 ? companies[0] : undefined);
      const scopes = (url.searchParams.get("scope") ?? "").split(" ").filter(Boolean);
      return render(consentPage(client?.name || "An AI app", company?.name ?? null, scopes, session.user.email));
    }

    case "/invite": {
      const session = await sessionOf(request);
      if (!session) return redirect(`${PAGES.signIn}?next=/invite`);
      const adminOf = (await companiesOf(env.AUTH_DB, session.user.id)).filter((c) => isAdmin(c.role));
      return render(invitePage(adminOf, session.user.email));
    }

    case "/accept-invite": {
      const id = url.searchParams.get("id") ?? "";
      const session = await sessionOf(request);
      if (!session) return redirect(`${PAGES.signIn}?next=${encodeURIComponent(`/accept-invite?id=${id}`)}`);
      return render(acceptInvitePage(id, session.user.email));
    }

    default:
      return null;
  }
}

export function render(parts: PageParts): Response {
  const nonce = crypto.randomUUID().replace(/-/g, "");
  return new Response(layout(parts, nonce), {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      // Only our own inline script, styles and fonts load, the page can't be framed
      // (clickjacking a consent button), and forms only post to us.
      "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; font-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    },
  });
}

// ---------- page bodies ----------

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

// Shared client helpers, injected into every page's script.
// `oauthQuery()` is the signed query Better Auth put on this page's URL. We
// send it back with each call so Better Auth can resume the OAuth flow; it
// checks the signature, so a tampered query is refused.
const ARROW = '<span class="arrow" aria-hidden="true">→</span>';

const CLIENT_HELPERS = `
const API = ${JSON.stringify(AUTH_BASE_PATH)};
function oauthQuery() { const q = location.search.slice(1); return new URLSearchParams(q).has("sig") ? q : undefined; }
async function call(path, body) {
  const res = await fetch(API + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ ...body, oauth_query: oauthQuery() }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || data.error_description || data.error || "Something went wrong. Please try again.");
  return data;
}
function follow(data, fallback) { location.assign(data && data.url ? data.url : fallback); }
function busy(form, on) { form.querySelectorAll("button[type=submit], .actions button").forEach(b => { b.disabled = on; b.classList.toggle("is-busy", on); }); }
function showError(form, err) { const el = form.querySelector(".error"); el.hidden = true; void el.offsetWidth; el.textContent = err.message; el.hidden = false; }
`;

function signInPage(next: string, inConnectFlow: boolean): PageParts {
  return {
    title: "Sign in",
    step: inConnectFlow ? 1 : undefined,
    body: `
  <h1 data-mode-text="Sign in|Create an account">Sign in</h1>
  <p class="lede" data-mode-text="${inConnectFlow ? "Sign in so your AI assistant can work in your stockroom." : "Sign in to manage your Stockroom team."}|Your account comes with its own company. You can invite your team later.">${inConnectFlow ? "Sign in so your AI assistant can use your sales data." : "Sign in to manage your Stockroom team."}</p>
  <form id="auth" novalidate>
    <label class="field" data-signup hidden><span>Name</span>
      <input name="name" autocomplete="name" maxlength="80"></label>
    <label class="field"><span>Email</span>
      <input name="email" type="email" autocomplete="email" required maxlength="254"></label>
    <label class="field"><span>Password</span>
      <span class="control"><input name="password" type="password" autocomplete="current-password" required minlength="10" maxlength="128">
      <button class="reveal" type="button" id="reveal" aria-label="Show password">Show</button></span></label>
    <p class="error" role="alert" hidden></p>
    <button class="btn btn-primary" type="submit"><span data-mode-text="Continue|Create account">Continue</span>${ARROW}</button>
  </form>
  <p class="switch"><span data-mode-text="No account?|Have an account?">No account?</span>
    <button class="link" type="button" id="toggle" data-mode-text="Create one|Sign in">Create one</button></p>`,
    script: `${CLIENT_HELPERS}
const form = document.getElementById("auth");
let signup = false;
function setMode(s) {
  signup = s;
  document.querySelectorAll("[data-signup]").forEach(el => el.hidden = !s);
  document.querySelectorAll("[data-mode-text]").forEach(el => { el.textContent = el.dataset.modeText.split("|")[s ? 1 : 0]; });
  form.password.autocomplete = s ? "new-password" : "current-password";
  form.querySelector(".error").hidden = true;
  (s ? form.name : form.email).focus();
}
document.getElementById("toggle").addEventListener("click", () => setMode(!signup));
const reveal = document.getElementById("reveal");
reveal.addEventListener("click", () => {
  const show = form.password.type === "password";
  form.password.type = show ? "text" : "password";
  reveal.textContent = show ? "Hide" : "Show";
  reveal.setAttribute("aria-label", show ? "Hide password" : "Show password");
});
form.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!form.email.value.trim() || form.password.value.length < 10) {
    showError(form, new Error("Enter your email and a password of at least 10 characters."));
    return;
  }
  busy(form, true);
  try {
    const body = { email: form.email.value.trim(), password: form.password.value };
    if (signup) body.name = form.name.value.trim() || body.email;
    const data = await call(signup ? "/sign-up/email" : "/sign-in/email", body);
    follow(data, ${JSON.stringify(next)});
  } catch (err) { showError(form, err); busy(form, false); }
});`,
  };
}

function selectCompanyPage(companies: OrgRow[], email: string): PageParts {
  const items = companies
    .map(
      (c, i) => `
    <label class="choice">
      <input type="radio" name="org" value="${esc(c.id)}" ${i === 0 ? "checked" : ""}>
      <span class="choice-title">${esc(c.name)}</span>
      <span class="role">${isAdmin(c.role) ? "Admin" : "Member"}</span>
    </label>`,
    )
    .join("");
  return {
    title: "Choose a company",
    step: 2,
    signedInAs: email,
    body: `
  <h1>Choose a company</h1>
  <p class="lede">This connection will only see that company's stockroom.</p>
  <form id="pick">
    <fieldset class="choices"><legend hidden>Company</legend>${items}</fieldset>
    <p class="error" role="alert" hidden></p>
    <button class="btn btn-primary" type="submit">Continue${ARROW}</button>
  </form>`,
    script: `${CLIENT_HELPERS}
const form = document.getElementById("pick");
form.addEventListener("submit", async (e) => {
  e.preventDefault();
  busy(form, true);
  try {
    // Better Auth checks the user really belongs to this company.
    await call("/organization/set-active", { organizationId: form.org.value });
    const data = await call("/oauth2/continue", { postLogin: true });
    follow(data, "/");
  } catch (err) { showError(form, err); busy(form, false); }
});`,
  };
}

const SCOPE_TEXT: Record<string, string> = {
  openid: "Confirm who you are",
  profile: "See your name",
  email: "See your email address",
  offline_access: "Stay connected until you disconnect it",
  // Step 16: what the app may do with your company's data.
  "stock:read": "Read your company's stock, suppliers and purchase orders",
  "stock:write": "Make changes you ask for, such as recording stock or drafting a purchase order (approvals and anything destructive still ask you first)",
};

function consentPage(clientName: string, companyName: string | null, scopes: string[], email: string): PageParts {
  const list = scopes.map((s) => `<li>${esc(SCOPE_TEXT[s] ?? s)}</li>`).join("");
  return {
    title: "Allow access",
    step: 3,
    signedInAs: email,
    body: `
  <h1>Allow ${esc(clientName)}?</h1>
  <p class="lede">${esc(clientName)} will be able to read your stockroom data in ${companyName ? `<strong>${esc(companyName)}</strong>` : "this company"}.</p>
  <ul class="scopes" aria-label="It can also">${list}</ul>
  <form id="consent">
    <p class="error" role="alert" hidden></p>
    <div class="actions">
      <button class="btn btn-quiet" type="button" id="deny">Deny</button>
      <button class="btn btn-primary" type="submit">Allow${ARROW}</button>
    </div>
  </form>`,
    script: `${CLIENT_HELPERS}
const form = document.getElementById("consent");
async function answer(accept) {
  busy(form, true);
  try { follow(await call("/oauth2/consent", { accept }), "/"); }
  catch (err) { showError(form, err); busy(form, false); }
}
form.addEventListener("submit", (e) => { e.preventDefault(); answer(true); });
document.getElementById("deny").addEventListener("click", () => answer(false));`,
  };
}

function invitePage(adminOf: OrgRow[], email: string): PageParts {
  if (adminOf.length === 0) {
    return {
      title: "Invite a teammate",
      signedInAs: email,
      body: `<h1>Only admins can invite</h1>
      <p class="lede">Ask an admin of your company to invite people.</p>`,
      script: "",
    };
  }
  const options = adminOf.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join("");
  return {
    title: "Invite a teammate",
    signedInAs: email,
    body: `
  <h1>Invite a teammate</h1>
  <p class="lede">Create a private link that only their email can accept.</p>
  <form id="invite" novalidate>
    <label class="field"><span>Company</span><select name="org">${options}</select></label>
    <label class="field"><span>Email</span><input name="email" type="email" required maxlength="254" autocomplete="off"></label>
    <label class="field"><span>Role</span><select name="role"><option value="member">Staff</option><option value="admin">Manager</option></select></label>
    <p class="error" role="alert" hidden></p>
    <button class="btn btn-primary" type="submit">Create link${ARROW}</button>
  </form>
  <div class="result" id="result" hidden>
    <p class="result-label">Link for <strong id="for"></strong></p>
    <div class="copy"><input id="link" readonly aria-label="Invite link"><button class="btn btn-quiet" type="button" id="copy">Copy</button></div>
    <p class="hint">It works once and expires in 48 hours.</p>
  </div>`,
    script: `${CLIENT_HELPERS}
const form = document.getElementById("invite");
form.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!form.email.checkValidity() || !form.email.value.trim()) { showError(form, new Error("Enter a valid email address.")); return; }
  busy(form, true);
  try {
    const inv = await call("/organization/invite-member", { email: form.email.value.trim(), role: form.role.value, organizationId: form.org.value });
    document.getElementById("link").value = location.origin + "/accept-invite?id=" + encodeURIComponent(inv.id);
    document.getElementById("for").textContent = inv.email;
    const result = document.getElementById("result");
    result.hidden = true; void result.offsetWidth; result.hidden = false;
    form.querySelector(".error").hidden = true;
    form.email.value = "";
  } catch (err) { showError(form, err); }
  busy(form, false);
});
document.getElementById("copy").addEventListener("click", async (e) => {
  const link = document.getElementById("link");
  try { await navigator.clipboard.writeText(link.value); } catch { link.select(); }
  e.target.textContent = "Copied";
  setTimeout(() => e.target.textContent = "Copy", 1600);
});`,
  };
}

function acceptInvitePage(id: string, email: string): PageParts {
  return {
    title: "Join a company",
    signedInAs: email,
    body: `
  <h1 id="heading">Join a company</h1>
  <p class="lede" id="details">Checking your invite…</p>
  <form id="accept" hidden>
    <p class="error" role="alert" hidden></p>
    <button class="btn btn-primary" type="submit">Accept invite${ARROW}</button>
  </form>`,
    script: `${CLIENT_HELPERS}
const id = ${JSON.stringify(id)};
const form = document.getElementById("accept");
const details = document.getElementById("details");
(async () => {
  const res = await fetch(API + "/organization/get-invitation?id=" + encodeURIComponent(id), { credentials: "same-origin", headers: { Accept: "application/json" } });
  const inv = await res.json().catch(() => null);
  if (!res.ok || !inv) {
    document.getElementById("heading").textContent = "This invite isn't for this account";
    details.textContent = "It may have expired or been used, or it was sent to a different email. Sign out and sign in with the invited email to try again.";
    return;
  }
  document.getElementById("heading").textContent = "Join " + inv.organizationName;
  details.textContent = inv.inviterEmail + " invited you to join as " + (inv.role === "admin" ? "a manager" : "staff") + ".";
  form.hidden = false;
})();
form.addEventListener("submit", async (e) => {
  e.preventDefault();
  busy(form, true);
  try {
    await call("/organization/accept-invitation", { invitationId: id });
    document.getElementById("heading").textContent = "You're in";
    details.textContent = "Connect Stockroom from Claude or ChatGPT and choose this company when asked.";
    form.hidden = true;
  } catch (err) { showError(form, err); busy(form, false); }
});`,
  };
}
