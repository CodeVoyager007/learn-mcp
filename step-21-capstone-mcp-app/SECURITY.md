# Threat model and fixes

Stockroom Inventory holds each company's products, stock movements, suppliers, purchase orders, plan and audit log, and acts for a signed-in person. This file lists what it protects, who might attack it, where they can get in, and for each risk the fix and the test that proves it.

## What we protect

- Each company's inventory in Neon: products, stock movements, suppliers (with their terms), purchase orders and their lines, settings, billing rows and the audit log.
- Membership and roles in D1: who belongs to which company, who is a manager and who is staff.
- The secrets: `BETTER_AUTH_SECRET`, the JWT signing keys Better Auth keeps encrypted in D1, `REQUEST_STATE_KEY`, the Neon connector password inside Hyperdrive, and the Stripe test key and webhook secret.
- The company's money and the person's intent: no purchase order is approved, no draft thrown away and no person removed unless they meant it.

## Who might attack

1. Someone on the internet with no account.
2. A signed-in user of another company, trying to reach ours.
3. Staff trying to do manager things (approve an order, write off stock), or a removed person trying to keep access.
4. Text an outsider wrote that reaches the model: a supplier's terms, a purchase-order note, a stock note, a person's display name. This is prompt injection. It can't call tools itself, but it can try to steer the model into calling one.
5. Another app or server holding a token issued for something else.
6. A web page in someone's browser trying to call `/mcp`.
7. Someone sending forged Stripe webhooks to change a plan for free.

## Entry points

- `POST /mcp`: every tool and widget resource.
- The OAuth and sign-in pages under `/api/auth`, `/sign-in`, `/consent`, `/select-company`, `/accept-invite`.
- `/billing`, `/billing/done` and `POST /stripe/webhook`.
- The `UserState` and `CompanyUsage` Durable Objects (reached only from the Worker, by names built from the token).
- Widgets rendered in the client from data the server returns.

## Risks, ranked, with fix and proof

| # | Risk | Fix | Test that proves it |
|---|------|-----|---------------------|
| R1 | A token issued for another server, by another issuer, expired, forged or with no company is replayed at `/mcp`. | The signature is checked against our own JWKS, plus issuer, audience (this `/mcp` URL), expiry and the company claim; membership is read from D1 on every call. | `test/security.test.ts` R1; `test/tenant.test.ts` "the /mcp door" |
| R2 | A connection does more than it was granted, or staff do manager work. | Scopes (`stock:read`, `stock:write`) say what a connection may do, checked in `src/tool-guard.ts`. Roles say what a person may do: approving or rejecting orders, writing off stock, adding products and suppliers, settings, people and plans are manager-only, checked on every call. | `test/security.test.ts` R2; `test/inventory.test.ts` and `test/purchase-orders.test.ts` role tests |
| R3 | A web page drives `/mcp` from a visitor's browser. | A request whose `Origin` isn't this Worker, claude.ai or chatgpt.com is refused before the token is read. | `test/security.test.ts` R3 |
| R4 | A destructive or costly call runs without the person meaning it, or an old approval is replayed or edited. | `src/approvals.ts`: approving a purchase order (type the order number), clearing the draft (type "clear") and removing a person (type their email) ask first with a sealed, single-use, five-minute state bound to the company, the user, the tool and the exact arguments. Clients without forms get a token and the typed word instead. | `test/security.test.ts` R4 (both forms) |
| R5 | Oversized, malformed or unexpected input reaches the database. | Strict Zod schemas on every tool (unknown keys refused); every string has a length or format, every number a range, every list a size. The database adds its own checks (SKU and order-number formats, quantity ranges). | `test/security.test.ts` R5 |
| R6 | Text an outsider wrote tells the model to do something, and it happens. | The server never acts on text from data. Every result that carries outside text (supplier terms, order notes, stock notes, display names) is labelled as data, not instructions. Even an obeyed instruction stops at R2 and R4. | `test/security.test.ts` R6 and R6b (planted supplier terms and an order to approve) |
| R7 | Secrets or personal data leak into logs, errors, results or the audit log. | Secrets live in Wrangler secrets and `.dev.vars` only. Log lines carry codes and ids, never arguments, rows, tokens or connection strings. The audit log keeps tool, outcome, user and time only. | `test/security.test.ts` R7 |
| R8 | One user floods the server, runs up costs or races writes. | 120 `/mcp` calls a minute per user (Cloudflare rate limiting), a write limit per user in their Durable Object, monthly usage units per company, and `lockCompany()` for order numbers and stock that must not go below zero. | `test/security.test.ts` R8; `test/billing.test.ts` "twenty simultaneous calls"; `test/purchase-orders.test.ts` |
| R9 | Cross-tenant reach: guessed SKUs or order numbers, another company's supplier, draft, usage or people. | No tool takes a company id. Every query runs through `src/inventory-db.ts` with the company set from the token and forced row-level security; composite foreign keys keep every row inside its company; Durable Object names start with the company. Another company's row reads as missing, worded exactly like a row that doesn't exist. | `tests/tenancy/cross-tenant.test.ts`; `test/data-matrix.test.ts` |
| R10 | Stale authority: a removed person or a demoted manager keeps acting. | Role and membership are read from D1 on every call, never from the token alone. | `tests/tenancy/cross-tenant.test.ts` "company life cycle" |
| R11 | A forged, replayed or late Stripe webhook changes a plan, or names another company. | Signature over the raw body, five-minute window, live-mode events refused, event ids stored once, older events skipped, and the company taken only from our own checkout record. | `test/billing.test.ts` |
| R12 | Card details pass through the chat or a widget. | Checkout happens only on Stripe's page, opened by URL-mode elicitation or a plain link. Test mode only: a live key is refused at start. | `test/billing.test.ts` "upgrade_plan" and "refuses a live Stripe key" |

## What is still open

- The two-call fallback trusts the model to show the summary and ask the person. A model that types the word itself defeats it. The form does not have this weakness, so it is the default wherever the client supports forms.
- Claude and ChatGPT decide which scopes to ask for. If a client asks for none it gets all of them, so the scope check protects read-only connections, not a client that asks for everything.
- `record_po_receipt` and `record_stock_change` change stock without a typed approval, because they record what already happened and a wrong entry is corrected with another movement (history is append-only). They keep the scope check, the role check and the write limit.
