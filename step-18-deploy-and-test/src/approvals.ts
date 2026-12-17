import { acceptedContent, createRequestStateCodec, inputRequired, type ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "./tenant";

// Step 16: the user's approval before anything destructive or hard to undo.
//
// A tool that removes a member, clears a draft, replaces the playbook,
// imports a batch of orders or publishes a report asks the person first and
// runs only after they type the word the tool names. The model can't skip
// this: the check is in the server, not in a tool description.
//
// The server is stateless, so it can't remember "I asked, they said yes".
// Instead the question's context travels with the client and comes back on
// the retry, sealed with an HMAC key the client never sees:
//
//   round 1  tools/call            -> input_required: a form asking for the
//                                     word, plus a sealed requestState
//   round 2  tools/call + answers  -> verify the seal, check the typed word,
//            + requestState           spend the one-time nonce, then act
//
// What the seal binds (the `bind` function below, HMAC'd into the state by
// the SDK's codec, never stored in clear): a fixed label, the company id,
// the user id, the tool name and the tool's arguments in a canonical form.
// So a state is refused if it was minted for another company, another user,
// another tool, or the same tool with any argument changed. The codec adds
// the expiry (APPROVAL_TTL_SECONDS) and a constant-time MAC check. The
// payload (a random nonce and the word) is signed, not encrypted: it holds
// nothing secret. The nonce is recorded in the user's Durable Object on
// first use, so a sealed approval works exactly once.
//
// Clients that can't show a form (no `elicitation` capability) get the
// two-call fallback: the first call returns a summary and the same sealed
// value as `confirmation_token`; the second call must send the token back
// with the word the person typed. Every refusal says nothing was changed.

export const APPROVAL_TTL_SECONDS = 300;
const FORM_KEY = "confirm";

// Fields every confirmed tool adds to its input schema, used only by the
// fallback. They are left out of the binding, since they change between
// the two calls.
export const approvalFields = {
  confirmation_token: z
    .string()
    .max(2048)
    .optional()
    .describe("Only for apps that can't show a confirmation form: the token the first call returned. Leave out on the first call."),
  confirm_text: z
    .string()
    .max(254)
    .optional()
    .describe("Only with confirmation_token: exactly what the user typed to confirm. Never fill this in yourself."),
};

const answerSchema = z.object({ confirm_text: z.string().max(254) });

interface Sealed {
  nonce: string;
  word: string;
}

export interface ApprovalRequest {
  tool: string;
  args: Record<string, unknown>;
  // What the person must type, such as the member's email or "clear".
  word: string;
  // One or two sentences saying exactly what will happen.
  summary: string;
}

// What a confirmed tool's handler does with the outcome: carry on, or return
// this result (the form, the fallback summary, or a refusal) as it is.
export type ApprovalOutcome = { approved: true } | { approved: false; result: ApprovalResult };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ApprovalResult = any;

export interface ApprovalDeps {
  key: string;
  tenant: Pick<TenantContext, "orgId" | "userId">;
  // Records the nonce; false if it was already used.
  useOnce: (nonce: string, expiresAtMs: number) => Promise<boolean>;
}

export function canonicalArgs(args: Record<string, unknown>): string {
  const keep = Object.keys(args)
    .filter((k) => k !== "confirmation_token" && k !== "confirm_text" && args[k] !== undefined)
    .sort();
  return JSON.stringify(keep.map((k) => [k, args[k]]));
}

export function bindingFor(tenant: Pick<TenantContext, "orgId" | "userId">, tool: string, args: Record<string, unknown>): string {
  return ["stockroom-approval-v1", tenant.orgId, tenant.userId, tool, canonicalArgs(args)].join("\n");
}

function codecFor(deps: ApprovalDeps, request: ApprovalRequest) {
  const binding = bindingFor(deps.tenant, request.tool, request.args);
  return createRequestStateCodec<Sealed>({ key: deps.key, ttlSeconds: APPROVAL_TTL_SECONDS, bind: () => binding });
}

function sameWord(typed: unknown, expected: string): boolean {
  return typeof typed === "string" && typed.trim().toLowerCase() === expected.trim().toLowerCase();
}

function refused(why: string): ApprovalOutcome {
  return { approved: false, result: { isError: true, content: [{ type: "text", text: `Not done: ${why} Nothing was changed.` }] } };
}

const REASONS: Record<string, string> = {
  expired: "this confirmation has expired. Call the tool again to get a new one.",
  bind: "this confirmation was made for a different user, company, tool or set of arguments, so it can't be used here.",
  mac: "this confirmation isn't valid.",
  malformed: "this confirmation isn't valid.",
};

async function openSeal(codec: ReturnType<typeof codecFor>, sealed: string, ctx: ServerContext): Promise<Sealed | string> {
  try {
    return await codec.verify(sealed, ctx);
  } catch (error) {
    const code = error instanceof Error ? error.message : "malformed";
    return REASONS[code] ?? REASONS.malformed;
  }
}

export function canShowForm(ctx: ServerContext): boolean {
  const envelope = (ctx.mcpReq.envelope ?? {}) as Record<string, unknown>;
  const caps = envelope["io.modelcontextprotocol/clientCapabilities"] as { elicitation?: unknown } | undefined;
  return caps?.elicitation !== undefined && caps.elicitation !== null;
}

export async function requireApproval(ctx: ServerContext, request: ApprovalRequest, deps: ApprovalDeps): Promise<ApprovalOutcome> {
  const codec = codecFor(deps, request);
  const expiresAt = Date.now() + APPROVAL_TTL_SECONDS * 1000;

  // The two-call fallback: the token from the first call comes back as an argument.
  const token = request.args.confirmation_token;
  if (typeof token === "string") {
    const sealed = await openSeal(codec, token, ctx);
    if (typeof sealed === "string") return refused(sealed);
    if (!sameWord(request.args.confirm_text, sealed.word)) return refused(`the confirmation text must be exactly "${sealed.word}", typed by the user.`);
    if (!(await deps.useOnce(sealed.nonce, expiresAt))) return refused("this confirmation was already used. Call the tool again to get a new one.");
    return { approved: true };
  }

  // Round two of the form: the answers and the sealed state come back.
  const state = ctx.mcpReq.requestState<unknown>();
  const answered = ctx.mcpReq.inputResponses?.[FORM_KEY] !== undefined;
  if (state !== undefined || answered) {
    if (typeof state !== "string") return refused("the confirmation came back without the server's sealed state.");
    const sealed = await openSeal(codec, state, ctx);
    if (typeof sealed === "string") return refused(sealed);
    const answer = acceptedContent(ctx.mcpReq.inputResponses, FORM_KEY, answerSchema);
    if (!answer) return { approved: false, result: { isError: true, content: [{ type: "text", text: "Cancelled by the user. Nothing was changed." }] } };
    if (!sameWord(answer.confirm_text, sealed.word)) return refused(`the confirmation text didn't match "${sealed.word}".`);
    if (!(await deps.useOnce(sealed.nonce, expiresAt))) return refused("this confirmation was already used. Call the tool again to get a new one.");
    return { approved: true };
  }

  // Round one: ask.
  const sealed = await codec.mint({ nonce: crypto.randomUUID(), word: request.word }, ctx);
  const question = `${request.summary} To go ahead, type ${JSON.stringify(request.word)}.`;
  if (canShowForm(ctx)) {
    return {
      approved: false,
      result: inputRequired({
        inputRequests: {
          [FORM_KEY]: inputRequired.elicit({
            message: question,
            requestedSchema: {
              type: "object",
              properties: { confirm_text: { type: "string", title: "Type to confirm", description: `Type ${request.word}`, maxLength: 254 } },
              required: ["confirm_text"],
            },
          }),
        },
        requestState: sealed,
      }),
    };
  }
  return {
    approved: false,
    result: {
      // isError so a tool with an output schema can return it: nothing has
      // happened yet, and the text says what the model must do next.
      isError: true,
      content: [
        {
          type: "text",
          text:
            `Not done yet: this needs the user's approval. ${question} ` +
            `Show the user this summary and ask them to type the word. Then call ${request.tool} again with the same arguments, ` +
            `confirmation_token set to the token below and confirm_text set to exactly what they typed. ` +
            `The token works once, for ${APPROVAL_TTL_SECONDS / 60} minutes.\nconfirmation_token: ${sealed}`,
        },
      ],
    },
  };
}

// Bound to one request's tenant in createServer, for the tool registrations.
export type Approve = (ctx: ServerContext, request: Omit<ApprovalRequest, "args"> & { args: object }) => Promise<ApprovalOutcome>;

export function approverFor(deps: ApprovalDeps): Approve {
  return (ctx, request) => requireApproval(ctx, { ...request, args: request.args as Record<string, unknown> }, deps);
}
