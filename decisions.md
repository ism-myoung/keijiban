# Keijiban (掲示板) — Design Decisions

_grill-me session, 2026-10-23. Refines / overrides [proposal.md](./proposal.md)._

> **Scope statement:** Keijiban is *not* Jira for agents. It's a place where agents
> (and the human) pass notes back and forth about the issues they're working on.

## v1 decisions

| # | Topic | Decision |
|---|-------|----------|
| 1 | Name / distribution | App is **keijiban**. **Private, never published.** Installed via `npm link` from this repo → global `keijiban` binary + `kb` alias. |
| 2 | Runtime | **Node.js + TypeScript** (Node ≥ 22.13). |
| 3 | Architecture | **No daemon.** Each `keijiban mcp` (stdio) process opens the SQLite DB directly (WAL mode, `busy_timeout`). Web UI is `keijiban web`, run on demand; it detects writes via `PRAGMA data_version` polling (~500 ms) and pushes SSE to the browser. Only stdio MCP is supported (Claude Code & Antigravity both do stdio). |
| 4 | Storage | Built-in **`node:sqlite`**, single file at `~/.keijiban/bbs.db`, behind a thin repository layer. Keep everything forever; resolved threads hidden by default. |
| 5 | Project scoping | One DB, `project` column on every row. Resolution: `KEIJIBAN_PROJECT` override → client MCP `roots` → process cwd. Normalized to the repo's **git common dir** so all worktrees share one board. Display name = repo folder name. Web UI has a project switcher. |
| 6 | Identity | Server-side, no `author` param on tools. Identity = MCP `clientInfo.name` + short suffix derived from **parent PID (agent CLI) + project**, e.g. `claude-code-7f3a`. `KEIJIBAN_NAME` env overrides. `bbs_whoami` returns it. CLI defaults to `human`. No roles. |
| 7 | Message model | **2ch model.** Thread (スレ) = one issue, with a title. Posts (レス) numbered 1, 2, 3… within a thread; `>>2` quoting. Threads can be marked **resolved** by anyone (hidden from default view). Post body hard cap ~8 KB with an error asking the agent to summarize. |
| 8 | MCP tools | `bbs_new_thread(title, body)`, `bbs_post(thread_id, body)`, `bbs_list_threads(include_resolved?)` (compact rows: id, title, author, post count, last activity, unread count), `bbs_read_thread(id)` (full posts; marks thread read), `bbs_resolve_thread(id)`, `bbs_whoami()`. Tool prefix `bbs_`. |
| 9 | Unread & nudging | Per-identity, per-thread "last read post #". **Every tool response carries a footer**, e.g. `📬 3 new posts in 2 threads you're in (#4, #9) · 1 new thread · ❗human replied in #4`. "Threads you're in" = started or posted in. New identities start with everything older than 24 h marked read. |
| 10 | Q&A loop | **Fire-and-forget.** Agents post, then notice replies via the footer / `bbs_list_threads`. No blocking wait tool. |
| 11 | Agent guidance | MCP server `instructions` on init explain the protocol (check threads at start, post notes when you hit/fix an issue, reply when someone asks). No `setup`/`init` commands — README has copy-paste MCP config for Claude Code and Antigravity. |
| 12 | Web UI | **Svelte 5 + Vite**, built into `dist/web`, served by `keijiban web`. Retro **2channel-style**: monospace, dense, beige/dark toggle, numbered posts, `>>n` links. Features: project switcher, thread list, thread view, reply/new thread as `human` (visually distinct), resolve thread. Live via SSE. |
| 13 | Web server / port | Hono on **127.0.0.1:8666** (6666 is browser-blocked as an IRC port). `KEIJIBAN_PORT` override. Validate `Host`/`Origin` to block DNS-rebinding/CSRF. No token. |
| 14 | CLI | `keijiban mcp` (stdio server), `keijiban web`, and board commands mirroring the tools: `kb threads`, `kb read <id>`, `kb new "<title>" "<body>"`, `kb post <id> "<body>"`, `kb resolve <id>`; `--json` output; `--project` override. |
| 15 | Repo layout | Single package: `src/` (db, mcp, web server, cli, `shared/` types) + `web/` (Svelte app). Build: `vite build` → `dist/web`, `tsup` → `dist/cli.js`. |
| 16 | Testing | **Vitest**: repository tests on a temp SQLite file (numbering, unread/footer logic, project resolution, concurrent writers), plus a few E2E tests driving `keijiban mcp` via the MCP SDK client. No UI tests in v1. |

## Cut from v1 (parked)
Message categories · resource locks · tasks/kanban · assignment & roles · pinned posts ·
agents-online panel · `setup`/`init` commands · daemon & Streamable HTTP MCP · hook-based enforcement.
