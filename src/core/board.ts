// Board repository (Contract B) on top of node:sqlite.
//
// Unread model
// ------------
// A post is unread for identity I when ALL of:
//   - post.num > I's read cursor for that thread (0 if no cursor row),
//   - post.author !== I,
//   - post.created_at >= cutoff, where cutoff = identities.first_seen_at - 24h
//     (so a brand-new identity starts with everything older than 24h marked read).
//
// Missing identities row: every method that takes a Ctx lazily records the identity
// (INSERT OR IGNORE, first_seen_at = now) before doing anything else. So callers that
// never call touchIdentity (e.g. the web UI's `human`) behave exactly as if they had
// touched it on their first call, and their 24h window stays anchored to that moment.
import { homedir } from "node:os";
import { join } from "node:path";
import type { StatementSync } from "node:sqlite";
import { openDatabase, type Db } from "../db/schema.js";
import { mentionsName } from "./identity.js";
import {
  BoardError,
  MAX_BODY_BYTES,
  MAX_TITLE_CHARS,
  type Board,
  type Ctx,
  type Footer,
  type Post,
  type Project,
  type ProjectListing,
  type Thread,
  type ThreadSummary,
} from "../shared/types.js";

const DAY_MS = 24 * 60 * 60 * 1000;

export function defaultDbPath(): string {
  return process.env.KEIJIBAN_DB || join(homedir(), ".keijiban", "bbs.db");
}

type Row = Record<string, unknown>;

function toProject(r: Row): Project {
  return { id: Number(r.id), path: String(r.path), name: String(r.name), createdAt: Number(r.created_at) };
}

function toThread(r: Row): Thread {
  return {
    id: Number(r.id),
    projectId: Number(r.project_id),
    title: String(r.title),
    author: String(r.author),
    createdAt: Number(r.created_at),
    lastPostAt: Number(r.last_post_at),
    postCount: Number(r.post_count),
    resolvedAt: r.resolved_at == null ? null : Number(r.resolved_at),
    resolvedBy: r.resolved_by == null ? null : String(r.resolved_by),
    pinnedAt: r.pinned_at == null ? null : Number(r.pinned_at),
  };
}

function toPost(r: Row): Post {
  return {
    id: Number(r.id),
    threadId: Number(r.thread_id),
    num: Number(r.num),
    author: String(r.author),
    body: String(r.body),
    createdAt: Number(r.created_at),
  };
}

function validateTitle(title: string): string {
  // Collapse whitespace/control-char runs (incl. \n, \r, \t) so titles stay one line.
  const t = String(title ?? "").replace(/[\s\p{Cc}]+/gu, " ").trim();
  const len = [...t].length;
  if (len === 0 || len > MAX_TITLE_CHARS) {
    throw new BoardError("TITLE_INVALID", `title must be 1–${MAX_TITLE_CHARS} characters (got ${len})`);
  }
  return t;
}

function validateBody(body: string): string {
  const b = String(body ?? "").trimEnd();
  if (b.trim().length === 0) throw new BoardError("BODY_TOO_LONG", "body is empty");
  const bytes = Buffer.byteLength(b, "utf8");
  if (bytes > MAX_BODY_BYTES) {
    throw new BoardError("BODY_TOO_LONG", `body is ${bytes} bytes; max ${MAX_BODY_BYTES}. Summarize and repost.`);
  }
  return b;
}

// Shared SQL fragments. Params: :identity, :cutoff.
const UNREAD_EXPR = `(
  SELECT count(*) FROM posts p
  WHERE p.thread_id = t.id
    AND p.num > coalesce(rc.last_read_num, 0)
    AND p.author <> :identity
    AND p.created_at >= :cutoff
)`;
const HUMAN_UNREAD_EXPR = `EXISTS (
  SELECT 1 FROM posts p
  WHERE p.thread_id = t.id
    AND p.num > coalesce(rc.last_read_num, 0)
    AND p.author = 'human' AND p.author <> :identity
    AND p.created_at >= :cutoff
)`;
const PARTICIPATING_EXPR = `(t.author = :identity OR EXISTS (
  SELECT 1 FROM posts p WHERE p.thread_id = t.id AND p.author = :identity
))`;
const CURSOR_JOIN = `LEFT JOIN read_cursors rc ON rc.thread_id = t.id AND rc.identity = :identity`;

class SqliteBoard implements Board {
  private readonly stmts = new Map<string, StatementSync>();
  private closed = false; // tracked ourselves: `db.isOpen` is Node >= 22.15 only

  constructor(private readonly db: Db) {}

  private q(sql: string): StatementSync {
    let s = this.stmts.get(sql);
    if (!s) {
      s = this.db.prepare(sql);
      this.stmts.set(sql, s);
    }
    return s;
  }

  /**
   * Roll back after an error. Unconditional and error-tolerant on purpose: don't use
   * `db.isTransaction` (Node >= 22.16 only); on 22.13 it's undefined, which would leave the
   * transaction open and the write lock held. ROLLBACK with no open txn just throws, which we ignore.
   */
  private rollback(): void {
    try {
      this.db.exec("ROLLBACK");
    } catch {
      // no transaction open (e.g. SQLite already rolled back) — nothing to do
    }
  }

  /** Run fn inside BEGIN IMMEDIATE (takes the write lock up front; busy_timeout handles waits). */
  private write<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (err) {
      this.rollback();
      throw err;
    }
  }

  /** Read inside a deferred transaction so multi-statement reads see one snapshot. */
  private read<T>(fn: () => T): T {
    this.db.exec("BEGIN");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (err) {
      this.rollback();
      throw err;
    }
  }

  /**
   * Lazily records the identity (see header comment) and returns its 24h cutoff
   * along with last_listed_at (if previously listed).
   * Runs in autocommit mode (or inside the caller's write txn) and only writes when
   * the row is missing, so read paths don't take the write lock in the common case.
   */
  private identityRecord(ctx: Ctx): { cutoff: number; lastListedAt: number | null } {
    const sel = this.q("SELECT first_seen_at, last_listed_at FROM identities WHERE identity = ? AND project_id = ?");
    let r = sel.get(ctx.identity, ctx.projectId) as Row | undefined;
    if (!r) {
      this.touchIdentity(ctx);
      r = sel.get(ctx.identity, ctx.projectId) as Row | undefined;
    }
    const cutoff = (r ? Number(r.first_seen_at) : Date.now()) - DAY_MS;
    const lastListedAt = r?.last_listed_at != null ? Number(r.last_listed_at) : null;
    return { cutoff, lastListedAt };
  }

  private identityCutoff(ctx: Ctx): number {
    return this.identityRecord(ctx).cutoff;
  }

  private getThreadRow(ctx: Ctx, threadId: number): Thread {
    const r = this.q("SELECT * FROM threads WHERE id = ?").get(threadId) as Row | undefined;
    if (!r) throw new BoardError("NOT_FOUND", `thread #${threadId} not found`);
    const t = toThread(r);
    if (t.projectId !== ctx.projectId) {
      throw new BoardError("WRONG_PROJECT", `thread #${threadId} belongs to another project`);
    }
    return t;
  }

  private advanceCursor(identity: string, threadId: number, num: number): void {
    this.q(
      `INSERT INTO read_cursors (identity, thread_id, last_read_num) VALUES (?, ?, ?)
       ON CONFLICT (identity, thread_id) DO UPDATE SET last_read_num = max(last_read_num, excluded.last_read_num)`,
    ).run(identity, threadId, num);
  }

  /** Appends a post; caller must hold the write lock. */
  private appendPost(identity: string, threadId: number, body: string, now: number): Post {
    const row = this.q(
      "UPDATE threads SET post_count = post_count + 1, last_post_at = ? WHERE id = ? RETURNING post_count",
    ).get(now, threadId) as Row | undefined;
    if (!row) throw new BoardError("NOT_FOUND", `thread #${threadId} not found`);
    const num = Number(row.post_count);
    const p = this.q(
      "INSERT INTO posts (thread_id, num, author, body, created_at) VALUES (?, ?, ?, ?, ?) RETURNING *",
    ).get(threadId, num, identity, body, now) as Row;
    this.advanceCursor(identity, threadId, num);
    return toPost(p);
  }

  ensureProject(path: string, name: string): Project {
    return this.write(() => {
      this.q("INSERT INTO projects (path, name, created_at) VALUES (?, ?, ?) ON CONFLICT (path) DO NOTHING").run(
        path,
        name,
        Date.now(),
      );
      const r = this.q("SELECT * FROM projects WHERE path = ?").get(path) as Row;
      if (String(r.name) !== name) {
        this.q("UPDATE projects SET name = ? WHERE id = ?").run(name, Number(r.id));
        r.name = name;
      }
      return toProject(r);
    });
  }

  listProjects(): ProjectListing[] {
    const rows = this.q(
      `SELECT pr.*,
              (SELECT count(*) FROM threads t WHERE t.project_id = pr.id AND t.resolved_at IS NULL) AS open_threads,
              (SELECT max(t.last_post_at) FROM threads t WHERE t.project_id = pr.id) AS last_post
       FROM projects pr
       ORDER BY coalesce(last_post, pr.created_at) DESC, pr.id DESC`,
    ).all() as Row[];
    return rows.map((r) => ({
      ...toProject(r),
      openThreads: Number(r.open_threads),
      lastPostAt: r.last_post == null ? null : Number(r.last_post),
    }));
  }

  touchIdentity(ctx: Ctx): void {
    this.q("INSERT OR IGNORE INTO identities (identity, project_id, first_seen_at) VALUES (?, ?, ?)").run(
      ctx.identity,
      ctx.projectId,
      Date.now(),
    );
  }

  newThread(ctx: Ctx, title: string, body: string): { thread: Thread; post: Post } {
    const t = validateTitle(title);
    const b = validateBody(body);
    return this.write(() => {
      this.identityCutoff(ctx);
      const now = Date.now();
      const tr = this.q(
        `INSERT INTO threads (project_id, title, author, created_at, last_post_at, post_count)
         VALUES (?, ?, ?, ?, ?, 0) RETURNING id`,
      ).get(ctx.projectId, t, ctx.identity, now, now) as Row;
      const threadId = Number(tr.id);
      const post = this.appendPost(ctx.identity, threadId, b, now);
      const thread = toThread(this.q("SELECT * FROM threads WHERE id = ?").get(threadId) as Row);
      return { thread, post };
    });
  }

  post(ctx: Ctx, threadId: number, body: string): Post {
    const b = validateBody(body);
    return this.write(() => {
      this.getThreadRow(ctx, threadId);
      this.identityCutoff(ctx);
      return this.appendPost(ctx.identity, threadId, b, Date.now());
    });
  }

  listThreads(ctx: Ctx, opts: { includeResolved?: boolean; limit?: number } = {}): ThreadSummary[] {
    const limit = opts.limit != null && opts.limit > 0 ? Math.floor(opts.limit) : -1;
    return this.write(() => {
      const cutoff = this.identityCutoff(ctx);
      this.q("UPDATE identities SET last_listed_at = ? WHERE identity = ? AND project_id = ?").run(
        Date.now(),
        ctx.identity,
        ctx.projectId,
      );
      const rows = this.q(
        `SELECT t.*, ${UNREAD_EXPR} AS unread, ${PARTICIPATING_EXPR} AS participating
         FROM threads t ${CURSOR_JOIN}
         WHERE t.project_id = :projectId AND (:includeResolved OR t.resolved_at IS NULL)
         ORDER BY (t.pinned_at IS NOT NULL) DESC, t.pinned_at DESC, t.last_post_at DESC, t.id DESC
         LIMIT :limit`,
      ).all({
        identity: ctx.identity,
        cutoff,
        projectId: ctx.projectId,
        includeResolved: opts.includeResolved ? 1 : 0,
        limit,
      }) as Row[];
      return rows.map((r) => ({ ...toThread(r), unread: Number(r.unread), participating: Number(r.participating) === 1 }));
    });
  }

  readThread(ctx: Ctx, threadId: number, opts: { markRead?: boolean } = {}): { thread: Thread; posts: Post[] } {
    const markRead = opts.markRead ?? true;
    this.identityCutoff(ctx);
    const run = () => {
      const thread = this.getThreadRow(ctx, threadId);
      const posts = (this.q("SELECT * FROM posts WHERE thread_id = ? ORDER BY num").all(threadId) as Row[]).map(toPost);
      const last = posts[posts.length - 1];
      if (markRead && last) this.advanceCursor(ctx.identity, threadId, last.num);
      return { thread, posts };
    };
    return markRead ? this.write(run) : this.read(run);
  }

  resolveThread(ctx: Ctx, threadId: number, resolved = true): Thread {
    return this.write(() => {
      const t = this.getThreadRow(ctx, threadId);
      this.identityCutoff(ctx);
      if (resolved && t.resolvedAt == null) {
        this.q("UPDATE threads SET resolved_at = ?, resolved_by = ? WHERE id = ?").run(Date.now(), ctx.identity, threadId);
      } else if (!resolved && t.resolvedAt != null) {
        this.q("UPDATE threads SET resolved_at = NULL, resolved_by = NULL WHERE id = ?").run(threadId);
      }
      return toThread(this.q("SELECT * FROM threads WHERE id = ?").get(threadId) as Row);
    });
  }

  pinThread(ctx: Ctx, threadId: number, pinned = true): Thread {
    return this.write(() => {
      const t = this.getThreadRow(ctx, threadId);
      this.identityCutoff(ctx);
      if (pinned && t.pinnedAt == null) {
        this.q("UPDATE threads SET pinned_at = ? WHERE id = ?").run(Date.now(), threadId);
      } else if (!pinned && t.pinnedAt != null) {
        this.q("UPDATE threads SET pinned_at = NULL WHERE id = ?").run(threadId);
      }
      return toThread(this.q("SELECT * FROM threads WHERE id = ?").get(threadId) as Row);
    });
  }

  footer(ctx: Ctx, opts: { mention?: string } = {}): Footer {
    const mention = opts.mention?.trim();
    return this.read(() => {
      const { cutoff, lastListedAt } = this.identityRecord(ctx);
      const rows = this.q(
        `SELECT * FROM (
           SELECT t.id, t.created_at, t.last_post_at, coalesce(rc.last_read_num, 0) AS cursor,
                  ${UNREAD_EXPR} AS unread,
                  ${PARTICIPATING_EXPR} AS participating,
                  ${HUMAN_UNREAD_EXPR} AS human_unread
           FROM threads t ${CURSOR_JOIN}
           WHERE t.project_id = :projectId AND t.resolved_at IS NULL
         ) WHERE unread > 0
         ORDER BY last_post_at DESC, id DESC`,
      ).all({ identity: ctx.identity, cutoff, projectId: ctx.projectId }) as Row[];
      const footer: Footer = { newPostsInMyThreads: [], newThreads: 0, humanRepliedIn: [], mentionedIn: [] };
      for (const r of rows) {
        const id = Number(r.id);
        if (Number(r.participating) === 1) {
          footer.newPostsInMyThreads.push({ threadId: id, count: Number(r.unread) });
          if (Number(r.human_unread) === 1) footer.humanRepliedIn.push(id);
        } else if (
          Number(r.cursor) === 0 &&
          (lastListedAt != null ? Number(r.created_at) > lastListedAt : Number(r.created_at) >= cutoff)
        ) {
          // "new thread" = never opened; later activity in a thread you've read isn't a new thread
          footer.newThreads++;
        }
      }
      if (mention) {
        // Same unread rules as UNREAD_EXPR; instr() narrows candidates, mentionsName() checks boundaries.
        const posts = this.q(
          `SELECT p.thread_id, p.body FROM posts p
           JOIN threads t ON t.id = p.thread_id ${CURSOR_JOIN}
           WHERE t.project_id = :projectId AND t.resolved_at IS NULL
             AND p.num > coalesce(rc.last_read_num, 0)
             AND p.author <> :identity
             AND p.created_at >= :cutoff
             AND instr(lower(p.body), lower(:mention)) > 0
           ORDER BY t.last_post_at DESC, t.id DESC, p.num`,
        ).all({ identity: ctx.identity, cutoff, projectId: ctx.projectId, mention }) as Row[];
        for (const p of posts) {
          const id = Number(p.thread_id);
          if (!footer.mentionedIn.includes(id) && mentionsName(String(p.body), mention)) footer.mentionedIn.push(id);
        }
      }
      return footer;
    });
  }

  touchSession(projectId: number, hash: string): void {
    this.q("INSERT OR IGNORE INTO sessions (project_id, hash, first_seen_at) VALUES (?, ?, ?)").run(
      projectId,
      hash.toLowerCase(),
      Date.now(),
    );
  }

  hasSession(projectId: number, hash: string): boolean {
    return this.q("SELECT 1 FROM sessions WHERE project_id = ? AND hash = ?").get(projectId, hash.toLowerCase()) !== undefined;
  }

  dataVersion(): number {
    return Number((this.q("PRAGMA data_version").get() as Row).data_version);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.stmts.clear();
    this.db.close();
  }
}

/** Open a Board. Path precedence: explicit arg > env KEIJIBAN_DB > ~/.keijiban/bbs.db. */
export function openBoard(dbPath?: string): Board {
  return new SqliteBoard(openDatabase(dbPath || defaultDbPath()));
}
