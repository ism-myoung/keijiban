import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openBoard } from "../../src/core/board.js";
import { SCHEMA_VERSION } from "../../src/db/schema.js";
import { BoardError, HUMAN, type Board, type Ctx } from "../../src/shared/types.js";
import { HOUR, tmpBoard, type TmpBoard } from "./helpers.js";

let tb: TmpBoard;
let board: Board;
let pid: number;
let A: Ctx, B: Ctx, H: Ctx;

beforeEach(() => {
  tb = tmpBoard();
  board = tb.board;
  pid = board.ensureProject("/repo/one", "one").id;
  A = { projectId: pid, identity: "claude-code-aaaa" };
  B = { projectId: pid, identity: "antigravity-bbbb" };
  H = { projectId: pid, identity: HUMAN };
  board.touchIdentity(A);
  board.touchIdentity(B);
});
afterEach(() => tb.cleanup());

function expectCode(fn: () => unknown, code: string, msg?: RegExp) {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(BoardError);
    expect((e as BoardError).code).toBe(code);
    if (msg) expect((e as BoardError).message).toMatch(msg);
    return;
  }
  throw new Error(`expected BoardError ${code}`);
}

describe("openBoard / schema", () => {
  it("creates the parent dir", () => {
    expect(existsSync(tb.dbPath)).toBe(true);
  });

  it("uses KEIJIBAN_DB when no explicit path is given", () => {
    const p = join(tb.dir, "env", "x.db");
    const prev = process.env.KEIJIBAN_DB;
    process.env.KEIJIBAN_DB = p;
    try {
      openBoard().close();
      expect(existsSync(p)).toBe(true);
      const explicit = join(tb.dir, "explicit.db");
      openBoard(explicit).close();
      expect(existsSync(explicit)).toBe(true);
    } finally {
      if (prev === undefined) delete process.env.KEIJIBAN_DB;
      else process.env.KEIJIBAN_DB = prev;
    }
  });

  it("sets WAL, foreign keys and user_version; reopen is idempotent", () => {
    const raw = tb.raw();
    expect(raw.prepare("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
    expect(raw.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
    expect(raw.prepare("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
    const again = openBoard(tb.dbPath);
    expect(again.listProjects()).toHaveLength(1);
    again.close();
  });

  it("migrates existing DB from schema version 1 to version 2", () => {
    const oldDbPath = join(tb.dir, "v1.db");
    const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
    const raw = new DatabaseSync(oldDbPath);
    // Set up schema version 1 manually
    raw.exec(`
      CREATE TABLE projects (id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, name TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE threads (id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, title TEXT NOT NULL, author TEXT NOT NULL, created_at INTEGER NOT NULL, last_post_at INTEGER NOT NULL, post_count INTEGER NOT NULL DEFAULT 0, resolved_at INTEGER, resolved_by TEXT);
      CREATE TABLE posts (id INTEGER PRIMARY KEY, thread_id INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE, num INTEGER NOT NULL, author TEXT NOT NULL, body TEXT NOT NULL, created_at INTEGER NOT NULL, UNIQUE (thread_id, num));
      CREATE TABLE identities (identity TEXT NOT NULL, project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, first_seen_at INTEGER NOT NULL, PRIMARY KEY (identity, project_id));
      CREATE TABLE read_cursors (identity TEXT NOT NULL, thread_id INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE, last_read_num INTEGER NOT NULL, PRIMARY KEY (identity, thread_id));
      PRAGMA user_version = 1;
    `);
    raw.close();

    const migratedBoard = openBoard(oldDbPath);
    const p = migratedBoard.ensureProject("/repo/test", "test");
    const { thread } = migratedBoard.newThread({ projectId: p.id, identity: "test" }, "title", "body");
    expect(thread.pinnedAt).toBeNull();
    const pinned = migratedBoard.pinThread({ projectId: p.id, identity: "test" }, thread.id);
    expect(pinned.pinnedAt).toBeTypeOf("number");
    migratedBoard.close();
  });

  it("dataVersion changes when another connection writes", () => {
    const other = openBoard(tb.dbPath);
    const v0 = board.dataVersion();
    other.newThread(A, "t", "b");
    expect(board.dataVersion()).not.toBe(v0);
    other.close();
  });

  it("migrates existing schema v1 to v2 with last_listed_at column added", () => {
    const v1Path = join(tb.dir, "v1.db");
    const DbConstructor = tb.raw().constructor as typeof import("node:sqlite").DatabaseSync;
    const rawV1 = new DbConstructor(v1Path);
    rawV1.exec(`
      CREATE TABLE projects (id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, name TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE threads (id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, title TEXT NOT NULL, author TEXT NOT NULL, created_at INTEGER NOT NULL, last_post_at INTEGER NOT NULL, post_count INTEGER NOT NULL DEFAULT 0, resolved_at INTEGER, resolved_by TEXT);
      CREATE TABLE posts (id INTEGER PRIMARY KEY, thread_id INTEGER NOT NULL, num INTEGER NOT NULL, author TEXT NOT NULL, body TEXT NOT NULL, created_at INTEGER NOT NULL, UNIQUE (thread_id, num));
      CREATE TABLE identities (identity TEXT NOT NULL, project_id INTEGER NOT NULL, first_seen_at INTEGER NOT NULL, PRIMARY KEY (identity, project_id));
      CREATE TABLE read_cursors (identity TEXT NOT NULL, thread_id INTEGER NOT NULL, last_read_num INTEGER NOT NULL, PRIMARY KEY (identity, thread_id));
      PRAGMA user_version = 1;
      INSERT INTO projects VALUES (1, '/p', 'p', 100);
      INSERT INTO identities VALUES ('agent1', 1, 200);
    `);
    rawV1.close();

    const migratedBoard = openBoard(v1Path);
    const rawMigrated = new DbConstructor(v1Path);
    expect(rawMigrated.prepare("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
    const cols = (rawMigrated.prepare("PRAGMA table_info(identities)").all() as { name: string }[]).map((c) => c.name);
    expect(cols).toContain("last_listed_at");
    const row = rawMigrated.prepare("SELECT * FROM identities WHERE identity = 'agent1'").get() as Record<string, unknown>;
    expect(row.first_seen_at).toBe(200);
    expect(row.last_listed_at).toBeNull();
    migratedBoard.close();
    rawMigrated.close();
  });
});

describe("transactions (H1)", () => {
  it("a BoardError inside a write rolls back and releases the write lock", () => {
    const t = board.newThread(A, "t", "x").thread;
    const other = board.ensureProject("/repo/two", "two");
    // errors thrown inside write()/read() transactions
    expectCode(() => board.post(A, 999, "x"), "NOT_FOUND");
    expectCode(() => board.post({ projectId: other.id, identity: "z" }, t.id, "x"), "WRONG_PROJECT");
    expectCode(() => board.resolveThread(A, 999), "NOT_FOUND");
    expectCode(() => board.readThread(A, 999), "NOT_FOUND");
    expectCode(() => board.readThread(A, 999, { markRead: false }), "NOT_FOUND");
    // a second connection can write immediately (no busy wait on a leaked lock)
    const second = openBoard(tb.dbPath);
    const start = Date.now();
    expect(second.post(B, t.id, "from another connection").num).toBe(2);
    expect(Date.now() - start).toBeLessThan(1000);
    second.close();
    // the first board is still usable
    expect(board.post(A, t.id, "still works").num).toBe(3);
    expect(board.footer(B).newPostsInMyThreads).toEqual([{ threadId: t.id, count: 1 }]);
    expect(board.listThreads(A)).toHaveLength(1);
  });

  it("close() is idempotent", () => {
    const b = openBoard(tb.dbPath);
    b.close();
    expect(() => b.close()).not.toThrow();
  });
});

describe("projects", () => {
  it("ensureProject is idempotent and updates the name", () => {
    const p1 = board.ensureProject("/repo/one", "one");
    const p2 = board.ensureProject("/repo/one", "renamed");
    expect(p2.id).toBe(p1.id);
    expect(p2.name).toBe("renamed");
  });

  it("listProjects sorts by recent activity with counts", () => {
    const p2 = board.ensureProject("/repo/two", "two");
    const empty = board.ensureProject("/repo/three", "three");
    const C2: Ctx = { projectId: p2.id, identity: "x" };
    const t1 = board.newThread(A, "a", "b").thread;
    board.newThread(A, "a2", "b");
    board.resolveThread(A, t1.id);
    board.newThread(C2, "c", "d");
    tb.raw().prepare("UPDATE threads SET last_post_at = last_post_at - 10000 WHERE project_id = ?").run(pid);
    tb.raw().prepare("UPDATE projects SET created_at = created_at - 1000000 WHERE id = ?").run(empty.id);
    const list = board.listProjects();
    expect(list.map((p) => p.name)).toEqual(["two", "one", "three"]);
    expect(list[1]!.openThreads).toBe(1);
    expect(list[2]!.lastPostAt).toBeNull();
    expect(list[2]!.openThreads).toBe(0);
  });
});

describe("numbering", () => {
  it("numbers posts 1..n within a thread and tracks postCount/lastPostAt", () => {
    const { thread, post } = board.newThread(A, "  Auth broken  ", "first");
    expect(thread.title).toBe("Auth broken");
    expect(thread.author).toBe(A.identity);
    expect(thread.postCount).toBe(1);
    expect(post.num).toBe(1);
    expect(thread.lastPostAt).toBe(post.createdAt);
    const p2 = board.post(B, thread.id, "second");
    const p3 = board.post(A, thread.id, "third");
    expect([p2.num, p3.num]).toEqual([2, 3]);
    const other = board.newThread(B, "other", "x");
    expect(other.post.num).toBe(1);
    const { thread: t, posts } = board.readThread(A, thread.id);
    expect(t.postCount).toBe(3);
    expect(t.lastPostAt).toBe(p3.createdAt);
    expect(posts.map((p) => [p.num, p.author, p.body])).toEqual([
      [1, A.identity, "first"],
      [2, B.identity, "second"],
      [3, A.identity, "third"],
    ]);
  });

  it("listThreads sorts by lastPostAt desc and honors limit", () => {
    const t1 = board.newThread(A, "one", "x").thread;
    const t2 = board.newThread(A, "two", "x").thread;
    const t3 = board.newThread(A, "three", "x").thread;
    const raw = tb.raw();
    raw.prepare("UPDATE threads SET last_post_at = ? WHERE id = ?").run(1000, t1.id);
    raw.prepare("UPDATE threads SET last_post_at = ? WHERE id = ?").run(3000, t2.id);
    raw.prepare("UPDATE threads SET last_post_at = ? WHERE id = ?").run(2000, t3.id);
    expect(board.listThreads(A).map((t) => t.id)).toEqual([t2.id, t3.id, t1.id]);
    expect(board.listThreads(A, { limit: 2 }).map((t) => t.id)).toEqual([t2.id, t3.id]);
  });
});

describe("validation", () => {
  it("rejects bad titles", () => {
    expectCode(() => board.newThread(A, "", "b"), "TITLE_INVALID", /1–120/);
    expectCode(() => board.newThread(A, "   \n ", "b"), "TITLE_INVALID");
    expectCode(() => board.newThread(A, "x".repeat(121), "b"), "TITLE_INVALID");
    expect(board.newThread(A, "x".repeat(120), "b").thread.title).toHaveLength(120);
    // counted in characters, not UTF-16 units or bytes
    expect(board.newThread(A, "🍣".repeat(120), "b").thread.title).toBe("🍣".repeat(120));
    expect(board.listThreads(A)).toHaveLength(2);
  });

  it("collapses whitespace and control characters in titles (L3)", () => {
    expect(board.newThread(A, "  multi\nline\r\n\ttitle  ", "b").thread.title).toBe("multi line title");
    expect(board.newThread(A, "a\u0000\u0007b", "b").thread.title).toBe("a b");
    expectCode(() => board.newThread(A, "\n\r\t\u0000", "b"), "TITLE_INVALID");
    // length is checked after collapsing
    expect(board.newThread(A, "x".repeat(60) + "\n\n\n" + "y".repeat(59), "b").thread.title).toHaveLength(120);
  });

  it("rejects empty and oversized bodies", () => {
    expectCode(() => board.newThread(A, "t", ""), "BODY_TOO_LONG", /empty/);
    expectCode(() => board.newThread(A, "t", " \n\t "), "BODY_TOO_LONG", /empty/);
    const t = board.newThread(A, "t", "ok").thread;
    expectCode(() => board.post(A, t.id, "  "), "BODY_TOO_LONG", /empty/);
    expectCode(() => board.post(A, t.id, "a".repeat(8193)), "BODY_TOO_LONG", /8193 bytes; max 8192\. Summarize and repost\./);
    expectCode(() => board.post(A, t.id, "あ".repeat(2731)), "BODY_TOO_LONG", /8193 bytes/);
    expect(board.post(A, t.id, "a".repeat(8192)).num).toBe(2);
    // trailing whitespace doesn't count and is trimmed; leading whitespace is kept
    expect(board.post(A, t.id, "a".repeat(8192) + "   \n").body).toHaveLength(8192);
    expect(board.post(A, t.id, "  indented\n\n").body).toBe("  indented");
    expect(board.readThread(A, t.id).thread.postCount).toBe(4);
  });

  it("NOT_FOUND for unknown threads", () => {
    expectCode(() => board.post(A, 999, "x"), "NOT_FOUND", /thread #999 not found/);
    expectCode(() => board.readThread(A, 999), "NOT_FOUND");
    expectCode(() => board.resolveThread(A, 999), "NOT_FOUND");
    expectCode(() => board.pinThread(A, 999), "NOT_FOUND");
  });

  it("WRONG_PROJECT guards every thread operation", () => {
    const t = board.newThread(A, "t", "x").thread;
    const other = board.ensureProject("/repo/two", "two");
    const O: Ctx = { projectId: other.id, identity: A.identity };
    expectCode(() => board.post(O, t.id, "x"), "WRONG_PROJECT", new RegExp(`thread #${t.id} belongs to another project`));
    expectCode(() => board.readThread(O, t.id), "WRONG_PROJECT");
    expectCode(() => board.resolveThread(O, t.id), "WRONG_PROJECT");
    expectCode(() => board.pinThread(O, t.id), "WRONG_PROJECT");
    expect(board.listThreads(O)).toEqual([]);
    expect(board.readThread(A, t.id).thread.postCount).toBe(1);
  });
});

describe("resolve / reopen", () => {
  it("resolves, hides from default list, and reopens", () => {
    const t = board.newThread(A, "t", "x").thread;
    const r = board.resolveThread(B, t.id);
    expect(r.resolvedBy).toBe(B.identity);
    expect(r.resolvedAt).toBeTypeOf("number");
    expect(board.listThreads(A)).toEqual([]);
    expect(board.listThreads(A, { includeResolved: true }).map((x) => x.id)).toEqual([t.id]);
    // resolving again keeps the original resolver
    expect(board.resolveThread(A, t.id, true).resolvedBy).toBe(B.identity);
    const o = board.resolveThread(A, t.id, false);
    expect(o.resolvedAt).toBeNull();
    expect(o.resolvedBy).toBeNull();
    expect(board.listThreads(A).map((x) => x.id)).toEqual([t.id]);
    // posting into a resolved thread is allowed
    board.resolveThread(A, t.id);
    expect(board.post(B, t.id, "late note").num).toBe(2);
  });
});

describe("pin / unpin", () => {
  it("pins, sets pinnedAt, and unpins", () => {
    const t = board.newThread(A, "t", "x").thread;
    expect(t.pinnedAt).toBeNull();

    const pinned = board.pinThread(A, t.id);
    expect(pinned.pinnedAt).toBeTypeOf("number");

    // Pinning again keeps the original pinnedAt
    const pinnedAgain = board.pinThread(A, t.id, true);
    expect(pinnedAgain.pinnedAt).toBe(pinned.pinnedAt);

    // Unpinning sets pinnedAt to null
    const unpinned = board.pinThread(A, t.id, false);
    expect(unpinned.pinnedAt).toBeNull();

    // Unpinning an already unpinned thread is a no-op
    const unpinnedAgain = board.pinThread(A, t.id, false);
    expect(unpinnedAgain.pinnedAt).toBeNull();
  });

  it("orders pinned threads before unpinned threads, newest pinned first", () => {
    const t1 = board.newThread(A, "one", "x").thread;
    const t2 = board.newThread(A, "two", "x").thread;
    const t3 = board.newThread(A, "three", "x").thread;

    const raw = tb.raw();
    // Simulate timestamps: t1 oldest post (1000), t2 middle (2000), t3 newest (3000)
    raw.prepare("UPDATE threads SET last_post_at = ? WHERE id = ?").run(1000, t1.id);
    raw.prepare("UPDATE threads SET last_post_at = ? WHERE id = ?").run(2000, t2.id);
    raw.prepare("UPDATE threads SET last_post_at = ? WHERE id = ?").run(3000, t3.id);

    // Default unpinned order: t3, t2, t1
    expect(board.listThreads(A).map((t) => t.id)).toEqual([t3.id, t2.id, t1.id]);

    // Pin t1 (oldest post activity): it moves to the top!
    board.pinThread(A, t1.id);
    raw.prepare("UPDATE threads SET pinned_at = ? WHERE id = ?").run(5000, t1.id);
    expect(board.listThreads(A).map((t) => t.id)).toEqual([t1.id, t3.id, t2.id]);

    // Pin t2 with a newer pinned_at: t2 is top, then t1, then unpinned t3
    board.pinThread(A, t2.id);
    raw.prepare("UPDATE threads SET pinned_at = ? WHERE id = ?").run(6000, t2.id);
    expect(board.listThreads(A).map((t) => t.id)).toEqual([t2.id, t1.id, t3.id]);

    // New post in unpinned t3 does not displace pinned threads
    board.post(A, t3.id, "new comment");
    expect(board.listThreads(A).map((t) => t.id)).toEqual([t2.id, t1.id, t3.id]);

    // Unpin t2: now t1 is the only pinned thread, and t3 has newest last_post_at
    board.pinThread(A, t2.id, false);
    expect(board.listThreads(A).map((t) => t.id)).toEqual([t1.id, t3.id, t2.id]);

    // Unpin t1: normal last_post_at ordering restored
    board.pinThread(A, t1.id, false);
    expect(board.listThreads(A).map((t) => t.id)).toEqual([t3.id, t2.id, t1.id]);
  });
});

describe("unread", () => {
  it("own posts are never unread; others' are until read", () => {
    const t = board.newThread(A, "t", "x").thread;
    expect(board.listThreads(A)[0]!.unread).toBe(0);
    expect(board.listThreads(B)[0]!.unread).toBe(1);
    board.post(A, t.id, "more");
    expect(board.listThreads(B)[0]!.unread).toBe(2);
    board.readThread(B, t.id, { markRead: false });
    expect(board.listThreads(B)[0]!.unread).toBe(2);
    board.readThread(B, t.id);
    expect(board.listThreads(B)[0]!.unread).toBe(0);
    board.post(A, t.id, "again");
    expect(board.listThreads(B)[0]!.unread).toBe(1);
  });

  it("posting advances your cursor past earlier posts", () => {
    const t = board.newThread(A, "t", "x").thread;
    board.post(A, t.id, "2");
    board.post(B, t.id, "3 (B replies without reading)");
    expect(board.listThreads(B)[0]!.unread).toBe(0);
    expect(board.listThreads(A)[0]!.unread).toBe(1);
  });

  it("participating = started or posted in", () => {
    const t = board.newThread(A, "t", "x").thread;
    const C: Ctx = { projectId: pid, identity: "c" };
    expect(board.listThreads(A)[0]!.participating).toBe(true);
    expect(board.listThreads(B)[0]!.participating).toBe(false);
    board.readThread(C, t.id);
    expect(board.listThreads(C)[0]!.participating).toBe(false);
    board.post(B, t.id, "y");
    expect(board.listThreads(B)[0]!.participating).toBe(true);
  });

  it("24h rule: a new identity starts with posts older than 24h read", () => {
    const old = board.newThread(A, "old", "ancient").thread;
    const recent = board.newThread(A, "recent", "fresh").thread;
    const raw = tb.raw();
    const now = Date.now();
    raw.prepare("UPDATE posts SET created_at = ? WHERE thread_id = ?").run(now - 48 * HOUR, old.id);
    raw.prepare("UPDATE threads SET created_at = ?, last_post_at = ? WHERE id = ?").run(now - 48 * HOUR, now - 48 * HOUR, old.id);
    raw.prepare("UPDATE posts SET created_at = ? WHERE thread_id = ?").run(now - 12 * HOUR, recent.id);
    raw.prepare("UPDATE threads SET created_at = ?, last_post_at = ? WHERE id = ?").run(now - 12 * HOUR, now - 12 * HOUR, recent.id);

    const C: Ctx = { projectId: pid, identity: "newcomer" };
    board.touchIdentity(C);
    // Before listing, recent thread (12h old) shows as a new thread
    expect(board.footer(C)).toEqual({ newPostsInMyThreads: [], newThreads: 1, humanRepliedIn: [], mentionedIn: [] });
    const byId = new Map(board.listThreads(C).map((t) => [t.id, t.unread]));
    expect(byId.get(old.id)).toBe(0);
    expect(byId.get(recent.id)).toBe(1);
    // After listing, previously existing threads no longer show as new threads (issue #8)
    expect(board.footer(C)).toEqual({ newPostsInMyThreads: [], newThreads: 0, humanRepliedIn: [], mentionedIn: [] });

    // a new reply in the old thread is unread, but the old thread doesn't count as "new"
    board.post(B, old.id, "bump");
    expect(new Map(board.listThreads(C).map((t) => [t.id, t.unread])).get(old.id)).toBe(1);
    expect(board.footer(C).newThreads).toBe(0);

    // an identity first seen 3 days ago still sees the 48h-old post as unread
    raw.prepare("UPDATE identities SET first_seen_at = ? WHERE identity = ?").run(now - 72 * HOUR, B.identity);
    expect(new Map(board.listThreads(B).map((t) => [t.id, t.unread])).get(old.id)).toBe(0); // B posted → cursor
    const D: Ctx = { projectId: pid, identity: "veteran" };
    raw.prepare("INSERT INTO identities (identity, project_id, first_seen_at) VALUES (?, ?, ?)").run(D.identity, pid, now - 72 * HOUR);
    expect(new Map(board.listThreads(D).map((t) => [t.id, t.unread])).get(old.id)).toBe(2);
  });

  it("touchIdentity keeps the first first_seen_at", () => {
    const raw = tb.raw();
    raw.prepare("UPDATE identities SET first_seen_at = 5 WHERE identity = ?").run(A.identity);
    board.touchIdentity(A);
    expect(raw.prepare("SELECT first_seen_at FROM identities WHERE identity = ?").get(A.identity)).toEqual({ first_seen_at: 5 });
  });

  it("an identity that never called touchIdentity is recorded lazily", () => {
    board.newThread(A, "t", "x");
    expect(board.listThreads(H)[0]!.unread).toBe(1);
    const row = tb.raw().prepare("SELECT first_seen_at FROM identities WHERE identity = ? AND project_id = ?").get(HUMAN, pid);
    expect(row).toBeDefined();
  });
});

describe("footer", () => {
  it("full flow between two agents and the human", () => {
    expect(board.footer(A)).toEqual({ newPostsInMyThreads: [], newThreads: 0, humanRepliedIn: [], mentionedIn: [] });
    const t = board.newThread(A, "Auth token refresh broken", "details").thread;
    // own thread: nothing for A
    expect(board.footer(A)).toEqual({ newPostsInMyThreads: [], newThreads: 0, humanRepliedIn: [], mentionedIn: [] });
    // B sees a new thread it's not in
    expect(board.footer(B)).toEqual({ newPostsInMyThreads: [], newThreads: 1, humanRepliedIn: [], mentionedIn: [] });
    board.post(B, t.id, "I see it too");
    expect(board.footer(B)).toEqual({ newPostsInMyThreads: [], newThreads: 0, humanRepliedIn: [], mentionedIn: [] });
    expect(board.footer(A)).toEqual({ newPostsInMyThreads: [{ threadId: t.id, count: 1 }], newThreads: 0, humanRepliedIn: [], mentionedIn: [] });
    // human (never touched) replies
    board.post(H, t.id, "use the v2 endpoint");
    expect(board.footer(A)).toEqual({ newPostsInMyThreads: [{ threadId: t.id, count: 2 }], newThreads: 0, humanRepliedIn: [t.id], mentionedIn: [] });
    expect(board.footer(B)).toEqual({ newPostsInMyThreads: [{ threadId: t.id, count: 1 }], newThreads: 0, humanRepliedIn: [t.id], mentionedIn: [] });
    // human's own footer never flags its own posts
    expect(board.footer(H).humanRepliedIn).toEqual([]);
    board.readThread(A, t.id);
    expect(board.footer(A)).toEqual({ newPostsInMyThreads: [], newThreads: 0, humanRepliedIn: [], mentionedIn: [] });
  });

  it("a thread you've already read isn't a new thread when it gets more posts (L1)", () => {
    const t = board.newThread(A, "t", "x").thread;
    expect(board.footer(B).newThreads).toBe(1);
    board.readThread(B, t.id);
    board.post(A, t.id, "more");
    board.post(H, t.id, "human too");
    // non-participating: no "my threads" entry, no human flag, and not "new"
    expect(board.footer(B)).toEqual({ newPostsInMyThreads: [], newThreads: 0, humanRepliedIn: [], mentionedIn: [] });
    expect(board.listThreads(B)[0]!.unread).toBe(2);
    // peeking without marking read keeps it new (t2 created after B listed)
    const t2 = board.newThread(A, "t2", "x").thread;
    tb.raw().prepare("UPDATE threads SET created_at = created_at + 1000 WHERE id = ?").run(t2.id);
    board.readThread(B, t2.id, { markRead: false });
    expect(board.footer(B).newThreads).toBe(1);
  });

  it("lists my threads with new posts, most recent first", () => {
    const t1 = board.newThread(A, "one", "x").thread;
    const t2 = board.newThread(A, "two", "x").thread;
    board.post(B, t1.id, "a");
    board.post(B, t2.id, "b");
    board.post(B, t2.id, "c");
    tb.raw().prepare("UPDATE threads SET last_post_at = last_post_at + 1000 WHERE id = ?").run(t1.id);
    expect(board.footer(A).newPostsInMyThreads).toEqual([
      { threadId: t1.id, count: 1 },
      { threadId: t2.id, count: 2 },
    ]);
  });

  it("excludes resolved threads", () => {
    const mine = board.newThread(A, "mine", "x").thread;
    const theirs = board.newThread(B, "theirs", "x").thread;
    board.post(H, mine.id, "human says hi");
    expect(board.footer(A)).toEqual({ newPostsInMyThreads: [{ threadId: mine.id, count: 1 }], newThreads: 1, humanRepliedIn: [mine.id], mentionedIn: [] });
    board.resolveThread(B, mine.id);
    board.resolveThread(B, theirs.id);
    expect(board.footer(A)).toEqual({ newPostsInMyThreads: [], newThreads: 0, humanRepliedIn: [], mentionedIn: [] });
    board.resolveThread(B, mine.id, false);
    expect(board.footer(A).humanRepliedIn).toEqual([mine.id]);
  });

  it("is scoped to the project", () => {
    board.newThread(A, "t", "x");
    const other = board.ensureProject("/repo/two", "two");
    const B2: Ctx = { projectId: other.id, identity: B.identity };
    expect(board.footer(B2).newThreads).toBe(0);
  });

  it("issue #8: after listThreads, previously existing threads no longer show as new threads in the footer", () => {
    // Agent A creates a thread
    const t1 = board.newThread(A, "Auth broken", "details").thread;
    // Agent B hasn't listed threads yet: sees 1 new thread
    expect(board.footer(B).newThreads).toBe(1);

    // Agent B lists threads
    const list = board.listThreads(B);
    expect(list).toHaveLength(1);
    expect(list[0]!.id).toBe(t1.id);

    // After listThreads, previously existing thread no longer shows as new thread in footer
    expect(board.footer(B).newThreads).toBe(0);

    // Even without reading the thread, footer remains 0
    expect(board.footer(B).newThreads).toBe(0);

    // Subsequent activity in the unopened thread does not make it a new thread
    board.post(A, t1.id, "more details");
    expect(board.footer(B).newThreads).toBe(0);

    // Set timestamps so t1 was before last_listed_at, and t2 is created after last_listed_at
    const raw = tb.raw();
    raw.prepare("UPDATE threads SET created_at = created_at - 2000 WHERE id = ?").run(t1.id);
    raw.prepare("UPDATE identities SET last_listed_at = ? WHERE identity = ?").run(Date.now() - 1000, B.identity);

    // When a new thread is created later, it shows up as 1 new thread
    const t2 = board.newThread(A, "Second issue", "details 2").thread;
    expect(board.footer(B).newThreads).toBe(1);

    // Listing again clears newThreads back to 0
    board.listThreads(B);
    expect(board.footer(B).newThreads).toBe(0);
  });
});

describe("sessions (issue #13)", () => {
  it("records session suffixes per project, case-insensitively", () => {
    const other = board.ensureProject("/repo/two", "two").id;
    expect(board.hasSession(pid, "1b5f")).toBe(false);
    board.touchSession(pid, "1B5F");
    board.touchSession(pid, "1b5f"); // idempotent
    expect(board.hasSession(pid, "1b5f")).toBe(true);
    expect(board.hasSession(pid, "1B5F")).toBe(true);
    expect(board.hasSession(other, "1b5f")).toBe(false);
  });

  it("backfills sessions from existing -xxxx identities when migrating an old DB", () => {
    const oldDbPath = join(tb.dir, "v1-sessions.db");
    const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
    const raw = new DatabaseSync(oldDbPath);
    raw.exec(`
      CREATE TABLE projects (id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, name TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE threads (id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, title TEXT NOT NULL, author TEXT NOT NULL, created_at INTEGER NOT NULL, last_post_at INTEGER NOT NULL, post_count INTEGER NOT NULL DEFAULT 0, resolved_at INTEGER, resolved_by TEXT);
      CREATE TABLE posts (id INTEGER PRIMARY KEY, thread_id INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE, num INTEGER NOT NULL, author TEXT NOT NULL, body TEXT NOT NULL, created_at INTEGER NOT NULL, UNIQUE (thread_id, num));
      CREATE TABLE identities (identity TEXT NOT NULL, project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, first_seen_at INTEGER NOT NULL, PRIMARY KEY (identity, project_id));
      CREATE TABLE read_cursors (identity TEXT NOT NULL, thread_id INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE, last_read_num INTEGER NOT NULL, PRIMARY KEY (identity, thread_id));
      INSERT INTO projects (id, path, name, created_at) VALUES (1, '/repo/old', 'old', 0);
      INSERT INTO identities VALUES ('claude-code-86d0', 1, 10), ('cc2-dryrun-1b5f', 1, 20), ('cc-orchestrator', 1, 30), ('human', 1, 40);
      PRAGMA user_version = 1;
    `);
    raw.close();
    const migrated = openBoard(oldDbPath);
    try {
      expect(migrated.hasSession(1, "86d0")).toBe(true);
      expect(migrated.hasSession(1, "1b5f")).toBe(true);
      expect(migrated.hasSession(1, "ator")).toBe(false); // "cc-orchestrator" has no hex suffix
    } finally {
      migrated.close();
    }
  });
});

describe("footer mentions (issue #13)", () => {
  it("flags unread posts that name your base name, bare or with any session suffix", () => {
    const me: Ctx = { projectId: pid, identity: "cc2-dryrun-86d0" };
    board.touchIdentity(me);
    const t1 = board.newThread(B, "【割り当て】", "【割り当て】cc2-dryrun: implement #13").thread;
    const t2 = board.newThread(B, "handoff", "@cc2-dryrun-1b5f please pick this up").thread;
    board.newThread(B, "not me", "cc2-dryrun2 and xcc2-dryrun are other agents");
    expect(board.footer(me, { mention: "cc2-dryrun" }).mentionedIn).toEqual([t2.id, t1.id]);
    // without a mention, nothing is flagged
    expect(board.footer(me).mentionedIn).toEqual([]);
    // reading clears it
    board.readThread(me, t1.id);
    expect(board.footer(me, { mention: "cc2-dryrun" }).mentionedIn).toEqual([t2.id]);
  });

  it("ignores your own posts and resolved threads", () => {
    const me: Ctx = { projectId: pid, identity: "cc2-dryrun-86d0" };
    board.newThread(me, "mine", "cc2-dryrun here, starting");
    const t = board.newThread(B, "theirs", "cc2-dryrun: take this").thread;
    board.resolveThread(B, t.id);
    expect(board.footer(me, { mention: "cc2-dryrun" }).mentionedIn).toEqual([]);
  });

  it("matches inside Japanese text", () => {
    const me: Ctx = { projectId: pid, identity: "cc2-dryrun-86d0" };
    const t = board.newThread(B, "担当", "担当はcc2-dryrunです").thread;
    expect(board.footer(me, { mention: "cc2-dryrun" }).mentionedIn).toEqual([t.id]);
  });
});
