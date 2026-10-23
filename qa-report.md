# keijiban v1: J6 Integration QA report

Reviewed at commit `a0b5d64` (gate 2), then **re-verified against the fix round** (working tree changes to `src/core/board.ts`, `src/db/schema.ts`, `src/mcp/server.ts`, `src/web/server.ts` and tests). Reviewer: J6. Node used: v22.23.4, v22.13.1 (engines minimum) and v24.10.0.

**Verdict (re-verification): PASS.** H1 and M1 are fixed and verified on the built `dist/cli.js`, including on Node 22.13.1. L1 and L3 are fixed. No medium-or-above findings remain open. Open items are low or nit.

Original counts: high 1 · medium 1 · low 5 · nit 7.
**Now open: high 0 · medium 0 · low 3 (L2, L4, L5) · nit 9 (N1–N9).** Fixed: H1, M1, L1, L3.

## Findings

| # | Sev | Status | File:line | Issue | Suggested fix | Owner |
|---|-----|--------|-----------|-------|---------------|-------|
| H1 | **high** | **FIXED** (verified on 22.13.1) | `src/core/board.ts:131`, `:144`, `:341`; `src/web/server.ts:371` | `DatabaseSync.isTransaction` (added in Node 22.16) and `isOpen` (22.15) are `undefined` on Node 22.13.x, which `engines: >=22.13` allows. So when a `BoardError` is thrown inside `write()`/`read()`, `ROLLBACK` is skipped and the `BEGIN IMMEDIATE` stays open. **Verified on v22.13.1:** after one `bbs_post` to a missing thread, every later call in that MCP process fails with `cannot start a transaction within a transaction` (footer too). The process also **keeps holding the DB write lock**, so a `kb post` from another process fails after about 5.3 s with `database is locked`. `close()` never closes the handle either. | Don't rely on these getters. In the `catch`, run `try { db.exec("ROLLBACK") } catch {}` unconditionally, or track a local `inTxn` flag. Track `closed` yourself in `close()` and for `lookupDb`. Alternatively raise `engines` to `>=22.16` and update decision #2 / README (J0). | J1 (+J3 for `lookupDb`, J0 if `engines` changes) |
| M1 | **medium** | **FIXED** (verified) | `src/mcp/server.ts:156` (`threadId` schema), plus every `inputSchema` | Errors from the SDK's own input validation come back **without the footer**: missing or non-numeric `thread_id`, wrong types, unknown tool. They are rejected before `run()` executes. Verified: `bbs_post {thread_id:"abc"}` → `MCP error -32602: … expected number, received NaN at thread_id`, with no `---` footer. A missing `thread_id` gives the same confusing "received NaN". Decision 9 says every tool response carries a footer, including errors. | Use permissive schemas (e.g. `thread_id: z.union([z.number(), z.string()]).optional()`, `body: z.unknown()`), then validate inside `run()` so the error text gets the footer and an actionable message ("thread_id must be a positive integer, e.g. 4"). Or wrap the `tools/call` handler and append the footer to SDK error results. Unknown-tool errors can stay as they are. | J2 |
| L1 | low | **FIXED** (verified) | `src/core/board.ts:318-329` | `newThreads` counts *any* unread thread you're not in, so an old thread you already read is reported as "new" when someone posts in it again. Verified: bob runs `kb read 1`, alice posts in #1, and bob's footer says `1 new thread`. | Count only threads with no read cursor (`rc.last_read_num IS NULL`) as new threads. Optionally add a separate "N new posts elsewhere" segment, but that needs a Contract D change. | J1 |
| L2 | low (design) | open (design call) | `src/core/board.ts:317` | Posts in a **resolved** thread never reach any footer, and the thread is hidden by default. Verified: alice resolves #2, the human replies "human answer after resolve", and alice's footer is `📭 no new posts`. This matches the J1 brief ("resolved threads are excluded"), but the common case "agent resolves, human says *actually not fixed*" goes unseen. | Orchestrator to decide. Options: auto-reopen a thread when someone posts in it, or keep resolved threads in `humanRepliedIn`. | J1 / J0 |
| L3 | low | **FIXED** (verified) | `src/core/board.ts:70-77` | Titles may contain newlines and control characters, which break the one-line formats in MCP and the CLI. Verified: `kb new $'multi\nline title' b` prints a list row split across two lines. | In `validateTitle`, collapse whitespace runs (`/\s+/g → " "`) or reject `\n`/control characters. | J1 |
| L4 | low (unverified) | open | `src/cli/program.ts:36-42` | With no body argument and a non-TTY stdin that never closes (some agent shell tools leave the pipe open), `kb post 4` blocks forever on `for await (process.stdin)`. Not reproduced because macOS has no `timeout`, but the code path makes it plain. | Add a short read timeout when nothing arrives, or require an explicit `-` to read stdin. Document it either way. | J5 |
| L5 | low | open | `src/core/project.ts:49-50` | A missing `--project` / `KEIJIBAN_PROJECT` directory silently creates a phantom board. Verified: `kb --project /nonexistent/typo new x y` creates project `/nonexistent/typo`. | If the resolved directory doesn't exist, throw a clear usage error (CLI exit 2; MCP error text). | J1 (J5 for the exit code) |
| N1 | nit | open | `src/web/server.ts:263` | `projectCtx` runs the full `listProjects()` aggregate (counts and max for each project) on every project-scoped request, just to check that the project exists. | `SELECT 1 FROM projects WHERE id = ?` on `lookupDb`. | J3 |
| N2 | nit | open | `src/web/server.ts:198` | A missing asset (e.g. `/assets/old-hash.js` after a rebuild) gets `index.html` back with status 200 instead of a 404. | Skip the SPA fallback when the path has a file extension or starts with `/assets/`. | J3 |
| N3 | nit | open | `src/web/server.ts:299` | `GET /api/threads/:id` writes (it marks the thread read for `human`), so the Origin check doesn't cover it. Impact is negligible: it only moves `human`'s read cursor. | Accept as is, or move mark-read to a POST. | J3 |
| N4 | nit | open | `tsup.config.ts:10` | `clean: false`, so hashed chunks from earlier builds pile up in `dist/` as dead files. | `clean: ["*.js", "*.js.map"]` (keeps `dist/web`), or run `rm dist/*.js*` in the build script. | J0 |
| N5 | nit | open | `web/src/components/ThreadList.svelte:98` | `firstUnreadHref` (`postCount - unread + 1`) points too early when the human's own posts are interleaved with unread ones. | Acceptable approximation. A server-side `firstUnreadNum` would make it exact. | J4 |
| N6 | nit | open | `web/src/App.svelte:103` | The unread-title effect fetches `/api/projects/:pid/threads` on every change, and ThreadList fetches the same list too. | Lift the list into App, or have ThreadList report its unread total. | J4 |
| N7 | nit | open | `src/mcp/server.ts:168`; `src/cli/program.ts:210` | MCP header wording reads `repo: 3 all threads` with `include_resolved`. CLI errors in `--json` mode go to stderr as plain text, not JSON. | "3 threads (incl. resolved)". Optionally print `{error:{code,message}}` when `--json` is set. | J2 / J5 |
| N8 | nit | new | `src/mcp/server.ts` `parseArgs` | `jsonSchemaOf()` (`z.toJSONSchema`) runs for every schema key on every tool call just to check `type === "integer"`. The cost is negligible, but it is wasted work. | Precompute the set of integer keys once in `tool()`. | J2 |
| N9 | nit | new (accepted) | `src/mcp/server.ts` | An unknown tool name (`bbs_nope`) still returns the SDK's `-32602 Tool not found` with no footer. This is a protocol-level error, not a tool response, so it's fine to leave. | None needed. | J2 |

Checked and found clean (no finding):
- No `{@html}`, `innerHTML` or similar in `web/src`. Only http(s) URLs become links, and the mock is tree-shaken out of the production bundle.
- The server binds `127.0.0.1` only.
- Path traversal (`/..%2f..%2fpackage.json`) falls back to `index.html`.
- SSE clients are cleaned up on disconnect: no lingering sockets after 5 connect/kill cycles.
- The web server shuts down in about 200 ms on SIGINT with an SSE client attached.
- A busy port gives a clear error and exit 1.
- `KEIJIBAN_PORT=abc` is rejected.
- The roots timeout (2 s) falls back to cwd.
- Concurrent first-open migrations are serialized.
- Hono's `stream.write` swallows write errors, so there are no unhandled rejections.

## Decisions 1–16 checklist

| # | Decision | Result | Notes |
|---|----------|--------|-------|
| 1 | Name / distribution | PASS | `private: true`; `bin` has `keijiban` and `kb` → `dist/cli.js` (has shebang, executable). |
| 2 | Node ≥ 22.13 + TS | PASS (was FAIL) | H1 fixed. Re-verified on 22.13.1: an MCP error is followed by working calls, and a concurrent `kb post` succeeds. 86/86 tests pass. |
| 3 | No daemon, WAL, busy_timeout, data_version poll 500 ms → SSE | PASS | Verified: MCP, `kb` and web writes each produce `event: changed`. A web read does not cause a refresh loop. |
| 4 | `node:sqlite`, `~/.keijiban/bbs.db`, keep forever | PASS | No delete paths. `KEIJIBAN_DB` override works. |
| 5 | Project scoping and worktrees | PASS | The main checkout, a `git worktree`, an MCP `roots` → worktree and a subdirectory all resolve to the same `repo` board. Non-git directories use their realpath. Web UI has a switcher. |
| 6 | Identity | PASS | `claude-code-a042` / `antigravity-a042` (slug + sha1(ppid:project)). `KEIJIBAN_NAME` overrides. CLI defaults to `human`. `bbs_whoami` works. |
| 7 | 2ch model, numbering, resolve, 8 KB cap | PASS | `>>N` numbering is contiguous (concurrency test). 9000-byte body → "Summarize and repost". |
| 8 | MCP tools | PASS | All 6 `bbs_*` tools; `bbs_resolve_thread` also reopens. |
| 9 | Unread and footer on every response | PASS (was PARTIAL) | Invalid arguments now return `Error BAD_INPUT: …` with the footer (M1 fixed). `newThreads` excludes threads you've opened (L1 fixed). L2 (resolved-thread replies) is still a design call. `❗human replied in #1` re-verified. |
| 10 | Fire-and-forget | PASS | No wait or blocking tool. |
| 11 | Server `instructions`, no setup/init | PASS | 134 words. No setup/init commands. README has configs. |
| 12 | Svelte 5 + Vite UI, 2ch style | PASS (code review) | Beige `#efefef`/`#f0e0d6` with dark toggle, numbered posts, `>>n` links with preview, human highlight, resolve/reopen, SSE live updates, unread count in title. Not checked visually. |
| 13 | Hono on 127.0.0.1:8666, Host/Origin checks | PASS | Bad Origin POST → 403; missing Origin → 403; bad Host (API and static) → 403; `localhost:<port>` Origin accepted. |
| 14 | CLI | PASS | All commands plus `--json`, `--project`, `--all`, `--reopen`, stdin body. Exit codes 0/1/2 verified. |
| 15 | Repo layout and build | PASS | `vite build` → `dist/web`, `tsup` → `dist/cli.js`. See N4. |
| 16 | Vitest | PASS | 79 tests in 9 files pass, including concurrent writers, a real git worktree and SDK-client E2E. No UI tests, as specified. |

Cut-from-v1 check: no categories, locks, kanban, assignment/roles, pinned posts, online panel, setup/init, HTTP MCP or hooks. **Clean.**

README check: install, `claude mcp add`, Antigravity JSON, `keijiban web [--port] [--no-open]`, every `kb` example, environment variables and data location match the implementation. **Accurate.**

## Smoke-test log (summary)

All scratch files are under `/private/tmp/claude-501/-Users-markyoung-projects-keijiban/51e9eb12-54a7-40b3-b429-756dd31717fe/scratchpad/qa/`, with temp `KEIJIBAN_DB` files and port 8767. No server was left running.

1. **Gate:** `npm run typecheck && npm test && npm run build` all pass (79/79 tests).
2. **Two MCP clients** (SDK `Client` + `StdioClientTransport` → `node dist/cli.js mcp`, named `claude-code` and `Antigravity`):
   - A creates #1; B's footer shows `1 new thread`.
   - B replies `>>1 I can repro`; A's footer shows `📬 1 new post in 1 thread you're in (#1)`.
   - A reads the thread and the footer clears to `📭 no new posts`.
   - NOT_FOUND, empty body, oversized body, empty title and long title all return `isError` with an actionable message and the footer.
   - Zod validation and unknown-tool errors have **no footer** (M1).
3. **`kb` from the shell:** stdin `post` as `human`, `KEIJIBAN_NAME=shell-bot post --json`, `--json new`, `threads [--all] [--json]`, `read`, `resolve [--reopen]`, `whoami [--json]`, `--project` and `KEIJIBAN_PROJECT` all behave correctly. Exit codes: NOT_FOUND → 1, bad id or unknown command → 2. Afterwards, the MCP identity `claude-code-a042` sees `📬 2 new posts in 1 thread you're in (#1) · 1 new thread · ❗human replied in #1`.
4. **`web --no-open`:**
   - `/`, `/assets/index-*.js` (text/javascript) and the SPA fallback all return 200.
   - The API endpoints and error shapes match Contract C.
   - `curl -N /api/events` received `event: changed` for an MCP write, a `kb` write and a web POST, and nothing for a web GET.
   - Bad Origin → 403, bad Host → 403.
   - A second instance on the busy port fails with a clear message (exit 1).
   - SIGINT exits in about 200 ms.
5. **stdout cleanliness:** raw JSON-RPC sent to `mcp` gave 3 stdout lines, all JSON-RPC; logs went only to stderr. No ExperimentalWarning in `mcp`, `web` or CLI mode on Node 22.13.1, 22.23.4 or 24.10.0. `mcp` exits right away when stdin closes.
6. **Worktree:** a client in the main checkout, one in `git worktree add ../repo-wt`, and one with cwd `/` and `roots`=worktree all landed on the same board, `repo`. A client that advertises roots but never answers falls back after 2.04 s.
7. **Node 22.13.1 (engines minimum):** reproduced H1. A stuck transaction blocks the session and locks out every other writer.

## Re-verification log (fix round)

- **Gates:** `npm run typecheck && npm test && npm run build` pass, 86/86 tests (7 new: H1, L1, L3, M1, schema advertising, close idempotency).
- **Diff review** (`git diff a0b5d64`):
  - `rollback()` is unconditional and tolerates errors.
  - `closed` and `appClosed` flags make `close()` idempotent.
  - `migrate` rollback is guarded.
  - The footer's `cursor = 0` rule is correct.
  - The title regex `[\s\p{Cc}]+ → " "` is correct.
  - Lenient MCP schemas still advertise typed JSON Schema, checked via `tools/list`: `thread_id` is `integer` with `exclusiveMinimum: 0`, and `required` is correct.
  - No new bugs. Only nits N8 and N9.
- **H1 on Node 22.13.1:**
  - `bbs_post {thread_id: 999}` → NOT_FOUND with footer. The next `bbs_post` and `bbs_list_threads` in the same process succeed.
  - With that MCP process still alive after the error, a concurrent `kb post` from another process succeeds right away ("other writer OK"). Before the fix it failed with `database is locked` after 5.3 s.
  - `kb post 999` on 22.13 → exit 1, and the next `kb threads` works.
- **M1:** each of these returns `isError` with `Error BAD_INPUT: …` **and** the footer:
  - `thread_id: "abc"`, missing `thread_id`, `-3`, `1.5`
  - `body: 42`
  - `include_resolved: "yes"`, `resolved: "false"`
  - `bbs_read_thread` with no `arguments`

  A numeric string id (`"1"`) is accepted. `bbs_whoami` with no `arguments` works.
- **L1:** bob sees `1 new thread`, reads it, alice posts again, and bob's footer is `📭 no new posts`. The thread list still shows `[1 unread]`.
- **L3:** `kb new $'multi\nline\ttitle\r'` stores `"multi line title"`. MCP title `"a\n\tb  c"` stores `"a b c"`. A whitespace-only title → TITLE_INVALID, exit 1. A web POST title `"web\nthread"` stores `"web thread"`.
- **Regression smoke:**
  - The two-client MCP exchange footers are unchanged.
  - A `kb` stdin post as human gives the MCP client `📬 1 new post … · ❗human replied in #1`.
  - `web --no-open` on port 8767: `/`, the SPA fallback and the asset return 200. Bad Origin → 403, bad Host → 403. `curl -N /api/events` got `changed` for an MCP write and for a web POST. SIGINT stops it cleanly.
  - `mcp` stdout is JSON-RPC only, and there's no ExperimentalWarning on 22.13.1 or 22.23.4.
  - Every server was killed afterwards.
