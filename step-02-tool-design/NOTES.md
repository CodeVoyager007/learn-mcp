**Live MCP URL:** https://learn-mcp-step-02.ayeshamughal2162.workers.dev/mcp

# Step 02 notes

The step 1 server, refactored into four account-notes tools for Stockroom's sales reps: `list_notes`, `get_note`, `create_note` and `delete_note`. The notes live in Workers KV.

> ⚠️ There's no auth until step 4, so anyone with this URL can read, create and delete every note. Only put made-up demo notes in it, never real customer data.

## How it works

- `src/index.ts` is unchanged from step 1: a module-level `createMcpHandler(createServer, ...)` on `/mcp`.
- `src/server.ts` builds a fresh `McpServer` per request and hands the tools the `NOTES` KV binding (read from `env` in `cloudflare:workers`, which holds bindings, not request data).
- `src/tools.ts` defines the four tools: Zod input and output schemas, annotations, and recoverable errors.
- `src/notes.ts` is the KV storage. There's one entry per note (`note:<id>`), and account, title, kind and createdAt are copied into KV metadata, so `list_notes` never has to read each note's body.
- `src/bad-tools.ts` is the deliberately bad tool for the comparison below. It's **never registered**, and a test checks that the live server lists only the four good tools.

**Why KV and not memory.** Cloudflare runs many copies of the Worker and may answer each call from a different one, and a copy can be shut down at any time. A note kept in a variable would exist only in the copy that saved it, so the next `get_note` could land elsewhere and find nothing. KV is shared by every copy. It's eventually consistent (a change can take up to a minute to reach other regions), which is fine for notes.

## Bad vs good tool design

The bad tool is one `notes` tool with `{ action: string, data: unknown }`, no description and no annotations. It does a "get" or a "remove" depending on a free-text action.

| | Bad: `notes` | Good: the four notes tools |
| --- | --- | --- |
| **Name** | `notes`, which says nothing about the action | `verb_noun` names, so the name alone says what happens |
| **Description** | none: the model has to guess | says when to use it, what it returns, and which sibling to call instead ("no id? call `list_notes` first") |
| **Schema** | `action` is any string, `data` is anything | required fields, `uuid` ids, an enum for `kind`, and max lengths (80 / 100 / 2,000) the model sees in the schema |
| **Read vs write** | one tool both reads and deletes | separate read tools and write tools (an Anthropic Directory rule) |
| **Annotations** | none, so a host can't tell a read from a delete and must treat every call as risky | reads are `readOnlyHint`, so hosts can auto-approve them; `delete_note` is `destructiveHint`, so hosts ask first |
| **Output** | raw text, or "ok" with no id | `structuredContent` that matches an `outputSchema`, plus a one-line summary that includes the id |
| **Errors** | throws "not found", which is a dead end | `isError` with the next step: "No note has id X. Call list_notes to find the right id." |

**Why the good version gets called correctly more often.** The model never reads the code. It picks a tool and fills in its arguments only from the name, description and schema. With `notes` it has to guess the action words ("delete"? "remove"?) and the shape of `data`, so wrong calls are likely, and a host can't tell a harmless read from a delete. The good tools put the right choice in the definition itself, and when a call still goes wrong, the error tells the model how to recover.

**Why there's no `update_note`.** `create_note` makes the id on the server, so a create can never overwrite an existing note. An update tool (or a "save" tool that takes an optional id) would replace a note in place: one wrong id and someone else's note is silently overwritten, with no way back. In a combined save, you also can't tell from the call whether it created a new note or replaced an old one. For step 2, create plus delete is enough: to correct a note, create the fixed one and delete the old one. That's two visible steps, and only the delete is marked destructive, so the host asks before anything is lost.

## Environment

Same as step 1: Windows Smart App Control blocks `workerd.exe`, so every command runs in **WSL (Ubuntu, Node 24)** from `/mnt/d/learn-mcp/step-02-tool-design`. `node_modules` holds Linux builds.

## Run, test and deploy

```bash
npm install
npm run typecheck   # wrangler types && tsc
npm test            # 10 tests in the Workers runtime, using a local KV
npm run dev         # local server on http://localhost:8787/mcp
```

Before the first deploy, create the KV namespace once with `npx wrangler kv namespace create NOTES`, then put the `id` it prints into `wrangler.jsonc` (under `kv_namespaces`, in place of `REPLACE_WITH_NOTES_NAMESPACE_ID`). A namespace id isn't a secret, so it's fine to commit. Then run `npm run deploy`.

## Tool-selection prompts

Prompts to try in Claude and ChatGPT, with the tool each one should pick:

1. "Save a note for Karachi Foods: I called Ali, and he wants our wholesale price list by Friday." → `create_note` (kind `call`)
2. "What notes do we have for Karachi Foods?" → `list_notes` with `account`
3. "Show me the full text of the Karachi Foods price list note." → `list_notes`, then `get_note`
4. "Delete the note about the price list, it's done." → `list_notes`, then `delete_note` (the host should ask to confirm)
5. "Remind me to email Lahore Mart a follow-up about the late delivery." → `create_note` (kind `follow_up`), not a delete or a list

## What happened in Claude and ChatGPT

Screenshots: `claude.png` and `chatgpt.png`.

- **Claude** picked the right tool for all 5 prompts with no mention of the connector. On prompt 4 it asked me to confirm before calling `delete_note`, as `destructiveHint` intends.
- **ChatGPT** picked the right tool for prompts 1 to 4 with no mention. Prompt 5 ("Remind me to...") went to ChatGPT's own built-in reminders, not `create_note`. It only used `create_note` after I named the connector (`@StockRoom Step 02`). The lesson: a description competes with the host's own built-in features, not just with my other tools, and "remind me" is a phrase ChatGPT claims for itself.
- **ChatGPT deleted without asking** on prompt 4. `destructiveHint` is only a hint, and each host decides what to do with it. A confirmation the server can rely on comes later, with elicitation in step 16.
- **ChatGPT showed fields I don't store.** Its cards had "Contact: Ali" and "Deadline: Friday, 4 December 2026", which the model inferred from the note body. The tool only returns account, title, body, kind and createdAt. It's a reminder that what the host shows is the model's reading of the result, not the result itself.

## Reflection

- What I learned: the model chooses a tool only from its name, description and schema, and annotations are what let a host tell a harmless read from a delete. A good error message is part of the interface, not an afterthought.
- What was hard, and how I got past it: ChatGPT ignored "remind me to..." and used its own reminders until I named the connector, and it deleted a note without asking even though `delete_note` is marked destructive. I could fix our side with clearer names, one action per tool and next-step errors, but the host still decides whether to confirm, which I had to accept for now.
- What I will learn next on my own: how resources and prompts differ from tools, and when each one is the right primitive.
