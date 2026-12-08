**Live MCP URL:** https://learn-mcp-step-03.ayeshamughal2162.workers.dev/mcp

# Step 03 notes

The step 2 notes server, now reachable three ways: the four notes tools, each note as a resource at `note://{id}`, and one prompt, `summarize_notes`. The notes still live in Workers KV, in a KV namespace of this step's own.

> ⚠️ There's no auth until step 4, so anyone with this URL can read, create and delete every note. Only put made-up demo notes in it, never real customer data.

## How it works

- `src/index.ts` creates the handler once at module level, as before. The only change is that the factory now passes the handler's own notifier (`handler.notify`) into `createServer`.
- `src/server.ts` builds a fresh `McpServer` per request and registers the tools, resources and prompt on it.
- `src/resources.ts` registers the `note://{id}` resource template. `resources/list` returns up to 100 notes (the SDK's template list callback takes no cursor, so the list is one bounded page; `list_notes` pages through everything). `resources/read` returns plain text: account, title, kind and date, then the body. An unknown or malformed id gives a "resource not found" error.
- `src/prompts.ts` registers `summarize_notes`, with one optional `account` argument. It only builds a message; the model then does the work with the tools and resources.
- `src/tools.ts` is step 2's tools, plus a call to `notify.resourcesChanged()` after a successful `create_note` or `delete_note`, because those change the resource list.

## The three primitives and who controls them

| Primitive | Who picks it | In this server |
| --- | --- | --- |
| Tool | The model, when it decides it needs it | `list_notes`, `get_note`, `create_note`, `delete_note` |
| Resource | The app or the user, who attaches it on purpose | `note://{id}`, one per note |
| Prompt | The user, usually from a slash menu | `summarize_notes` |

## The list-changed notifier and the "no state in memory" rule

The notifier is the MCP SDK's own `InMemoryServerEventBus`, created inside the library's `createMcpHandler` (the agents wrapper refuses a custom `bus` option). Our code keeps nothing in module scope except the handler, as in steps 1 and 2. The bus holds only the list of open `subscriptions/listen` streams, which are live connections. It holds no notes or user data. The data stays in KV, so losing a copy of the Worker loses nothing except an open connection, and the client reconnects and re-lists. That is why it doesn't break the rule.

**What this means in practice on Workers.** A notification can only reach a client whose listen stream is open on the same copy of the Worker. On Workers it is even narrower: the runtime won't let one request (the `create_note` call) write into a stream owned by another request (the listen call). Our tests showed this directly. The subscription is accepted and acknowledged, but the runtime refuses to deliver the change. The tool call still succeeds, because the bus catches the error. So today the notification is correct to send but rarely arrives. That's fine for this step, because clients re-list resources when they open the attach menu. Delivering it reliably needs one place that owns the listen streams, which is a Durable Object (step 11). The tests check that the tools call the notifier at the right moments, and that a listen stream is acknowledged.

## Why prompts are rarely used, and how skills differ

Prompts are still in the MCP spec and not deprecated, but few servers ship them, and client support is uneven: some clients show them in a slash menu, some don't show them at all. A prompt only helps if the user knows it exists and picks it, and it runs once, as a message pasted at the start of a task.

A skill served over MCP (step 10) is a `skill://` resource with instructions the model reads. The differences:

- **Who picks it.** The model picks a skill from its short description when the task needs it. A user picks a prompt by hand.
- **When it loads.** A skill loads only when it's needed, partway through any conversation. A prompt is fixed at the moment the user picks it.
- **Across clients.** A skill is read with ordinary `resources/read`, which every client that supports resources can do, so it doesn't depend on a slash-menu UI.

So `summarize_notes` stays small here, and in step 10 the same know-how ("how to write a weekly notes summary") becomes a skill.

## Tool, resource or prompt?

| Feature | Kind | Why |
| --- | --- | --- |
| `list_notes` | Tool | The model decides when to search, and it takes filters and a cursor. A resource list can't page or filter here. |
| `get_note` | Tool | The model often needs a note mid-task without the user attaching it. Keeping it means clients without resource support still work, such as ChatGPT today. |
| `create_note`, `delete_note` | Tools | They change data. Resources are read-only, and prompts don't do anything. |
| `note://{id}` | Resource | A rep wants to attach a specific account's note to the chat on purpose. That's user or app control, which is what resources are for. |
| `summarize_notes` | Prompt | A manager repeats the same request every week, and it's a template the user picks. |

**Suggested moves.**

- `get_note` and `note://{id}` return the same note. That overlap is deliberate (one is for the model, one is for the user), so keep both.
- `summarize_notes` should become a skill in step 10, for the reasons above. The prompt can then stay as a thin shortcut or be dropped.
- From step 4, notes are per user, so the resource list must be scoped to the caller like the tools, and a list result that depends on the caller must be returned as private (`cacheScope: "private"`, which is the SDK's default today).

## Testing in clients

**Claude (claude.ai, tested 2026-11-30).**

- **Prompt:** `summarize_notes` shows in the **+** menu and runs. The model calls `list_notes` and `get_note` and groups the summary by account.
- **Resources:** the **+** menu does not show the `note://` resources, even though the server lists them. A live `resources/list` call returned all four notes (four at the time) with their `note://` URIs, so the server side works. Claude just doesn't offer resource templates for attaching yet. To show a note being read as a resource, use the MCP Inspector.
- **Empty `account` rejected.** The prompt dialog wouldn't run with `account` left empty. This is **our bug, not Claude's**. The dialog sends an empty string (`"account": ""`) instead of leaving the argument out, and our schema's `min(1)` rejects it with `-32602 ... expected string to have >=1 characters`. I confirmed this by calling `prompts/get` against the live server with `""` and with `"   "`. **Fixed (2026-11-30):** the schema no longer has `min(1)`, and the handler treats an empty or blank `account` as "all accounts". A test covers `""` and `"   "`, and the redeployed server accepts `""`.

**The "2 notes but one id" summary.** The data in KV is consistent. A remote `wrangler kv key list`, a live `list_notes` and a live `resources/list` all return the same 4 notes, each with its own id, and `list_notes` for Karachi Foods returns both of its notes with ids. So it isn't a `list_notes` bug, and it isn't KV list lag now. The two Karachi Foods notes have identical account, title and kind ("Wants price list by Friday", saved 9 minutes apart), which suggests the same note was saved twice. The model most likely merged the two look-alike notes into one, so it counted 4 but could only describe 3. KV lag is still possible if the prompt ran within about a minute of a save, because `kv.list` is eventually consistent. But the model saw the count of 4, so the list itself was complete. The two copies had been saved by mistake during testing, so the later one was deleted. **Fixed (2026-11-30):** the prompt now asks, as a plain request with its reason: "Two notes can have the same account and title, so please mention each note's id next to it and say how many notes the summary covers." A merge like this then shows up instead of hiding. (A stricter first version of this line was replaced; see the injection note below.)

**Prompt flagged as a possible injection (2026-11-30).** Claude attaches the prompt's message as a file, and in one run it warned about "a likely injected instruction in the file" before running it. **The cause is unconfirmed.** In that run, the prompt text had been typed into the Account field by mistake. The prompt copies the account value into its message (`for the account "..."`), so the file contained instruction-like text inside the account name, and that alone could explain the warning. The cite-by-id line was also strict and imperative at the time ("Count and cite notes by id, never by title ... make sure every id from step 1 appears exactly once"). We softened it anyway, to a plain request with its reason: "Two notes can have the same account and title, so please mention each note's id next to it and say how many notes the summary covers." The retest with a real account name and an empty account showed no warning, accepted the empty account, and cited both notes by id with a count. Two lessons. Prompt text is read like any document the user pastes, so write it the way the user would ask. And a prompt argument is user text copied into the message, which is why `account` is limited to 80 characters.

**ChatGPT (Plugins, custom MCP server, tested 2026-11-30).** With `@StockRoom Step 03`, ChatGPT called the tools and summarized both notes. Its **+** menu lists the server only as a connector. There's no way to run the `summarize_notes` prompt or attach a `note://` resource, so in ChatGPT both are reachable only through the tools. The summary didn't follow the prompt's format either, because the prompt was never used: there were no ids and no count, and it invented Contact, Deadline and Status fields that aren't in the notes. A tool-only client gets none of a prompt's guidance. That's another reason step 10 moves this know-how into a skill the model loads itself.

**MCP Inspector (v2.17.0).** Both missing pieces work there. `inspector-resources.png` shows the two `note://` URIs, the `note://{id}` template, and a `resources/read` of the Karachi Foods note. `inspector-prompts.png` shows `prompts/get` for `summarize_notes` and the message it returns.

**Screenshots.** `claude.png` is the retest: the prompt attached, the tools called, and both notes cited by id with a count. `chatgpt.png` is the tool-based summary and the **+** menu with no prompt or resource option.

## Reflection

- What I learned: tools, resources and prompts are controlled by three different people: the model, the app or user, and the user. A prompt is a message the user picks once; a resource is something the user attaches on purpose.
- What was hard, and how I got past it: Claude would not run `summarize_notes` with an empty account, and the bug was ours: the dialog sends `""` and our schema had `min(1)`. Treating a blank account as "all accounts", with tests for `""` and spaces, fixed it. A warning about a possible injection also made me rewrite the prompt as a plain request with its reason instead of an order.
- What I will learn next on my own: how auth can make every note belong to one user and one company without changing how the tools look to the model.
