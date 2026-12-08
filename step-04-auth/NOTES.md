**Live `/mcp` URL:** https://learn-mcp-step-04.ayeshamughal2162.workers.dev/mcp

# Step 04 notes: auth with Better Auth and D1

**Defence video:** [Step 04 defence recording](https://drive.google.com/file/d/1RC48urO_ex8AcrXQ7eUsUUbtTOsnW84f/view?usp=drive_link)

## What this step adds

- Better Auth is the OAuth server, inside the same Worker. Its data (users, sessions, companies, members, OAuth clients, tokens, signing keys) lives in D1 (`AUTH_DB`), and only auth data goes there.
- `/mcp` needs a valid access token. A missing or bad token gets a 401 whose `WWW-Authenticate` header points to `/.well-known/oauth-protected-resource/mcp`, which names our auth server. That is how Claude and ChatGPT find where to sign in.
- Every user belongs to a company with a role (`admin` or `member`). Signing up creates a personal company with you as its admin.
- Notes are stored per company and per user: `org:<orgId>:user:<userId>:note:<noteId>`.
- New admin-only tool: `list_company_members`. Members get a clear "Forbidden (403)" tool error.
- Sign-in, company picker, consent, invite and accept-invite pages, in the Stockroom brand.

## Where the tenant comes from (tenant isolation)

1. While connecting, after sign-in, a user with more than one company **must** pick one (the picker always shows on a fresh connect, so a company left active from an earlier visit is never chosen silently).
2. Better Auth stores that choice as the consent's *reference id*. It travels with the authorization code and the refresh token.
3. `customAccessTokenClaims` copies it into the access token as `org_id`. It re-checks membership at issue time, so a removed user can't refresh their way back in.
4. On **every** `/mcp` request, `resolveTenant` reads `sub` and `org_id` from the verified token and looks up the membership and role in D1. No membership means 403. The role is never taken from the token, so a demotion or removal takes effect on the next call.
5. The tenant goes to the server factory, which builds a `NoteStore` whose key prefix comes from the tenant. No tool, resource or prompt takes a company or user id as input.

Tests that prove it (`test/tenant.test.ts`): forged `org_id` (signature breaks), wrong audience, no company claim, a company the user isn't in, Bob can't list/read/delete/attach Alice's note, one person's notes stay apart across their own two companies, member gets 403 from the admin tool, demotion and removal apply on the next call with the same token.

## A change I made to what was there

Step 3's `note://{id}` resource read KV directly by id. Scoping only the tools would have left a hole: anyone who learned an id could read the note as a resource. The resource now goes through the same tenant-scoped `NoteStore` as the tools, and a test checks Bob can't read Alice's note as a resource.

## List-changed notifications: removed for now

Step 3 sent `notifications/resources/list_changed` through the SDK's in-memory notifier, which broadcasts to every listener. With many companies on one server, that would tell company B whenever company A changed a note. Rather than half-scope it, it's removed in this step. It comes back, scoped per user, with **Durable Objects in step 11**.

## Client registration: CIMD and DCR

- **CIMD** (Client ID Metadata Documents, preferred by the 2026-07-28 spec) is on through `@better-auth/cimd`. When a client's `client_id` is a URL, our server fetches its metadata from that URL.
- **DCR** (Dynamic Client Registration) is on as the fallback the spec still allows.
- **What Claude and ChatGPT actually used: CIMD, both of them.** DCR was never used. From the live D1 (`SELECT name, clientDiscoveryId, createdAt FROM oauthClient`) on 2026-11-30:

  | Client | clientDiscoveryId | Registered (UTC) |
  | --- | --- | --- |
  | Claude | `cimd` | 2026-11-30 12:31:45 |
  | ChatGPT | `cimd` | 2026-11-30 17:08:56 |

  So DCR stays on only for older clients. It could be switched off later to close the open registration endpoint.
- **Cross-client check.** A note saved from Claude (`create_note`) showed up in ChatGPT's `list_notes`, and ChatGPT's `get_note` read it in full. Both clients reach the same per-user store, because the user and company come from the token, not from the client (`claude.png`, `chatgpt.png`, `chatgpt-2.png`).
- **SSRF note.** Better Auth wants the CIMD fetch to resolve DNS once, refuse private addresses and pin the address. A Worker can't pin DNS. Our fetch (`src/cimd-fetch.ts`) allows HTTPS on the default port only, refuses IP literals and localhost-style names, never follows redirects, and caps time and size. Reaching private networks is blocked by the platform itself: a Worker's `fetch()` can't reach private or loopback addresses without an explicit binding.

## Known limits in this step

- **No email verification.** There is no email service yet, so emails aren't verified. An invite link works only for the invited email, but someone could sign up with that email first. The invite id is long and random and only the admin shares the link, so the link itself is the secret. A real deploy needs email verification.
- **Rate limits** count sign-in attempts per IP (`cf-connecting-ip`) in D1. Open DCR is also rate limited but lets anyone register a client.
- **SSO and Enterprise-Managed Authorization:** skipped this step (optional prompt 9).

## Running it

```bash
cp .dev.vars.example .dev.vars        # then set a real BETTER_AUTH_SECRET
npx wrangler d1 migrations apply learn-mcp-step-04-auth --local
npm run dev
npm run seed                          # in a second terminal: alice and bob demo users
npm test
```

`npm run auth:schema` regenerates `migrations/0001_better_auth.sql` after changing Better Auth plugins.

## Reflection

- What I learned: the company has to come from the verified token and be checked against membership on every request. A role stored in the token is not enough, because a demotion has to take effect on the next call.
- What was hard, and how I got past it: I scoped the tools first and only later noticed that `note://{id}` still read KV by id, so anyone with an id could read another company's note as a resource. Moving the resource through the same tenant store and adding a test closed the hole. I also removed the list-changed notification, because unscoped it announced one company's changes to every other listener.
- What I will learn next on my own: how to model the sales data properly in Postgres, since notes in KV were only a stand-in for real business data.
