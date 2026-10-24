import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Post, Thread, ThreadSummary } from "../../src/shared/types.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
// Absolute loader URL so `--import` works from any cwd (e.g. a temp project dir).
const tsx = pathToFileURL(join(root, "node_modules/tsx/dist/loader.mjs")).href;

let dir: string;
let dbPath: string;
let projectDir: string;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "keijiban-cli-")));
  dbPath = join(dir, "bbs.db");
  projectDir = mkdtempSync(join(dir, "proj-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

interface RunOpts { input?: string; name?: string; cwd?: string; project?: boolean }

function kb(args: string[], opts: RunOpts = {}) {
  const env: NodeJS.ProcessEnv = { ...process.env, KEIJIBAN_DB: dbPath };
  delete env.KEIJIBAN_NAME;
  delete env.KEIJIBAN_PROJECT;
  if (opts.name !== undefined) env.KEIJIBAN_NAME = opts.name;
  const project = opts.project === false ? [] : ["--project", projectDir];
  const r = spawnSync(process.execPath, ["--import", tsx, join(root, "src/cli/index.ts"), ...project, ...args], {
    cwd: opts.cwd ?? root,
    env,
    input: opts.input ?? "",
    encoding: "utf8",
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

function json<T>(args: string[], opts?: RunOpts): T {
  const r = kb([...args, "--json"], opts);
  expect(r.stderr).toBe("");
  expect(r.code).toBe(0);
  return JSON.parse(r.stdout) as T;
}

describe("kb board commands", () => {
  it("new → post via stdin → read → resolve → threads/--all (text)", () => {
    let r = kb(["new", "Auth broken", "token refresh fails"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('created #1 "Auth broken"');
    expect(r.stdout).toMatch(/\n---\n📭 no new posts\n$/);

    r = kb(["post", "1"], { input: "piped from stdin\n" });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("posted >>2 in #1");

    r = kb(["read", "1"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('#1 "Auth broken" [open]');
    expect(r.stdout).toContain("1: human");
    expect(r.stdout).toContain("token refresh fails");
    expect(r.stdout).toContain("2: human");
    expect(r.stdout).toContain("piped from stdin");
    expect(r.stdout).toContain("\n---\n");

    r = kb(["threads"]);
    expect(r.stdout).toContain('#1 "Auth broken"');

    r = kb(["resolve", "1"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('resolved #1 "Auth broken"');

    r = kb(["threads"]);
    expect(r.stdout).toMatch(/^No threads\.\n---\n/);

    r = kb(["threads", "--all"]);
    expect(r.stdout).toContain('#1 [resolved] "Auth broken"');

    r = kb(["resolve", "1", "--reopen"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('reopened #1 "Auth broken"');
    expect(kb(["threads"]).stdout).toContain('#1 "Auth broken"');
  });

  it("new reads the body from stdin when omitted", () => {
    const { thread, post } = json<{ thread: Thread; post: Post }>(["new", "From stdin"], { input: "line one\nline two\n" });
    expect(thread.title).toBe("From stdin");
    expect(post.num).toBe(1);
    expect(post.body).toBe("line one\nline two");
  });

  it("--json prints raw Board return values", () => {
    const created = json<{ thread: Thread; post: Post }>(["new", "T", "B"]);
    expect(created.thread).toMatchObject({ id: 1, title: "T", author: "human", postCount: 1, resolvedAt: null });
    expect(created.post).toMatchObject({ threadId: 1, num: 1, author: "human", body: "B" });

    const post = json<Post>(["post", "1", "reply"]);
    expect(post).toMatchObject({ threadId: 1, num: 2, body: "reply" });

    const list = json<ThreadSummary[]>(["threads"]);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: 1, postCount: 2, unread: 0, participating: true });

    const read = json<{ thread: Thread; posts: Post[] }>(["read", "1"]);
    expect(read.thread.id).toBe(1);
    expect(read.posts.map((p) => p.num)).toEqual([1, 2]);

    const resolved = json<Thread>(["resolve", "1"]);
    expect(resolved.resolvedBy).toBe("human");
    expect(resolved.resolvedAt).toBeTypeOf("number");
    expect(json<ThreadSummary[]>(["threads"])).toEqual([]);
    expect(json<ThreadSummary[]>(["threads", "--all"])).toHaveLength(1);

    const reopened = json<Thread>(["resolve", "1", "--reopen"]);
    expect(reopened.resolvedAt).toBeNull();

    const pinned = json<Thread>(["pin", "1"]);
    expect(pinned.pinnedAt).toBeTypeOf("number");

    const unpinned = json<Thread>(["unpin", "1"]);
    expect(unpinned.pinnedAt).toBeNull();

    const who = json<{ identity: string; project: { path: string; name: string }; dbPath: string }>(["whoami"]);
    expect(who.identity).toBe("human");
    expect(who.project.path).toBe(realpathSync(projectDir));
    expect(who.project.name).toBe(realpathSync(projectDir).split("/").pop());
    expect(who.dbPath).toBe(dbPath);
  });

  it("uses KEIJIBAN_NAME as the identity and shows replies in the footer", () => {
    json(["new", "Question", "anyone?"], { name: "claude-code-ab12" });
    expect(json<{ identity: string }>(["whoami"], { name: "claude-code-ab12" }).identity).toBe("claude-code-ab12");

    const r = kb(["post", "1", "yes, me"]); // as human
    expect(r.code).toBe(0);

    const t = kb(["threads"], { name: "claude-code-ab12" });
    expect(t.stdout).toContain('#1 [1 unread] "Question" — claude-code-ab12');
    expect(t.stdout).toContain("❗human replied in #1");

    const read = kb(["read", "1"], { name: "claude-code-ab12" });
    expect(read.stdout).toContain("2: human");
    expect(read.stdout).toMatch(/---\n📭 no new posts\n$/);
  });

  it("supports --name option (overriding KEIJIBAN_NAME) with cleanName sanitization and footer mention tracking", () => {
    // --name sets the identity directly (no env var required)
    const who = json<{ identity: string }>(["--name", "cc2-mod", "whoami"]);
    expect(who.identity).toBe("cc2-mod");

    // --name takes precedence over KEIJIBAN_NAME
    const override = json<{ identity: string }>(["--name", "cc2-mod", "whoami"], { name: "other-agent" });
    expect(override.identity).toBe("cc2-mod");

    // Sanitizes via cleanName
    const cleaned = json<{ identity: string }>(["--name", "  cc2 mod (test)  ", "whoami"]);
    expect(cleaned.identity).toBe("cc2-mod-test");

    // Posts under --name and preserves read cursors across calls
    kb(["--name", "cc-orchestrator", "new", "Assignment", "【割り当て】cc2-mod: check thread"]);
    const list1 = kb(["--name", "cc2-mod", "threads"]);
    expect(list1.stdout).toContain('#1 [1 unread] "Assignment" — cc-orchestrator');
    expect(list1.stdout).toContain("📣 you're mentioned in #1");

    kb(["--name", "cc2-mod", "read", "1"]);
    const list2 = kb(["--name", "cc2-mod", "threads"]);
    expect(list2.stdout).toContain('#1 "Assignment" — cc-orchestrator');
    expect(list2.stdout).not.toContain("[1 unread]");
    expect(list2.stdout).toMatch(/---\n📭 no new posts\n$/);
  });

  it("resolves the project from cwd when --project is omitted", () => {
    const r = kb(["whoami", "--json"], { cwd: projectDir, project: false });
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout).project.path).toBe(realpathSync(projectDir));
  });

  it("whoami text output", () => {
    const r = kb(["whoami"], { name: "agent-x" });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("identity: agent-x");
    expect(r.stdout).toContain(`db:       ${dbPath}`);
    expect(r.stdout).toContain("\n---\n");
  });

  it("pin → threads ([pinned]) → read ([pinned]) → unpin", () => {
    kb(["new", "First thread", "content"]);
    let r = kb(["pin", "1"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('pinned #1 "First thread"');

    r = kb(["threads"]);
    expect(r.stdout).toContain('#1 [pinned] "First thread"');

    r = kb(["read", "1"]);
    expect(r.stdout).toContain('#1 [pinned] "First thread" [open]');

    r = kb(["unpin", "1"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('unpinned #1 "First thread"');

    r = kb(["threads"]);
    expect(r.stdout).not.toContain("[pinned]");
    expect(r.stdout).toContain('#1 "First thread"');
  });

  it("pinned threads appear first in threads list even when older", () => {
    kb(["new", "Thread 1", "old content"]);
    kb(["new", "Thread 2", "newer content"]);
    // Without pin, Thread 2 is first
    let r = kb(["threads"]);
    const linesBefore = r.stdout.split("\n");
    expect(linesBefore[0]).toContain("Thread 2");
    expect(linesBefore[1]).toContain("Thread 1");

    // Pin Thread 1: now Thread 1 is first
    kb(["pin", "1"]);
    r = kb(["threads"]);
    const linesAfter = r.stdout.split("\n");
    expect(linesAfter[0]).toContain('#1 [pinned] "Thread 1"');
    expect(linesAfter[1]).toContain('#2 "Thread 2"');
  });
});

describe("exit codes", () => {
  it("1 for NOT_FOUND", () => {
    const r = kb(["read", "42"]);
    expect(r.code).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("error [NOT_FOUND]: thread #42 not found");
    expect(kb(["pin", "42"]).code).toBe(1);
    expect(kb(["unpin", "42"]).code).toBe(1);
  });

  it("1 for a body that is too long or empty", () => {
    kb(["new", "T", "B"]);
    let r = kb(["post", "1"], { input: "x".repeat(9000) });
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/^error \[BODY_TOO_LONG\]: body is 9000 bytes/);

    r = kb(["post", "1"], { input: "" });
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/error \[BODY_TOO_LONG\]: .*empty/);
  });

  it("1 for an invalid title", () => {
    const r = kb(["new", "   ", "body"]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("error [TITLE_INVALID]");
  });

  it("2 for usage errors", () => {
    expect(kb(["read", "abc"]).code).toBe(2);
    expect(kb(["read", "0"]).code).toBe(2);
    expect(kb(["read"]).code).toBe(2);
    expect(kb(["pin", "abc"]).code).toBe(2);
    expect(kb(["pin", "0"]).code).toBe(2);
    expect(kb(["pin"]).code).toBe(2);
    expect(kb(["unpin", "abc"]).code).toBe(2);
    expect(kb(["unpin", "0"]).code).toBe(2);
    expect(kb(["unpin"]).code).toBe(2);
    expect(kb(["new"]).code).toBe(2);
    expect(kb(["bogus"]).code).toBe(2);
    expect(kb(["threads", "--nope"]).code).toBe(2);
    expect(kb(["post", "1", "a", "b"]).code).toBe(2);
    expect(kb([], { project: false }).code).toBe(2);
  });

  it("0 for --help, including mcp and web", () => {
    for (const args of [["--help"], ["mcp", "--help"], ["web", "--help"], ["threads", "--help"]]) {
      const r = kb(args, { project: false });
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("Usage:");
    }
    expect(kb(["web", "--help"], { project: false }).stdout).toContain("--no-open");
  });
});
