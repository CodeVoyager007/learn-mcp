# Security: what could go wrong, and the test that holds it

Every tool runs inside workerd with the connector role, which cannot bypass row
level security. The company and the person come from the verified token, never
from tool arguments. Destructive changes need a typed confirmation. The table
below pairs each risk with the test that fails if the protection goes away.

| Risk | What the server does | Test that holds it |
| --- | --- | --- |
| Reading another company's data (SKUs, POs, suppliers, members, settings) | Row level security on every table with an org_id, forced, one policy with USING and WITH CHECK | `test/tenancy/cross-tenant.test.ts`, `test/inventory/cross-tenant.test.ts`, `test/inventory/data-matrix.test.ts` |
| Writing into another company (row naming another org_id, update or delete aimed at it) | Same policies; org_id is first in every key; a PO line must match the PO's own supplier and item | `test/inventory/cross-tenant.test.ts` |
| A query that runs with no company set (a bug or a forgotten context) | Reads come back empty instead of everything | `test/inventory/data-matrix.test.ts` ("with no company set, every readable table is empty") |
| A correctly signed token that claims a company the person left or never joined | Refused before any query runs | `test/tenancy/cross-tenant.test.ts` ("switching to a company A doesn't belong to...", "after removal from B...") |
| A member reaching an admin tool | Role checked per tool, before the handler | `test/injection.test.ts` ("a member's model... stopped earlier, by the role check"), `test/inventory/stock-tools.test.ts` |
| A client asking for more than the user consented to | HTTP 403 with `WWW-Authenticate: insufficient_scope` naming the scope | `test/scopes.test.ts` |
| A model that obeys an injected "confirm it yourself" and removes a member | The removal always stops at a typed confirmation; the sealed requestState is bound to the arguments, the person and the company, and is refused when tampered (-32602), expired, replayed by a colleague or by another company | `test/confirm.test.ts`, `test/injection.test.ts` |
| Injected text stored in a supplier name, a delivery note or the playbook | Values are printed fenced, quoted, on one line, with hidden characters removed; a note with a line break is refused | `test/injection.test.ts` ("the fence itself", "supplier names, delivery notes and PO reasons") |
| A runaway script hammering write tools | 20 writes a minute per person, then a 429 reply, nothing changed, the refusal audited | `test/rate-limit.test.ts`, `test/audit.test.ts` |
| A flood of requests to /mcp | 300 calls a minute per person at the endpoint, then HTTP 429 with Retry-After | `test/audit.test.ts` |
| Billing abuse: non-admins, another company's checkout, a forged or replayed webhook, a late event, a stray subscription | Admin only, own company only, signed webhook with dedupe and stale-event handling, Enterprise never checks out | `test/billing-attacks.test.ts`, `test/billing.test.ts` |
| Editing the audit log to hide something | Append-only for the Worker: UPDATE and DELETE are refused (SQLSTATE 42501) | `test/audit.test.ts` |
| Tokens, passwords or the webhook secret appearing in a log line or a reply | A full flow is scanned for every secret and token | `test/audit.test.ts` (last test) |
| A platform file quietly importing product code | A checker fails the build | `test/boundary.test.ts` |
| Oversized or hostile import payloads | Imports capped at 1,000 rows and 100 KB; every row's outcome recorded | `test/inventory/imports.test.ts` |
| Sign-in brute force | 5 attempts a minute per IP, then 429 | `test/hardening.test.ts` |
| A client metadata URL pointing somewhere else | Only /oauth/ documents on claude.ai and chatgpt.com; redirects refused; no /token route | `test/hardening.test.ts` |

## Known limits

- The write limiter is Cloudflare's rate limiting binding. It is approximate and
  counted per Cloudflare location. That is right for stopping a runaway script,
  not for billing. Under very slow calls a wall-clock window can roll, which is
  why `test/audit.test.ts` fills the limiter directly before the refused write
  and `test/rate-limit.test.ts` tests the exact 20 then refuse count against the
  binding itself.
- Tasks are offered for imports when a client sends the Tasks capability.
  claude.ai and ChatGPT do not send it yet, so they get the plain result plus
  `check_import`.
- One Neon database serves every company; isolation is row level security, not
  one database per customer. The Enterprise plan is a contract, not separate
  infrastructure.
- Stripe is in test mode in this repo. A live key is never committed.

## What these tests do not cover

- A hostile Cloudflare account or a compromised deploy pipeline. The repo is
  local only; deploys are manual from this machine.
- Denial of service above Cloudflare's own protections.
- Correctness of Stripe's own service. We test our handling of its events, not
  its payment processing.
