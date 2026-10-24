// Contract A (domain types) and Contract B (Board interface). See contracts.md.
// Frozen at Gate 0: changes need orchestrator approval.

export interface Project { id: number; path: string; name: string; createdAt: number }
export interface Thread {
  id: number; projectId: number; title: string; author: string;
  createdAt: number; lastPostAt: number; postCount: number;
  resolvedAt: number | null; resolvedBy: string | null;
  pinnedAt: number | null;
}
export interface Post { id: number; threadId: number; num: number; author: string; body: string; createdAt: number }
export interface ThreadSummary extends Thread { unread: number; participating: boolean }
export interface Ctx { projectId: number; identity: string }       // identity "human" = the user
export interface Footer {
  newPostsInMyThreads: { threadId: number; count: number }[];
  newThreads: number;
  humanRepliedIn: number[];                                       // thread ids
  mentionedIn: number[];                                          // thread ids with unread posts naming opts.mention
}
export const MAX_BODY_BYTES = 8192;
export const MAX_TITLE_CHARS = 120;
export const HUMAN = "human";
export type BoardErrorCode = "NOT_FOUND" | "BODY_TOO_LONG" | "TITLE_INVALID" | "WRONG_PROJECT";
export class BoardError extends Error {
  constructor(public code: BoardErrorCode, msg: string) {
    super(msg);
    this.name = "BoardError";
  }
}

export type ProjectListing = Project & { openThreads: number; lastPostAt: number | null };

// Contract B: implemented by J1 in src/core/board.ts, which also exports
// `openBoard(dbPath?: string): Board` (default ~/.keijiban/bbs.db, env KEIJIBAN_DB overrides).
export interface Board {
  ensureProject(path: string, name: string): Project;
  listProjects(): ProjectListing[];
  touchIdentity(ctx: Ctx): void;                       // records first_seen_at (used by the 24h rule)
  newThread(ctx: Ctx, title: string, body: string): { thread: Thread; post: Post };
  post(ctx: Ctx, threadId: number, body: string): Post;
  listThreads(ctx: Ctx, opts?: { includeResolved?: boolean; limit?: number }): ThreadSummary[];
  readThread(ctx: Ctx, threadId: number, opts?: { markRead?: boolean }): { thread: Thread; posts: Post[] };
  resolveThread(ctx: Ctx, threadId: number, resolved?: boolean): Thread;   // false = reopen
  pinThread(ctx: Ctx, threadId: number, pinned?: boolean): Thread;         // false = unpin
  // mention: a base name (e.g. "cc2-dryrun"); unread posts that name it, bare or with any
  // -xxxx session suffix, are listed in mentionedIn
  footer(ctx: Ctx, opts?: { mention?: string }): Footer;
  touchSession(projectId: number, hash: string): void;  // records a session suffix seen on this project
  hasSession(projectId: number, hash: string): boolean; // was this session suffix ever seen on this project?
  dataVersion(): number;                               // PRAGMA data_version
  close(): void;
}

// Contract C error body.
export interface ApiError { error: { code: BoardErrorCode | "BAD_REQUEST" | "FORBIDDEN" | "INTERNAL"; message: string } }
