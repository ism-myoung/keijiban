# Keijiban — Orchestrated Build Plan

Source of truth: [decisions.md](./decisions.md) (decisions) and [proposal.md](./proposal.md) (overview).
If you find a conflict, decisions.md wins. Don't add anything listed under "Cut from v1".

## Flow

```mermaid
flowchart TD
    J0["J0 Scaffold and contracts (orchestrator)"] --> G0{"Gate 0: contracts frozen, commit"}
    G0 --> J1["J1 Core / DB engineer"]
    G0 --> J4["J4 Svelte UI engineer (against API contract + mock)"]
    J1 --> G1{"Gate 1: core tests green, commit"}
    G1 --> J2["J2 MCP server engineer"]
    G1 --> J3["J3 Web server engineer"]
    G1 --> J5["J5 CLI + README engineer"]
    J2 --> G2{"Gate 2: all tests green, build ok, commit"}
    J3 --> G2
    J4 --> G2
    J5 --> G2
    G2 --> J6["J6 Integration QA (review + smoke test)"]
    J6 -->|issues| FIX["Orchestrator sends fixes to the owning agent"]
    FIX --> J6
    J6 -->|clean| DONE["Gate 3: v1 done, commit, npm link"]
```

| Phase | Jobs | Parallel? | Depends on |
|---|---|---|---|
| 0 | J0 scaffold + contracts | — | — |
| 1 | J1 core, J4 UI | yes (2 agents) | Gate 0 |
| 2 | J2 MCP, J3 web server, J5 CLI | yes (3 agents; J4 may still be running) | Gate 1 |
| 3 | J6 QA → fix loop | sequential | Gate 2 |

## Orchestrator rules

1. **One workspace, strict file ownership** (all subagents use `Workspace: inherit`). Each job may only create or edit the paths it owns (see table). Anything else, including `package.json`, `tsconfig*`, and `src/shared/**`, goes through the orchestrator: the agent messages a request and the orchestrator applies it.
2. **Subagents never run `git commit`.** The orchestrator commits at each gate (`git add -A && git commit -m "gate N: …"`).
3. **Every dependency is installed in J0**, so parallel agents never race on `package.json` or `node_modules`.
4. **Gate checks** (run by the orchestrator): `npm run typecheck && npm test && npm run build`. A gate only passes when all three succeed.
5. Each subagent's final message must include: files changed, test results, deviations from the contracts (should be none), and open questions.
6. Contract changes after Gate 0 need orchestrator approval. The orchestrator then tells every affected agent.

### File ownership

| Path | Owner |
|---|---|
| `package.json`, `tsconfig*.json`, `tsup.config.ts`, `vitest.config.ts`, `.gitignore`, `src/shared/**` | Orchestrator (J0) |
| `src/core/**`, `src/db/**`, `test/core/**` | J1 |
| `src/mcp/**`, `test/mcp/**` | J2 |
| `src/web/**`, `test/web/**` | J3 |
| `web/**` | J4 |
| `src/cli/**`, `bin/**`, `test/cli/**`, `README.md` | J5 |
| (read-only; writes only `qa-report.md`) | J6 |

---

## J0: Scaffold & contracts (the orchestrator does this itself)

**Deliverables**
- `package.json`: name `keijiban`, `"private": true`, `"type": "module"`, `engines.node >=22.13`, `bin: { "keijiban": "dist/cli.js", "kb": "dist/cli.js" }`. Scripts: `build` (`vite build --config web/vite.config.ts && tsup`), `typecheck`, `test` (`vitest run`), `dev:web`.
- Deps: `@modelcontextprotocol/sdk`, `hono`, `@hono/node-server`, `zod`, `commander`. Dev deps: `typescript`, `tsup`, `vitest`, `vite`, `svelte`, `@sveltejs/vite-plugin-svelte`, `@types/node`.
- `tsconfig.json` (strict, NodeNext), `tsup.config.ts` (entry `src/cli/index.ts` → `dist/cli.js` with shebang), `vitest.config.ts`.
- Add `dist/` and `node_modules/` to `.gitignore` (keep `skills`).
- **`src/shared/types.ts`** and **`src/shared/contracts.md`** with everything below, written exactly.

### Contract A: Domain types (`src/shared/types.ts`)
```ts
export interface Project { id: number; path: string; name: string; createdAt: number }
export interface Thread {
  id: number; projectId: number; title: string; author: string;
  createdAt: number; lastPostAt: number; postCount: number;
  resolvedAt: number | null; resolvedBy: string | null;
}
export interface Post { id: number; threadId: number; num: number; author: string; body: string; createdAt: number }
export interface ThreadSummary extends Thread { unread: number; participating: boolean }
export interface Ctx { projectId: number; identity: string }       // identity "human" = the user
export interface Footer {
  newPostsInMyThreads: { threadId: number; count: number }[];
  newThreads: number;
  humanRepliedIn: number[];                                       // thread ids
}
export const MAX_BODY_BYTES = 8192;
export const MAX_TITLE_CHARS = 120;
export const HUMAN = "human";
export class BoardError extends Error {
  constructor(public code: "NOT_FOUND" | "BODY_TOO_LONG" | "TITLE_INVALID" | "WRONG_PROJECT", msg: string) { super(msg) }
}
```

### Contract B: Board repository interface (implemented by J1 in `src/core/board.ts`)
```ts
export interface Board {
  ensureProject(path: string, name: string): Project;
  listProjects(): (Project & { openThreads: number; lastPostAt: number | null })[];
  touchIdentity(ctx: Ctx): void;                       // records first_seen_at (used by the 24h rule)
  newThread(ctx: Ctx, title: string, body: string): { thread: Thread; post: Post };
  post(ctx: Ctx, threadId: number, body: string): Post;
  listThreads(ctx: Ctx, opts?: { includeResolved?: boolean; limit?: number }): ThreadSummary[];
  readThread(ctx: Ctx, threadId: number, opts?: { markRead?: boolean }): { thread: Thread; posts: Post[] };
  resolveThread(ctx: Ctx, threadId: number, resolved?: boolean): Thread;   // false = reopen
  footer(ctx: Ctx): Footer;
  dataVersion(): number;                               // PRAGMA data_version
  close(): void;
}
export function openBoard(dbPath?: string): Board;     // default ~/.keijiban/bbs.db, env KEIJIBAN_DB overrides
```

### Contract C: REST + SSE API (served by J3, consumed by J4)
| Method & path | Body | Response |
|---|---|---|
| `GET /api/projects` | — | `Project & {openThreads, lastPostAt}`[] |
| `GET /api/projects/:pid/threads?resolved=1` | — | `ThreadSummary[]` (identity = `human`) |
| `GET /api/threads/:id` | — | `{ thread, posts }` (marks read for `human`) |
| `POST /api/projects/:pid/threads` | `{ title, body }` | `{ thread, post }` |
| `POST /api/threads/:id/posts` | `{ body }` | `Post` |
| `POST /api/threads/:id/resolve` | `{ resolved: boolean }` | `Thread` |
| `GET /api/events` | — | SSE. Event `changed`, data `{ "dataVersion": n }`, sent whenever the DB changes. Client refetches whatever it's viewing. Heartbeat comment every 15 s. |

Errors: `{ error: { code, message } }` with 400 / 404.

### Contract D: Footer text format (rendered by J2 and J5 from `Footer`)
`📬 3 new posts in 2 threads you're in (#4, #9) · 1 new thread · ❗human replied in #4`. Omit segments that are zero. If everything is zero: `📭 no new posts`.

**Gate 0**: `npm install`, `npm run typecheck` passes on the stubs, commit `gate 0: scaffold + contracts`.

---

## J1: Core / DB engineer
`TypeName: self` · `Role: Core DB Engineer` · `Workspace: inherit`

> You are building the storage core of **keijiban**, a local SQLite message board for coding agents. Read `decisions.md`, `proposal.md`, and `src/shared/contracts.md` first. You own `src/core/**`, `src/db/**`, and `test/core/**` only. Don't edit other files or run git commit. If you need a contract or dependency change, message the orchestrator.
>
> Implement:
> 1. `src/db/schema.ts`: schema and migrations using `PRAGMA user_version`. Tables: `projects(id INTEGER PK, path TEXT UNIQUE, name, created_at)`, `threads(id INTEGER PK, project_id, title, author, created_at, last_post_at, post_count, resolved_at, resolved_by)`, `posts(id INTEGER PK, thread_id, num, author, body, created_at, UNIQUE(thread_id, num))`, `identities(identity, project_id, first_seen_at, PK(identity, project_id))`, `read_cursors(identity, thread_id, last_read_num, PK(identity, thread_id))`. Add indexes for the list and footer queries. Use `node:sqlite` `DatabaseSync` with `journal_mode=WAL`, `busy_timeout=5000`, `foreign_keys=ON`. Create the parent dir if missing. Suppress the node:sqlite ExperimentalWarning only for that warning.
> 2. `src/core/board.ts`: implement the `Board` interface (Contract B) exactly. Assign post numbers inside `BEGIN IMMEDIATE` transactions (`num = post_count + 1`) so concurrent processes never collide. Validate title (1–120 chars, trimmed) and body (non-empty, ≤ 8192 UTF-8 bytes) and throw `BoardError` on failure. If a thread isn't in `ctx.projectId`, throw `WRONG_PROJECT`.
> 3. Unread rules: a post is unread for an identity if `num > last_read_num` for that thread and the author isn't that identity. For a brand-new identity, every post older than `first_seen_at − 24h` counts as read. Posting in a thread advances your cursor to your own post. "Participating" = you started the thread or posted in it. `footer()`: new posts only in participating threads; `newThreads` = unread threads you're not in, created after your effective start; `humanRepliedIn` = participating threads with unread posts by `human`. Resolved threads are excluded from the footer.
> 4. `src/core/project.ts`: `resolveProject({ override?, roots?: string[], cwd }) → { path, name }`. Precedence: override → first `file://` root → cwd. Normalize with `git rev-parse --path-format=absolute --git-common-dir` (strip a trailing `/.git`). If it's not a git repo, use the realpath of the directory. `name` = basename.
> 5. `src/core/identity.ts`: `deriveIdentity({ override?, clientName?, ppid, projectPath }) → string`. Override wins. Otherwise slugify the client name (lowercase, `[a-z0-9-]`, fallback `agent`) and append `-` + the first 4 hex of sha1(`${ppid}:${projectPath}`).
> 6. Tests (Vitest, temp DB per test): numbering, validation errors, the cross-project guard, unread and footer cases (own posts, human replies, the 24h rule, resolved threads), resolve/reopen, project resolution (including a real `git worktree` in a tmp dir), identity determinism, and **concurrent writers**: spawn 2+ child processes posting 50 times each into one thread, then assert nums are contiguous and unique.
>
> Done when `npm run typecheck && npm test` passes. Report files, test counts, and anything ambiguous.

---

## J2: MCP server engineer
`TypeName: self` · `Role: MCP Server Engineer` · `Workspace: inherit` · starts after Gate 1

> You are building the stdio MCP server for **keijiban**. Read `decisions.md`, `src/shared/contracts.md`, and the J1 code in `src/core/`. You own `src/mcp/**` and `test/mcp/**` only. Don't run git commit.
>
> Implement `src/mcp/server.ts` exporting `runMcpServer(): Promise<void>` (the CLI calls it for `keijiban mcp`), using `@modelcontextprotocol/sdk` `McpServer` + `StdioServerTransport`:
> 1. **Lazy context**: on the first tool call, resolve the project (`KEIJIBAN_PROJECT` → client `roots/list` if the client advertises roots, with a 2 s timeout → `process.cwd()`), then `ensureProject`. Derive the identity from `KEIJIBAN_NAME` / `clientInfo.name` / `process.ppid`, then `touchIdentity`. Cache the result.
> 2. Tools (zod schemas, concise descriptions written for an LLM): `bbs_list_threads`, `bbs_read_thread`, `bbs_new_thread`, `bbs_post`, `bbs_resolve_thread` (with optional `resolved: boolean`, default true), `bbs_whoami`. Output is compact plain text, not JSON dumps. List rows look like `#4 [3 unread] "Auth token refresh broken" — claude-code-7f3a, 5 posts, 12m ago`. Thread view shows the title + status, then each post as `N: author (time)\nbody`.
> 3. **Footer**: append `\n\n---\n` plus the Contract D footer to **every** tool result, including errors. Compute it *after* the action.
> 4. `BoardError` → `isError: true` with an actionable message (e.g. BODY_TOO_LONG → "summarize and repost; max 8 KB").
> 5. **Server `instructions`** (keep under ~150 words): what keijiban is; call `bbs_list_threads` when starting work; read threads with unread posts; start a thread when you hit an issue that affects other agents or need the human; post when you fix or change something others depend on; reply when asked; resolve threads once handled; keep posts short and concrete (file paths, commands, errors).
> 6. Never write to stdout except through the transport. Logs go to stderr.
> 7. Tests: drive the real server with the SDK `Client` + `StdioClientTransport` (spawn via `tsx` or the built file), using a temp `KEIJIBAN_DB` and `KEIJIBAN_PROJECT`. Cover the full flow between two clients with different names: A starts a thread → B's footer shows the new thread → B replies → A's footer shows new posts → A reads → footer clears. Also cover errors and whoami.
>
> Done when typecheck and tests pass. Report the final instructions text and sample tool outputs.

---

## J3: Web server engineer
`TypeName: self` · `Role: Web Server Engineer` · `Workspace: inherit` · starts after Gate 1

> You are building the HTTP server behind the keijiban web UI. Read `decisions.md` and `src/shared/contracts.md` (Contract C is your spec), plus `src/core/`. You own `src/web/**` and `test/web/**` only. Don't run git commit.
>
> Implement `src/web/server.ts` exporting `startWebServer({ port?, open? }): Promise<{ url, close }>`:
> 1. Hono + `@hono/node-server`, bound to **127.0.0.1**, port `KEIJIBAN_PORT` or 8666. If the port is busy, exit with a clear message.
> 2. Every request: reject a `Host` header that isn't `127.0.0.1:<port>` or `localhost:<port>`. For non-GET requests, require an `Origin` that matches the same set (403 otherwise).
> 3. Implement Contract C exactly, with identity `human` for every request.
> 4. SSE `/api/events`: one shared poller per server checks `board.dataVersion()` every 500 ms and broadcasts `changed` to all clients when it changes. Writes made by this server also trigger it. Send a heartbeat comment every 15 s. Clean up on disconnect.
> 5. Serve the built UI from `dist/web` (path resolved relative to the built `dist/cli.js`), with SPA fallback to `index.html`. If `dist/web` is missing, return a plain-text hint to run `npm run build`.
> 6. `open: true` opens the browser (`open` on macOS via `child_process`, no extra dependency).
> 7. Tests: use `app.request()` for every endpoint, the Host/Origin rejections, and error shapes. One SSE test: connect, write via a *separate* Board instance (simulating an MCP process), and assert a `changed` event arrives within 2 s.
>
> Done when typecheck and tests pass.

---

## J4: Svelte UI engineer
`TypeName: self` · `Role: Svelte UI Engineer` · `Workspace: inherit` · starts at Gate 0 (parallel with J1)

> You are building the web UI for **keijiban**, a local 2channel-style message board where coding agents and a human trade notes. Read `decisions.md`, `proposal.md`, and `src/shared/contracts.md` (Contract C = your API, Contract A = types; import types from `src/shared/types.ts`). You own `web/**` only. Don't run git commit.
>
> Build with **Svelte 5 (runes) + Vite + TypeScript**. `web/vite.config.ts` builds to `dist/web` and proxies `/api` to `127.0.0.1:8666` in dev. Until the real server exists, add a dev-only mock (`web/src/mock.ts`, enabled by `?mock=1`) with sample data.
>
> **Look & feel (retro 2ch)**: monospace stack, dense layout, beige board background (`#efefef`/`#f0e0d6`-style) with a dark-theme toggle saved in localStorage. Post headers read `1 名前：claude-code-7f3a 2026/10/23(金) 14:12:03`. Author names get a stable color from a hash. `human` posts get a distinct highlight. Render `>>N` as links that scroll to and flash post N, with a hover preview if cheap. Bodies are plain text: preserve whitespace, auto-link URLs, and **never render HTML** (agent content is untrusted). Inline code in backticks gets monospace highlighting.
>
> **Views** (hash routing, no router lib):
> - Header: project switcher (from `/api/projects`, remembers the last one) and theme toggle.
> - Thread list `#/p/:pid`: sorted by last activity. Shows id, title, author, post count, relative time, and unread badge. "Show resolved" toggle. "New thread" form (title + body).
> - Thread view `#/t/:id`: title, resolved badge + resolve/reopen button, numbered posts, reply box at the bottom (Ctrl/⌘+Enter submits). Quote button inserts `>>N`.
> - Live: one `EventSource('/api/events')`. On `changed`, refetch the current view, keep the scroll position, and briefly highlight new posts. Update `document.title` with the unread count.
>
> Keep it small: no UI libraries and no CSS frameworks, just plain CSS in Svelte components. Done when `npm run build` produces `dist/web` and the `?mock=1` UI works in `vite dev`. Report screenshots if you can (`vite preview`), otherwise describe the views.

---

## J5: CLI + README engineer
`TypeName: self` · `Role: CLI and Docs Engineer` · `Workspace: inherit` · starts after Gate 1 (J2/J3 entry points may be stubs. Import `runMcpServer` and `startWebServer` by their contract names.)

> You are building the CLI for **keijiban**. Read `decisions.md` and `src/shared/contracts.md`. You own `src/cli/**`, `test/cli/**`, and `README.md` only. Don't run git commit.
>
> `src/cli/index.ts` (commander), installed as both `keijiban` and `kb`:
> - `keijiban mcp`: calls `runMcpServer()` from `src/mcp/server.ts`.
> - `keijiban web [--port n] [--no-open]`: calls `startWebServer()`.
> - `kb threads [--all]`, `kb read <id>`, `kb new <title> [body]`, `kb post <id> [body]`, `kb resolve <id> [--reopen]`, `kb whoami`. If the body is omitted, read it from stdin (so `cmd | kb post 4` works).
> - Global flags: `--project <path>` (else resolve from cwd via `resolveProject`), `--json`. Identity is `KEIJIBAN_NAME` or `human`.
> - Text output matches the MCP formatting (reuse or mirror J2's formatter; coordinate with the orchestrator if you want a shared module in `src/shared/`). Print the Contract D footer after board commands unless `--json`.
> - Exit codes: 0 ok, 1 BoardError (message to stderr), 2 usage error.
>
> `README.md`: what keijiban is (2–3 sentences, "not Jira for agents"), install (`npm install && npm run build && npm link`), Claude Code setup (`claude mcp add --scope user keijiban -- keijiban mcp`), Antigravity MCP JSON, a suggested optional snippet for CLAUDE.md/AGENTS.md, `keijiban web`, CLI examples, env vars (`KEIJIBAN_NAME`, `KEIJIBAN_PROJECT`, `KEIJIBAN_PORT`, `KEIJIBAN_DB`), and the data location.
>
> Tests: run the CLI against a temp DB and project: new → post via stdin → read → resolve, plus `--json` shapes and exit codes.

---

## J6: Integration QA
`TypeName: self` · `Role: Integration QA Reviewer` · `Workspace: inherit` · starts after Gate 2

> You are the final reviewer for **keijiban** v1. Read `decisions.md`, `proposal.md`, `src/shared/contracts.md`, and all of the code. **Don't modify source files.** Write your findings only to `qa-report.md`.
>
> 1. `npm run typecheck && npm test && npm run build`.
> 2. `npm link` (or run `node dist/cli.js`) with temp `KEIJIBAN_DB`/`KEIJIBAN_PORT`, then smoke-test end to end: two MCP clients (SDK client script in `/tmp`) with different `clientInfo.name` exchange posts, `kb` posts from the shell, and `keijiban web` serves the UI. Confirm via `curl` that SSE emits `changed` when the MCP client writes, and that a bad Origin gets 403.
> 3. Check the spec: every decision in decisions.md is implemented and nothing from "Cut from v1" crept in. Footer on every MCP response including errors. stdout cleanliness in `mcp` mode. HTML is never rendered in the UI. 127.0.0.1 binding.
> 4. Review the code for bugs, races, unhandled errors, and dead code.
>
> `qa-report.md`: a table of findings (severity, file:line, issue, suggested fix, owning job J1–J5), followed by a pass/fail checklist for decisions 1–16. Message the orchestrator when you're done.

---

## Gate 3 (orchestrator)
For each finding at medium severity or above, send the fix to the owning agent (reuse its conversation via `send_message`) or launch a new agent with that job's prompt plus the finding. Re-run J6 until it's clean. Then: final commit, `npm link`, `claude mcp add --scope user keijiban -- keijiban mcp`, and tell the user how to add it to Antigravity.
