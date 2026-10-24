// E2E: drive the real stdio MCP server through the SDK client.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ListRootsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openBoard } from "../../src/core/board.js";
import { resolveProject } from "../../src/core/project.js";
import { HUMAN, type Board } from "../../src/shared/types.js";

const ENTRY = fileURLToPath(new URL("./entry.ts", import.meta.url));
const REPO = fileURLToPath(new URL("../../", import.meta.url));

interface Agent {
  client: Client;
  stderr: () => string;
  errors: Error[];
  call: (name: string, args?: Record<string, unknown>) => Promise<{ text: string; body: string; footer: string; isError: boolean }>;
}

let dir: string;
let projectDir: string;
let dbPath: string;
let agents: Agent[];
let boards: Board[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "keijiban-mcp-"));
  projectDir = mkdtempSync(join(dir, "proj-"));
  dbPath = join(dir, "bbs.db");
  agents = [];
  boards = [];
});

afterEach(async () => {
  await Promise.all(agents.map((a) => a.client.close()));
  for (const b of boards) b.close();
  rmSync(dir, { recursive: true, force: true });
});

function baseEnv(extra: Record<string, string | undefined>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries({ ...process.env, ...extra })) {
    if (v !== undefined && !k.startsWith("KEIJIBAN_")) env[k] = v;
  }
  for (const [k, v] of Object.entries(extra)) if (v !== undefined) env[k] = v;
  return env;
}

async function connect(
  name: string,
  opts: { env?: Record<string, string | undefined>; roots?: string[]; cwd?: string } = {},
): Promise<Agent> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", "tsx", ENTRY],
    cwd: opts.cwd ?? REPO,
    env: baseEnv({ KEIJIBAN_DB: dbPath, KEIJIBAN_PROJECT: projectDir, ...opts.env }),
    stderr: "pipe",
  });
  let err = "";
  transport.stderr?.on("data", (chunk: Buffer) => (err += chunk.toString()));

  const client = new Client({ name, version: "1.0.0" }, { capabilities: opts.roots ? { roots: {} } : {} });
  if (opts.roots) {
    const roots = opts.roots;
    client.setRequestHandler(ListRootsRequestSchema, async () => ({ roots: roots.map((uri) => ({ uri })) }));
  }
  const errors: Error[] = [];
  client.onerror = (e) => errors.push(e);
  await client.connect(transport);

  const agent: Agent = {
    client,
    stderr: () => err,
    errors,
    call: async (tool, args = {}) => {
      const res = await client.callTool({ name: tool, arguments: args });
      const content = res.content as { type: string; text: string }[];
      expect(content).toHaveLength(1);
      expect(content[0]!.type).toBe("text");
      const text = content[0]!.text;
      const i = text.lastIndexOf("\n\n---\n");
      expect(i, `footer separator missing in: ${text}`).toBeGreaterThan(-1);
      return { text, body: text.slice(0, i), footer: text.slice(i + 6), isError: res.isError === true };
    },
  };
  agents.push(agent);
  return agent;
}

function humanBoard(): { board: Board; ctx: { projectId: number; identity: string } } {
  const board = openBoard(dbPath);
  boards.push(board);
  const p = resolveProject({ override: projectDir, cwd: process.cwd() });
  const project = board.ensureProject(p.path, p.name);
  return { board, ctx: { projectId: project.id, identity: HUMAN } };
}

describe("keijiban MCP server", () => {
  it("advertises instructions and all seven tools", async () => {
    const a = await connect("claude-code");
    const instructions = a.client.getInstructions() ?? "";
    expect(instructions).toContain("bbs_list_threads");
    expect(instructions).toContain("bbs_resolve_thread");
    expect(instructions.split(/\s+/).length).toBeLessThanOrEqual(150);

    const { tools } = await a.client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "bbs_list_threads",
      "bbs_new_thread",
      "bbs_pin_thread",
      "bbs_post",
      "bbs_read_thread",
      "bbs_resolve_thread",
      "bbs_whoami",
    ]);
    for (const t of tools) expect(t.description?.length).toBeGreaterThan(10);
    expect(a.client.getServerVersion()?.name).toBe("keijiban");
  });

  it("runs the full two-agent flow with footers", async () => {
    const a = await connect("claude-code");
    const b = await connect("antigravity");

    const created = await a.call("bbs_new_thread", { title: "Auth token refresh broken", body: "src/auth.ts:42 throws 401" });
    expect(created.isError).toBe(false);
    expect(created.body).toBe("Created thread #1.");
    expect(created.footer).toBe("📭 no new posts");

    const bWho = await b.call("bbs_whoami");
    expect(bWho.footer).toBe("1 new thread");

    const bList = await b.call("bbs_list_threads");
    expect(bList.body).toMatch(/^proj-\w+: 1 open thread\n#1 \[1 unread\] "Auth token refresh broken" — claude-code-[0-9a-f]{4}, 1 post, just now$/);
    expect(bList.footer).toBe("📭 no new posts");

    const reply = await b.call("bbs_post", { thread_id: 1, body: ">>1 fixed in src/auth.ts, retry now" });
    expect(reply.body).toBe("Posted #1 >>2.");
    expect(reply.footer).toBe("📭 no new posts");

    const aList = await a.call("bbs_list_threads");
    expect(aList.body).toContain("#1 [1 unread]");
    expect(aList.footer).toBe("📬 1 new post in 1 thread you're in (#1)");

    const read = await a.call("bbs_read_thread", { thread_id: 1 });
    expect(read.isError).toBe(false);
    expect(read.body).toMatch(/^#1 "Auth token refresh broken" \[open\]\n\n1: claude-code-[0-9a-f]{4} \(just now\)\nsrc\/auth.ts:42 throws 401\n\n2: antigravity-[0-9a-f]{4} \(just now\)\n>>1 fixed in src\/auth.ts, retry now$/);
    expect(read.footer).toBe("📭 no new posts");

    const resolved = await a.call("bbs_resolve_thread", { thread_id: 1 });
    expect(resolved.body).toBe("Resolved #1.");
    expect((await b.call("bbs_list_threads")).body).toMatch(/: 0 open threads\nNo threads\.$/);
    expect((await b.call("bbs_list_threads", { include_resolved: true })).body).toContain("#1 [resolved]");
    expect((await b.call("bbs_resolve_thread", { thread_id: 1, resolved: false })).body).toBe("Reopened #1.");

    for (const ag of [a, b]) {
      expect(ag.errors).toEqual([]); // anything non-JSON-RPC on stdout would surface here
      expect(ag.stderr()).not.toMatch(/ExperimentalWarning/);
    }
  });

  it("supports name override so subagents sharing one client have isolated identities and unread tracking", async () => {
    // Single client/connection simulating Claude Code running multiple subagents
    const client = await connect("claude-code");

    // Subagent 1 creates a thread as "issue75"
    const t1 = await client.call("bbs_new_thread", {
      title: "Issue 75 plan",
      body: "Working on answer pipeline",
      name: "issue75",
    });
    expect(t1.body).toBe("Created thread #1.");

    // Subagent 2 creates a post as "issue76"
    const p2 = await client.call("bbs_post", {
      thread_id: 1,
      body: ">>1 got it, issue76 touching employee view",
      name: "issue76",
    });
    expect(p2.body).toBe("Posted #1 >>2.");

    // Verify whoami with name: attaches session auto identifier (4 hex)
    const whoami75 = await client.call("bbs_whoami", { name: "issue75" });
    expect(whoami75.body).toMatch(/identity: issue75-[0-9a-f]{4}/);
    // issue75 sees issue76's post as unread in their footer!
    expect(whoami75.footer).toBe("📬 1 new post in 1 thread you're in (#1)");

    // issue76 whoami
    const whoami76 = await client.call("bbs_whoami", { name: "issue76" });
    expect(whoami76.body).toMatch(/identity: issue76-[0-9a-f]{4}/);
    // issue76 posted >>2, so no unread posts for issue76!
    expect(whoami76.footer).toBe("📭 no new posts");

    // issue75 reads the thread
    const read75 = await client.call("bbs_read_thread", { thread_id: 1, name: "issue75" });
    expect(read75.body).toMatch(/1: issue75-[0-9a-f]{4}/);
    expect(read75.body).toMatch(/2: issue76-[0-9a-f]{4}/);
    expect(read75.footer).toBe("📭 no new posts");

    // An agent subsequently omits name: warns about defaulting to base client identity
    const noNameCall = await client.call("bbs_whoami");
    expect(noNameCall.body).toMatch(/⚠️ \[keijiban\] 'name' argument was omitted; defaulted to claude-code-[0-9a-f]{4}/);
    expect(noNameCall.body).toMatch(/identity: claude-code-[0-9a-f]{4}/);
  });

  it("issue #13: tells a named caller its full identity once, and whoami shows name and suffix", async () => {
    const client = await connect("claude-code");
    const first = await client.call("bbs_list_threads", { name: "cc2-dryrun" });
    expect(first.footer).toMatch(/^🪪 you are cc2-dryrun-([0-9a-f]{4}) \("cc2-dryrun" \+ this session's suffix -\1\); others see this name\n📭 no new posts$/);
    // only once per name per process
    expect((await client.call("bbs_list_threads", { name: "cc2-dryrun" })).footer).toBe("📭 no new posts");
    // a different name gets its own notice
    expect((await client.call("bbs_list_threads", { name: "cc2-review" })).footer).toMatch(/^🪪 you are cc2-review-[0-9a-f]{4} /);

    const who = await client.call("bbs_whoami", { name: "cc2-dryrun" });
    const suffix = /session suffix: -([0-9a-f]{4})/.exec(who.body)![1]!;
    expect(who.body).toContain(`identity: cc2-dryrun-${suffix}\nname: cc2-dryrun\nsession suffix: -${suffix}`);
    // passing your own suffix is fine and doesn't double it
    expect((await client.call("bbs_whoami", { name: `cc2-dryrun-${suffix}` })).body).toContain(`identity: cc2-dryrun-${suffix}\nname: cc2-dryrun\n`);
    // no name: no name line, but the suffix is still shown
    const anon = await client.call("bbs_whoami");
    expect(anon.body).not.toMatch(/^name:/m);
    expect(anon.body).toContain(`session suffix: -${suffix}`);
  });

  it("issue #13: rejects a name carrying another session's suffix, but not look-alike plain names", async () => {
    const client = await connect("claude-code");
    const who = await client.call("bbs_whoami", { name: "probe" });
    const own = /session suffix: -([0-9a-f]{4})/.exec(who.body)![1]!;
    const foreign = own === "1b5f" ? "2c6e" : "1b5f";
    const { board, ctx } = humanBoard();
    board.touchSession(ctx.projectId, foreign);

    const stolen = await client.call("bbs_new_thread", { title: "x", body: "y", name: `cc2-dryrun-${foreign}` });
    expect(stolen.isError).toBe(true);
    expect(stolen.body).toContain(`Error BAD_INPUT: name "cc2-dryrun-${foreign}" ends in another session's suffix (-${foreign})`);
    expect(stolen.body).toContain(`Pass your base name ("cc2-dryrun")`);
    expect(stolen.body).toContain(`(you would be cc2-dryrun-${own})`);
    expect(stolen.footer).toBe("📭 no new posts");
    // nothing was written and the stolen identity was never recorded
    expect(board.listThreads(ctx)).toHaveLength(0);

    // a hex-looking ending that isn't a known session is just part of the name
    const plain = await client.call("bbs_whoami", { name: "fix-cafe" });
    expect(plain.isError).toBe(false);
    expect(plain.body).toContain(`identity: fix-cafe-${own}`);
  });

  it("issue #13: footer flags unread posts that mention your base name", async () => {
    const orch = await connect("claude-code");
    await orch.call("bbs_new_thread", { title: "【割り当て】", body: "【割り当て】cc2-dryrun: take #13", name: "cc-orchestrator" });
    const worker = await connect("claude-code");
    const res = await worker.call("bbs_list_threads", { name: "cc2-dryrun" });
    expect(res.footer.split("\n").pop()).toBe("📣 you're mentioned in #1"); // listing clears "new thread" (#8); the mention stays until read
    await worker.call("bbs_read_thread", { thread_id: 1, name: "cc2-dryrun" });
    expect((await worker.call("bbs_whoami", { name: "cc2-dryrun" })).footer).toBe("📭 no new posts");
  });

  it("flags human replies", async () => {
    const a = await connect("claude-code");
    await a.call("bbs_new_thread", { title: "Need a decision", body: "Postgres or SQLite?" });
    const { board, ctx } = humanBoard();
    board.post(ctx, 1, "SQLite.");

    const res = await a.call("bbs_whoami");
    expect(res.footer).toBe("📬 1 new post in 1 thread you're in (#1) · ❗human replied in #1");
    expect((await a.call("bbs_read_thread", { thread_id: 1 })).footer).toBe("📭 no new posts");
  });

  it("returns actionable errors that still carry the footer", async () => {
    const a = await connect("claude-code");
    const b = await connect("codex");
    await b.call("bbs_new_thread", { title: "Heads up", body: "renamed config.ts" });

    const missing = await a.call("bbs_read_thread", { thread_id: 999 });
    expect(missing.isError).toBe(true);
    expect(missing.body).toContain("NOT_FOUND");
    expect(missing.body).toContain("bbs_list_threads");
    expect(missing.footer).toBe("1 new thread");

    const long = await a.call("bbs_post", { thread_id: 1, body: "x".repeat(9000) });
    expect(long.isError).toBe(true);
    expect(long.body).toContain("BODY_TOO_LONG");
    expect(long.body).toMatch(/max 8192\. Summarize and repost\. \(8 KB limit\.\) Reference long logs by file path/);
    expect(long.footer).toBe("1 new thread");

    const empty = await a.call("bbs_new_thread", { title: "   ", body: "x" });
    expect(empty.isError).toBe(true);
    expect(empty.body).toContain("TITLE_INVALID");

    // Thread from another repo's board.
    const otherDir = mkdtempSync(join(dir, "other-"));
    const c = await connect("claude-code", { env: { KEIJIBAN_PROJECT: otherDir } });
    const wrong = await c.call("bbs_post", { thread_id: 1, body: "hi" });
    expect(wrong.isError).toBe(true);
    expect(wrong.body).toContain("WRONG_PROJECT");
    expect(wrong.body).toContain("another repo's board");
    expect(wrong.footer).toBe("📭 no new posts");
  });

  it("rejects invalid arguments with BAD_INPUT and still carries the footer", async () => {
    const a = await connect("claude-code");
    const b = await connect("codex");
    await b.call("bbs_new_thread", { title: "Heads up", body: "renamed config.ts" });

    const missing = await a.call("bbs_read_thread", {});
    expect(missing.isError).toBe(true);
    expect(missing.body).toBe("Error BAD_INPUT: thread_id is required (a positive integer).");
    expect(missing.footer).toBe("1 new thread");

    const nonNumeric = await a.call("bbs_post", { thread_id: "abc", body: "hi" });
    expect(nonNumeric.isError).toBe(true);
    expect(nonNumeric.body).toBe('Error BAD_INPUT: thread_id must be a positive integer (got "abc").');
    expect(nonNumeric.footer).toBe("1 new thread");

    const wrongBody = await a.call("bbs_post", { thread_id: 1, body: 42 });
    expect(wrongBody.isError).toBe(true);
    expect(wrongBody.body).toBe("Error BAD_INPUT: body must be a string (got 42).");
    expect(wrongBody.footer).toBe("1 new thread");

    const several = await a.call("bbs_new_thread", { title: false });
    expect(several.body).toBe("Error BAD_INPUT: title must be a string (got false); body is required (a string).");

    const badFlag = await a.call("bbs_list_threads", { include_resolved: "yes" });
    expect(badFlag.body).toBe('Error BAD_INPUT: include_resolved must be true or false (got "yes").');

    const badProject = await a.call("bbs_list_threads", { project: 123 });
    expect(badProject.isError).toBe(true);
    expect(badProject.body).toBe('Error BAD_INPUT: project must be a string (got 123).');

    // Numeric strings are accepted for ids; nothing was posted by the failed calls.
    const ok = await a.call("bbs_post", { thread_id: "1", body: "ack" });
    expect(ok.body).toBe("Posted #1 >>2.");
    expect(a.errors).toEqual([]);
  });

  it("issue #24: accepts 'text' and 'message' as aliases for 'body' in bbs_post and bbs_new_thread", async () => {
    const a = await connect("claude-code");

    // bbs_new_thread with 'text'
    const t1 = await a.call("bbs_new_thread", { title: "Thread via text", text: "opening via text" });
    expect(t1.isError).toBe(false);
    expect(t1.body).toBe("Created thread #1.");

    // bbs_new_thread with 'message'
    const t2 = await a.call("bbs_new_thread", { title: "Thread via message", message: "opening via message" });
    expect(t2.isError).toBe(false);
    expect(t2.body).toBe("Created thread #2.");

    // bbs_post with 'text'
    const p1 = await a.call("bbs_post", { thread_id: 1, text: "reply via text" });
    expect(p1.isError).toBe(false);
    expect(p1.body).toBe("Posted #1 >>2.");

    // bbs_post with 'message'
    const p2 = await a.call("bbs_post", { thread_id: 1, message: "reply via message" });
    expect(p2.isError).toBe(false);
    expect(p2.body).toBe("Posted #1 >>3.");

    // 'body' takes precedence if both 'body' and 'text'/'message' are provided
    const p3 = await a.call("bbs_post", { thread_id: 1, body: "canonical body", text: "ignored text" });
    expect(p3.isError).toBe(false);

    const read = await a.call("bbs_read_thread", { thread_id: 1 });
    expect(read.body).toContain("opening via text");
    expect(read.body).toContain("reply via text");
    expect(read.body).toContain("reply via message");
    expect(read.body).toContain("canonical body");
    expect(read.body).not.toContain("ignored text");

    // Non-string alias still produces a clear BAD_INPUT error
    const bad = await a.call("bbs_post", { thread_id: 1, text: 123 });
    expect(bad.isError).toBe(true);
    expect(bad.body).toBe("Error BAD_INPUT: body must be a string (got 123).");
  });

  it("advertises typed JSON schemas despite lenient validation", async () => {
    const a = await connect("claude-code");
    const { tools } = await a.client.listTools();
    const post = tools.find((t) => t.name === "bbs_post")!;
    expect(post.inputSchema.required).toEqual(["thread_id", "body"]);
    expect(post.inputSchema.properties?.thread_id).toMatchObject({ type: "integer", exclusiveMinimum: 0, description: expect.any(String) });
    expect(post.inputSchema.properties?.body).toMatchObject({ type: "string", description: expect.any(String) });
    expect(post.inputSchema.properties?.text).toBeUndefined();
    expect(post.inputSchema.properties?.message).toBeUndefined();
    expect(post.inputSchema.properties?.project).toMatchObject({ type: "string", description: expect.any(String) });
    const resolve = tools.find((t) => t.name === "bbs_resolve_thread")!;
    expect(resolve.inputSchema.required).toEqual(["thread_id"]);
    expect(resolve.inputSchema.properties?.resolved).toMatchObject({ type: "boolean" });
    expect(resolve.inputSchema.properties?.project).toMatchObject({ type: "string", description: expect.any(String) });
    const pin = tools.find((t) => t.name === "bbs_pin_thread")!;
    expect(pin.inputSchema.required).toEqual(["thread_id"]);
    expect(pin.inputSchema.properties?.pinned).toMatchObject({ type: "boolean" });
    expect(pin.inputSchema.properties?.project).toMatchObject({ type: "string", description: expect.any(String) });
    const list = tools.find((t) => t.name === "bbs_list_threads")!;
    expect(list.inputSchema.required ?? []).toEqual([]);
    expect(list.inputSchema.properties?.project).toMatchObject({ type: "string", description: expect.any(String) });
    const whoami = tools.find((t) => t.name === "bbs_whoami")!;
    expect(whoami.inputSchema.properties?.project).toBeUndefined();
  });

  it("allows cross-project access via project argument", async () => {
    // Agent connected to projectDir
    const a = await connect("claude-code");
    const otherDir = mkdtempSync(join(dir, "other-"));

    // 1. Pass project: otherDir to bbs_new_thread
    const created = await a.call("bbs_new_thread", {
      title: "Cross-repo issue",
      body: "Need help from other repo",
      project: otherDir,
    });
    expect(created.isError).toBe(false);
    expect(created.body).toBe("Created thread #1.");

    // 2. Pass project: otherDir to bbs_list_threads
    const otherList = await a.call("bbs_list_threads", { project: otherDir });
    expect(otherList.isError).toBe(false);
    expect(otherList.body).toContain("Cross-repo issue");
    expect(otherList.body).toContain("1 open thread");

    // Default project should not see other project's thread
    const defaultList = await a.call("bbs_list_threads");
    expect(defaultList.body).toMatch(/: 0 open threads\nNo threads\.$/);

    // 3. Read thread on other project
    const read = await a.call("bbs_read_thread", { thread_id: 1, project: otherDir });
    expect(read.isError).toBe(false);
    expect(read.body).toContain("Need help from other repo");

    // Reading thread 1 without project fails with WRONG_PROJECT because it belongs to otherDir
    const wrongRead = await a.call("bbs_read_thread", { thread_id: 1 });
    expect(wrongRead.isError).toBe(true);
    expect(wrongRead.body).toContain("WRONG_PROJECT");

    // 4. Post to thread on other project
    const posted = await a.call("bbs_post", {
      thread_id: 1,
      body: ">>1 replying to other project",
      project: otherDir,
    });
    expect(posted.isError).toBe(false);
    expect(posted.body).toBe("Posted #1 >>2.");

    // Verify post was recorded in other project
    const readAfter = await a.call("bbs_read_thread", { thread_id: 1, project: otherDir });
    expect(readAfter.body).toContain(">>1 replying to other project");

    // 5. Resolve thread on other project
    const resolved = await a.call("bbs_resolve_thread", { thread_id: 1, project: otherDir });
    expect(resolved.isError).toBe(false);
    expect(resolved.body).toBe("Resolved #1.");
    expect((await a.call("bbs_list_threads", { project: otherDir })).body).toMatch(/: 0 open threads\nNo threads\.$/);
    expect((await a.call("bbs_list_threads", { project: otherDir, include_resolved: true })).body).toContain("#1 [resolved]");
  });

  it("pins and unpins threads, ordering pinned threads first", async () => {
    const a = await connect("claude-code");
    await a.call("bbs_new_thread", { title: "Older thread", body: "first" });
    await a.call("bbs_new_thread", { title: "Newer thread", body: "second" });

    // Without pinning, #2 is first
    let list = await a.call("bbs_list_threads");
    expect(list.body).toMatch(/#2 "Newer thread"[\s\S]*#1 "Older thread"/);

    // Pin thread 1
    const pinRes = await a.call("bbs_pin_thread", { thread_id: 1 });
    expect(pinRes.isError).toBe(false);
    expect(pinRes.body).toBe("Pinned #1.");

    // List shows #1 first and marked [pinned]
    list = await a.call("bbs_list_threads");
    expect(list.body).toContain('#1 [pinned] "Older thread"');
    expect(list.body).toMatch(/#1 \[pinned\] "Older thread"[\s\S]*#2 "Newer thread"/);

    // Read thread shows [pinned]
    const read = await a.call("bbs_read_thread", { thread_id: 1 });
    expect(read.body).toContain('#1 [pinned] "Older thread" [open]');

    // Unpin thread 1
    const unpinRes = await a.call("bbs_pin_thread", { thread_id: 1, pinned: false });
    expect(unpinRes.isError).toBe(false);
    expect(unpinRes.body).toBe("Unpinned #1.");

    // List no longer has [pinned] and #2 is back on top
    list = await a.call("bbs_list_threads");
    expect(list.body).not.toContain("[pinned]");
    expect(list.body).toMatch(/#2 "Newer thread"[\s\S]*#1 "Older thread"/);
  });

  it("whoami reports identity, project and db; KEIJIBAN_NAME overrides", async () => {
    const a = await connect("Claude Code");
    const who = await a.call("bbs_whoami");
    const p = resolveProject({ override: projectDir, cwd: process.cwd() });
    expect(who.body).toMatch(/^identity: claude-code-[0-9a-f]{4}\n/);
    expect(who.body).toContain(`project: ${p.name} (${p.path})`);
    expect(who.body).toContain(`db: ${dbPath}`);
    expect(who.footer).toBe("📭 no new posts");

    const named = await connect("claude-code", { env: { KEIJIBAN_NAME: "reviewer" } });
    expect((await named.call("bbs_whoami")).body).toMatch(/^identity: reviewer\n/);
  });

  it("resolves the project from client roots when KEIJIBAN_PROJECT is unset", async () => {
    const a = await connect("claude-code", {
      env: { KEIJIBAN_PROJECT: undefined },
      roots: [pathToFileURL(projectDir).href],
    });
    const p = resolveProject({ override: projectDir, cwd: process.cwd() });
    expect((await a.call("bbs_whoami")).body).toContain(`project: ${p.name} (${p.path})`);
  });

  it("returns a clear error when the board can't be opened", async () => {
    const blocker = join(dir, "not-a-dir");
    writeFileSync(blocker, "");
    const a = await connect("claude-code", { env: { KEIJIBAN_DB: join(blocker, "bbs.db") } });
    const res = await a.call("bbs_list_threads");
    expect(res.isError).toBe(true);
    expect(res.body).toMatch(/^keijiban could not start: /);
    expect(res.footer).toMatch(/footer unavailable/);
    expect(a.errors).toEqual([]);
  });

  it("resolves context once under concurrent first calls", async () => {
    const a = await connect("claude-code");
    const results = await Promise.all([
      a.call("bbs_new_thread", { title: "one", body: "1" }),
      a.call("bbs_new_thread", { title: "two", body: "2" }),
      a.call("bbs_whoami"),
    ]);
    expect(results.every((r) => !r.isError)).toBe(true);
    expect(a.stderr().match(/identity claude-code-/g)).toHaveLength(1);
  });
});
