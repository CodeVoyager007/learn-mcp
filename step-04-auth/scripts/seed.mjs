// Seeds a running local server with two demo users for trying the flow:
//
//   alice@stockroom.test  admin of "Alice's company"
//   bob@stockroom.test    admin of his own company, and a MEMBER of Alice's
//
// So Bob sees the company picker when he connects, and can try the admin
// tool as a member. Both use the dev password below.
//
// Usage, with `npm run dev` running in another terminal:
//   npm run seed
//
// It talks to the server over HTTP like a browser would (sign up, invite,
// accept), so it exercises the real endpoints. It refuses to run against
// anything but localhost: these are dev-only accounts.

const BASE = process.env.SEED_URL ?? "http://localhost:8787";
const PASSWORD = "stockroom-dev-only-1"; // dev-only test value, never a real password

const { hostname } = new URL(BASE);
if (!["localhost", "127.0.0.1", "[::1]"].includes(hostname)) {
  console.error(`Refusing to seed ${BASE}: the seed script only runs against localhost.`);
  process.exit(1);
}

// A tiny cookie jar per user, so each one keeps their own session.
function client() {
  let cookie = "";
  return async function call(path, body) {
    const res = await fetch(BASE + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", Origin: BASE, ...(cookie && { Cookie: cookie }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const setCookies = res.headers.getSetCookie?.() ?? [];
    if (setCookies.length) cookie = setCookies.map((c) => c.split(";")[0]).join("; ");
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(`${path}: ${res.status} ${JSON.stringify(data)}`);
    return data;
  };
}

async function signUpOrIn(call, name, email) {
  try {
    await call("/api/auth/sign-up/email", { name, email, password: PASSWORD });
    console.log(`created ${email}`);
  } catch {
    await call("/api/auth/sign-in/email", { email, password: PASSWORD });
    console.log(`signed in ${email} (already existed)`);
  }
}

const alice = client();
const bob = client();
await signUpOrIn(alice, "Alice", "alice@stockroom.test");
await signUpOrIn(bob, "Bob", "bob@stockroom.test");

const aliceOrgs = await alice("/api/auth/organization/list");
const aliceOrg = aliceOrgs[0];
const members = await alice(`/api/auth/organization/list-members?organizationId=${encodeURIComponent(aliceOrg.id)}`);
const alreadyIn = (members.members ?? members).some((m) => m.user?.email === "bob@stockroom.test");

if (alreadyIn) {
  console.log(`bob is already in ${aliceOrg.name}`);
} else {
  const invite = await alice("/api/auth/organization/invite-member", {
    email: "bob@stockroom.test",
    role: "member",
    organizationId: aliceOrg.id,
  });
  await bob("/api/auth/organization/accept-invitation", { invitationId: invite.id });
  console.log(`bob joined ${aliceOrg.name} as a member`);
}

console.log(`\nDone. Sign in at ${BASE}/sign-in with either email and the dev password in scripts/seed.mjs.`);
