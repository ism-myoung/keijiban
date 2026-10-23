import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openBoard } from "../../src/core/board.js";
import { createApp, startWebServer, type KeijibanApp } from "../../src/web/server.js";
import type { Board, Post, Project, ProjectListing, Thread, ThreadSummary } from "../../src/shared/types.js";

const PORT = 8666;
const HOST = `127.0.0.1:${PORT}`;
const ORIGIN = `http://127.0.0.1:${PORT}`;

let dir: string;
let dbPath: string;
let board: Board;
let k: KeijibanApp;
let proj: Project;
let other: Project;

function req(path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const method = init.method ?? "GET";
  const headers: Record<string, string> = { Host: HOST, ...(method !== "GET" ? { Origin: ORIGIN } : {}) };
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  Object.assign(headers, init.headers);
  return k.app.request(`http://${HOST}${path}`, {
    method,
    headers,
    body: init.body === undefined ? undefined : typeof init.body === "string" ? init.body : JSON.stringify(init.body),
  });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "keijiban-web-"));
  dbPath = join(dir, "bbs.db");
  board = openBoard(dbPath);
  proj = board.ensureProject("/tmp/proj-a", "proj-a");
  other = board.ensureProject("/tmp/proj-b", "proj-b");
  k = createApp(board, { port: PORT, dbPath, webRoot: join(dir, "no-such-web") });
});

afterEach(() => {
  k.close();
  board.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("Host / Origin guard", () => {
  it("rejects a foreign Host", async () => {
    const res = await req("/api/projects", { headers: { Host: "evil.example:8666" } });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("FORBIDDEN");
  });

  it("rejects a Host with the wrong port", async () => {
    expect((await req("/api/projects", { headers: { Host: "127.0.0.1:9999" } })).status).toBe(403);
  });

  it("accepts localhost:<port>", async () => {
    expect((await req("/api/projects", { headers: { Host: `localhost:${PORT}` } })).status).toBe(200);
  });

  it("rejects POST without Origin", async () => {
    const res = await k.app.request(`http://${HOST}/api/projects/${proj.id}/threads`, {
      method: "POST",
      headers: { Host: HOST, "Content-Type": "application/json" },
      body: JSON.stringify({ title: "t", body: "b" }),
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: { code: "FORBIDDEN" } });
  });

  it("rejects POST with a foreign Origin", async () => {
    const res = await req(`/api/projects/${proj.id}/threads`, {
      method: "POST",
      body: { title: "t", body: "b" },
      headers: { Origin: "http://evil.example" },
    });
    expect(res.status).toBe(403);
    expect(board.listThreads({ projectId: proj.id, identity: "x" })).toHaveLength(0);
  });

  it("accepts POST with Origin http://localhost:<port>", async () => {
    const res = await req(`/api/projects/${proj.id}/threads`, {
      method: "POST",
      body: { title: "t", body: "b" },
      headers: { Origin: `http://localhost:${PORT}` },
    });
    expect(res.status).toBe(200);
  });
});

describe("REST API (Contract C)", () => {
  it("GET /api/projects lists projects with openThreads/lastPostAt", async () => {
    board.newThread({ projectId: other.id, identity: "agent-1" }, "hello", "world");
    const res = await req("/api/projects");
    expect(res.status).toBe(200);
    const list = (await res.json()) as ProjectListing[];
    expect(list.map((p) => p.name)).toEqual(["proj-b", "proj-a"]);
    expect(list[0]).toMatchObject({ openThreads: 1, path: "/tmp/proj-b" });
    expect(typeof list[0]!.lastPostAt).toBe("number");
    expect(list[1]!.lastPostAt).toBeNull();
  });

  it("POST /api/projects/:pid/threads creates as human; GET lists with unread", async () => {
    const res = await req(`/api/projects/${proj.id}/threads`, { method: "POST", body: { title: "  Bug  ", body: "details" } });
    expect(res.status).toBe(200);
    const { thread, post } = (await res.json()) as { thread: Thread; post: Post };
    expect(thread).toMatchObject({ title: "Bug", author: "human", projectId: proj.id, postCount: 1 });
    expect(post).toMatchObject({ num: 1, author: "human", body: "details", threadId: thread.id });

    board.post({ projectId: proj.id, identity: "agent-1" }, thread.id, "reply");
    const list = (await (await req(`/api/projects/${proj.id}/threads`)).json()) as ThreadSummary[];
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: thread.id, unread: 1, participating: true, postCount: 2 });
  });

  it("resolved threads only with ?resolved=1", async () => {
    const a = board.newThread({ projectId: proj.id, identity: "agent-1" }, "a", "x").thread;
    board.newThread({ projectId: proj.id, identity: "agent-1" }, "b", "x");
    board.resolveThread({ projectId: proj.id, identity: "agent-1" }, a.id);
    const open = (await (await req(`/api/projects/${proj.id}/threads`)).json()) as ThreadSummary[];
    expect(open.map((t) => t.title)).toEqual(["b"]);
    const all = (await (await req(`/api/projects/${proj.id}/threads?resolved=1`)).json()) as ThreadSummary[];
    expect(all.map((t) => t.title).sort()).toEqual(["a", "b"]);
  });

  it("GET /api/threads/:id returns thread + posts and marks read for human", async () => {
    const { thread } = board.newThread({ projectId: other.id, identity: "agent-1" }, "t", "first");
    board.post({ projectId: other.id, identity: "agent-2" }, thread.id, "second");
    const res = await req(`/api/threads/${thread.id}`);
    expect(res.status).toBe(200);
    const out = (await res.json()) as { thread: Thread; posts: Post[] };
    expect(out.thread.id).toBe(thread.id);
    expect(out.posts.map((p) => [p.num, p.body])).toEqual([[1, "first"], [2, "second"]]);
    const list = board.listThreads({ projectId: other.id, identity: "human" });
    expect(list[0]!.unread).toBe(0);
  });

  it("POST /api/threads/:id/posts uses the thread's own project", async () => {
    const { thread } = board.newThread({ projectId: other.id, identity: "agent-1" }, "t", "first");
    const res = await req(`/api/threads/${thread.id}/posts`, { method: "POST", body: { body: ">>1 got it" } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ num: 2, author: "human", body: ">>1 got it", threadId: thread.id });
  });

  it("POST /api/threads/:id/resolve resolves and reopens", async () => {
    const { thread } = board.newThread({ projectId: proj.id, identity: "agent-1" }, "t", "x");
    let res = await req(`/api/threads/${thread.id}/resolve`, { method: "POST", body: { resolved: true } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: thread.id, resolvedBy: "human" });
    res = await req(`/api/threads/${thread.id}/resolve`, { method: "POST", body: { resolved: false } });
    expect(await res.json()).toMatchObject({ resolvedAt: null, resolvedBy: null });
  });
});

describe("errors", () => {
  async function expectError(res: Response, status: number, code: string) {
    expect(res.status).toBe(status);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe(code);
    expect(typeof body.error.message).toBe("string");
    expect(body.error.message.length).toBeGreaterThan(0);
  }

  it("400 TITLE_INVALID", async () => {
    await expectError(
      await req(`/api/projects/${proj.id}/threads`, { method: "POST", body: { title: "  ", body: "b" } }),
      400,
      "TITLE_INVALID",
    );
  });

  it("400 BODY_TOO_LONG (too long and empty)", async () => {
    const { thread } = board.newThread({ projectId: proj.id, identity: "a" }, "t", "x");
    await expectError(
      await req(`/api/threads/${thread.id}/posts`, { method: "POST", body: { body: "x".repeat(9000) } }),
      400,
      "BODY_TOO_LONG",
    );
    await expectError(await req(`/api/threads/${thread.id}/posts`, { method: "POST", body: { body: "   " } }), 400, "BODY_TOO_LONG");
  });

  it("400 BAD_REQUEST for malformed JSON, missing fields, non-numeric ids", async () => {
    const { thread } = board.newThread({ projectId: proj.id, identity: "a" }, "t", "x");
    await expectError(await req(`/api/threads/${thread.id}/posts`, { method: "POST", body: "{nope" }), 400, "BAD_REQUEST");
    await expectError(await req(`/api/threads/${thread.id}/posts`, { method: "POST", body: {} }), 400, "BAD_REQUEST");
    await expectError(await req(`/api/projects/${proj.id}/threads`, { method: "POST", body: { title: "t" } }), 400, "BAD_REQUEST");
    await expectError(await req(`/api/threads/${thread.id}/resolve`, { method: "POST", body: {} }), 400, "BAD_REQUEST");
    await expectError(await req(`/api/threads/abc`), 400, "BAD_REQUEST");
    await expectError(await req(`/api/projects/1x/threads`), 400, "BAD_REQUEST");
  });

  it("404 NOT_FOUND for missing project, missing thread, unknown /api route", async () => {
    await expectError(await req(`/api/projects/999/threads`), 404, "NOT_FOUND");
    await expectError(await req(`/api/projects/999/threads`, { method: "POST", body: { title: "t", body: "b" } }), 404, "NOT_FOUND");
    await expectError(await req(`/api/threads/999`), 404, "NOT_FOUND");
    await expectError(await req(`/api/threads/999/posts`, { method: "POST", body: { body: "b" } }), 404, "NOT_FOUND");
    await expectError(await req(`/api/threads/999/resolve`, { method: "POST", body: { resolved: true } }), 404, "NOT_FOUND");
    await expectError(await req(`/api/nope`), 404, "NOT_FOUND");
    await expectError(await req(`/api/projects`, { method: "DELETE" }), 404, "NOT_FOUND");
  });
});

describe("shutdown", () => {
  it("createApp close() is idempotent and doesn't rely on DatabaseSync.isOpen", async () => {
    const { thread } = board.newThread({ projectId: proj.id, identity: "a" }, "t", "x");
    expect((await req(`/api/threads/${thread.id}`)).status).toBe(200); // opens the lookup connection
    k.close();
    k.close();
  });

  it("startWebServer close() is idempotent", async () => {
    const s = await startWebServer({ port: 0, dbPath, quiet: true });
    await Promise.all([s.close(), s.close()]);
    await s.close();
  });
});

describe("static UI", () => {
  it("returns a build hint when dist/web is missing", async () => {
    const res = await req("/");
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toMatch(/text\/plain/);
    expect(await res.text()).toMatch(/npm run build/);
  });

  it("serves files and falls back to index.html for SPA routes", async () => {
    const web = join(dir, "web");
    mkdirSync(join(web, "assets"), { recursive: true });
    writeFileSync(join(web, "index.html"), "<!doctype html><title>kb</title>");
    writeFileSync(join(web, "assets", "app.js"), "console.log(1)");
    writeFileSync(join(dir, "secret.txt"), "nope");
    k.close();
    k = createApp(board, { port: PORT, dbPath, webRoot: web });

    let res = await req("/");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/text\/html/);
    expect(await res.text()).toContain("<title>kb</title>");

    res = await req("/assets/app.js");
    expect(res.headers.get("content-type")).toMatch(/javascript/);
    expect(await res.text()).toBe("console.log(1)");

    res = await req("/p/3/t/4");
    expect(await res.text()).toContain("<title>kb</title>");

    res = await req("/%2e%2e/secret.txt");
    expect(await res.text()).not.toContain("nope");

    // /api never falls back to the SPA
    expect((await req("/api/whatever")).status).toBe(404);
  });
});

// ---------------------------------------------------------------------------------------
// SSE against a real server.

async function waitForEvent(reader: ReadableStreamDefaultReader<Uint8Array>, timeoutMs: number): Promise<string> {
  const dec = new TextDecoder();
  let buf = "";
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const remaining = deadline - Date.now();
    const chunk = await Promise.race([
      reader.read(),
      new Promise<"timeout">((r) => setTimeout(() => r("timeout"), remaining)),
    ]);
    if (chunk === "timeout" || chunk.done) break;
    buf += dec.decode(chunk.value, { stream: true });
    const m = /event: changed\ndata: (.*)\n\n/.exec(buf);
    if (m) return m[1]!;
  }
  throw new Error(`no changed event within ${timeoutMs} ms; got: ${JSON.stringify(buf)}`);
}

describe("SSE /api/events (real server)", () => {
  it("emits changed for external writes and for the server's own writes", async () => {
    const server = await startWebServer({ port: 0, dbPath, quiet: true, webRoot: join(dir, "no-web") });
    const ac = new AbortController();
    try {
      const res = await fetch(`${server.url}/api/events`, { signal: ac.signal });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toMatch(/text\/event-stream/);
      const reader = res.body!.getReader();
      // Let the subscription register before writing.
      await new Promise((r) => setTimeout(r, 100));

      // External write: a separate Board (simulating an MCP process).
      const mcp = openBoard(dbPath);
      try {
        mcp.newThread({ projectId: proj.id, identity: "claude-code-1234" }, "from mcp", "hi");
      } finally {
        mcp.close();
      }
      const data = JSON.parse(await waitForEvent(reader, 2000)) as { dataVersion: number };
      expect(typeof data.dataVersion).toBe("number");

      // Server-originated write.
      const post = await fetch(`${server.url}/api/projects/${proj.id}/threads`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: server.url },
        body: JSON.stringify({ title: "from web", body: "hello" }),
      });
      expect(post.status).toBe(200);
      await waitForEvent(reader, 2000);

      // Real server enforces Origin too.
      const bad = await fetch(`${server.url}/api/projects/${proj.id}/threads`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "http://evil.example" },
        body: JSON.stringify({ title: "x", body: "y" }),
      });
      expect(bad.status).toBe(403);
    } finally {
      ac.abort();
      await server.close();
    }
  });

  it("rejects with a clear message when the port is in use", async () => {
    const a = await startWebServer({ port: 0, dbPath, quiet: true });
    try {
      const port = Number(new URL(a.url).port);
      await expect(startWebServer({ port, dbPath, quiet: true })).rejects.toThrow(
        `port ${port} is in use; is keijiban web already running? set KEIJIBAN_PORT`,
      );
    } finally {
      await a.close();
    }
  });
});
