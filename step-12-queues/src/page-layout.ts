// The shared shell for the sign-in pages ("monogram" style): one centered
// column on near-black, ivory text, a huge outlined serif "S" bleeding off the
// top-right corner, and a small crimson "S" monogram as the logo. Cormorant
// Garamond for headings and Inter for body text, both served by this Worker
// (src/fonts.ts), so the pages load nothing from other sites.
import { FONT_FACES } from "./fonts";

export interface PageParts {
  title: string;
  body: string;
  script: string;
  // Which step of the connect flow this is (sign in, company, allow), if any.
  step?: 1 | 2 | 3;
  // Shown at the foot of the page with a sign-out link when someone is signed in.
  signedInAs?: string;
}


const CSS = `
${FONT_FACES}
:root {
  --bg: #0a0a0a; --ivory: #f2efe9; --muted: #6e6b66; --line: #2e2c2a;
  --crimson: #b0132e; --crimson-soft: #d04a5e; --watermark: #4a0e19;
  --serif: "Cormorant Garamond", "Cormorant", Garamond, "Times New Roman", serif;
  --sans: "Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif;
  --ease: cubic-bezier(.2, .7, .2, 1);
  color-scheme: dark;
}
* { box-sizing: border-box; }
html, body { margin: 0; min-height: 100%; }
body {
  position: relative; overflow-x: hidden;
  background: var(--bg); color: var(--ivory);
  font: 400 15px/1.65 var(--sans);
  -webkit-font-smoothing: antialiased; text-rendering: optimizeLegibility;
  display: flex; flex-direction: column; min-height: 100vh;
}

/* The watermark: a huge outlined "S", no fill, bleeding off the top right. */
.watermark {
  position: fixed; top: -0.2em; right: -0.06em; z-index: 0; pointer-events: none; user-select: none;
  font: 400 min(118vh, 1100px)/1 var(--serif);
  color: transparent; -webkit-text-stroke: 1px var(--watermark);
}
@media (max-width: 640px) { .watermark { font-size: 95vw; top: -0.18em; right: -0.1em; } }

header, main, .foot { position: relative; z-index: 1; }
header { padding: 32px 40px; }
.monogram { display: inline-block; font: 500 34px/1 var(--serif); color: var(--crimson); text-decoration: none; }
.monogram:focus-visible { outline: 1px solid var(--crimson); outline-offset: 6px; }
main { flex: 1; display: flex; justify-content: center; padding: 8vh 24px 72px; }
.column { width: 100%; max-width: 400px; animation: fade .6s var(--ease) both; }
@keyframes fade { from { opacity: 0; } to { opacity: 1; } }

/* Connect-flow progress: three thin lines, the reached ones in ivory. */
.progress { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin: 0 0 48px; }
.progress span { height: 1px; background: var(--line); }
.progress span.on { background: var(--ivory); }

h1 { margin: 0 0 14px; font: 500 46px/1.05 var(--serif); letter-spacing: -.005em; color: var(--ivory); }
.lede { margin: 0 0 44px; color: var(--muted); }
.lede strong { color: var(--ivory); font-weight: 500; }

form { display: grid; gap: 22px; }
.field { display: grid; gap: 8px; }
.field > span { font-size: 13px; font-weight: 500; color: var(--muted); }
.control { position: relative; }
input, select {
  width: 100%; font: inherit; color: var(--ivory); background: transparent;
  border: 1px solid var(--line); border-radius: 0; padding: 12px 14px; height: 50px;
  transition: border-color .2s var(--ease);
}
input:hover, select:hover { border-color: #4a4744; }
input:focus, select:focus { outline: none; border-color: var(--crimson); }
input:-webkit-autofill { -webkit-text-fill-color: var(--ivory); box-shadow: 0 0 0 1000px var(--bg) inset; caret-color: var(--ivory); }
select {
  appearance: none; -webkit-appearance: none; padding-right: 40px; cursor: pointer;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6' viewBox='0 0 10 6'%3E%3Cpath d='M1 1l4 4 4-4' fill='none' stroke='%236e6b66' stroke-width='1.2'/%3E%3C/svg%3E");
  background-repeat: no-repeat; background-position: right 16px center;
}
select option { background: #141414; color: var(--ivory); }
.reveal { position: absolute; right: 1px; top: 1px; bottom: 1px; border: 0; background: none; font: inherit; font-size: 13px; font-weight: 500; color: var(--muted); padding: 0 14px; cursor: pointer; transition: color .2s; }
.reveal:hover { color: var(--ivory); }
.control input { padding-right: 64px; }

.btn {
  position: relative; display: inline-flex; align-items: center; justify-content: center; gap: 10px;
  font: inherit; font-weight: 500; border-radius: 0; height: 52px; padding: 0 22px; cursor: pointer;
  border: 1px solid transparent; transition: background-color .2s var(--ease), border-color .2s var(--ease), color .2s var(--ease);
}
.btn:focus-visible, .link:focus-visible, .reveal:focus-visible { outline: 1px solid var(--crimson); outline-offset: 3px; }
.btn-primary { background: var(--ivory); color: #0a0a0a; margin-top: 12px; }
.btn-primary:hover { background: #ffffff; }
.arrow { color: var(--crimson); font-size: 16px; transition: transform .2s var(--ease); }
.btn-primary:hover .arrow { transform: translateX(3px); }
.btn-quiet { background: transparent; color: var(--ivory); border-color: var(--line); }
.btn-quiet:hover { border-color: #4a4744; }
.btn:disabled { cursor: progress; }
.is-busy { color: transparent !important; }
.is-busy .arrow { color: transparent; }
.is-busy::after { content: ""; position: absolute; inset: 0; margin: auto; width: 14px; height: 14px; border-radius: 50%; border: 1px solid rgba(10,10,10,.25); border-top-color: #0a0a0a; animation: spin .8s linear infinite; }
.btn-quiet.is-busy::after { border-color: rgba(242,239,233,.25); border-top-color: var(--ivory); }
@keyframes spin { to { transform: rotate(360deg); } }
.actions { display: grid; grid-template-columns: 1fr 2fr; gap: 12px; margin-top: 12px; }
.actions .btn-primary { margin-top: 0; }

.link { background: none; border: 0; padding: 0; font: inherit; font-weight: 500; color: var(--crimson-soft); cursor: pointer; text-decoration: none; transition: color .2s; }
.link:hover { color: #e06a7c; text-decoration: underline; text-underline-offset: 4px; text-decoration-thickness: 1px; }
.switch { margin: 32px 0 0; color: var(--muted); font-size: 14px; }
.error { margin: 0; padding: 2px 0 2px 12px; border-left: 1px solid var(--crimson); color: var(--crimson-soft); font-size: 14px; }

/* Company list: thin rows, a thin circle that fills with crimson. */
.choices { border: 0; margin: 0; padding: 0; border-top: 1px solid var(--line); }
.choice { display: flex; align-items: center; gap: 16px; padding: 18px 2px; border-bottom: 1px solid var(--line); cursor: pointer; transition: background-color .2s var(--ease); }
.choice:hover { background: rgba(242,239,233,.02); }
.choice input { appearance: none; -webkit-appearance: none; flex: none; width: 16px; height: 16px; padding: 0; margin: 0; border: 1px solid #4a4744; border-radius: 50%; display: grid; place-items: center; cursor: pointer; }
.choice input::after { content: ""; width: 8px; height: 8px; border-radius: 50%; background: var(--crimson); transform: scale(0); transition: transform .2s var(--ease); }
.choice input:checked { border-color: var(--crimson); }
.choice input:checked::after { transform: scale(1); }
.choice input:focus-visible { outline: 1px solid var(--crimson); outline-offset: 3px; }
.choice-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.role { flex: none; font-size: 13px; color: var(--muted); }

.scopes { margin: -20px 0 36px; padding: 0; list-style: none; color: var(--muted); font-size: 14px; }
.scopes li { padding: 6px 0 6px 18px; position: relative; }
.scopes li::before { content: ""; position: absolute; left: 0; top: 50%; width: 6px; height: 1px; background: var(--muted); }

.result { margin-top: 40px; padding-top: 28px; border-top: 1px solid var(--line); animation: fade .4s var(--ease) both; }
.result-label { margin: 0 0 10px; font-size: 13px; color: var(--muted); }
.result-label strong { color: var(--ivory); font-weight: 500; }
.copy { display: grid; grid-template-columns: 1fr auto; gap: 8px; }
.copy .btn { height: 50px; }
.hint { margin: 12px 0 0; color: var(--muted); font-size: 13px; }

.foot { display: flex; justify-content: center; gap: 16px; padding: 0 24px 40px; font-size: 13px; color: var(--muted); }
.foot .link { font-size: 13px; }
[hidden] { display: none !important; }
@media (max-width: 640px) { header { padding: 24px; } main { padding-top: 4vh; } h1 { font-size: 40px; } }
@media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation: none !important; transition: none !important; } }
`;

function progress(step: 1 | 2 | 3): string {
  const bars = [1, 2, 3].map((n) => `<span${n <= step ? ' class="on"' : ""}></span>`).join("");
  return `<div class="progress" role="progressbar" aria-label="Connecting, step ${step} of 3" aria-valuemin="1" aria-valuemax="3" aria-valuenow="${step}">${bars}</div>`;
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

// Sign-out lives in the shell, so a person on the wrong account (say, an
// invite for another email) can switch without hunting for it.
const SIGN_OUT_SCRIPT = `
const so = document.getElementById("sign-out");
if (so) so.addEventListener("click", async () => {
  so.disabled = true;
  await fetch("/api/auth/sign-out", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}", credentials: "same-origin" });
  location.assign("/sign-in");
});`;

export function layout(parts: PageParts, nonce: string): string {
  const foot = parts.signedInAs
    ? `<footer class="foot"><span>${escapeHtml(parts.signedInAs)}</span><button class="link" type="button" id="sign-out">Sign out</button></footer>`
    : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta name="theme-color" content="#0a0a0a">
<title>${escapeHtml(parts.title)} · Stockroom</title>
<style nonce="${nonce}">${CSS}</style>
</head>
<body>
<div class="watermark" aria-hidden="true">S</div>
<header><a class="monogram" href="/sign-in" aria-label="Stockroom">S</a></header>
<main><div class="column">${parts.step ? progress(parts.step) : ""}${parts.body}</div></main>
${foot}
<script nonce="${nonce}">${SIGN_OUT_SCRIPT}${parts.script}</script>
</body>
</html>`;
}
