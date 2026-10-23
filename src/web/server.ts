// HTTP server behind the keijiban web UI (Contract C): Hono on 127.0.0.1, REST + SSE + static UI.
//
// Change detection
// ----------------
// `PRAGMA data_version` only moves when *another* connection commits. So the shared poller
// (board.dataVersion() every 500 ms) sees writes by MCP processes and the CLI, and the
// server's own POST handlers call `hub.notify()` directly. GET /api/threads/:id marks the
// thread read for `human` (a write on the server's own connection) and deliberately does
// NOT notify; otherwise every refetch would trigger another `changed` event in a loop.
//
// Dev with vite: the vite proxy must rewrite Host (changeOrigin: true) and Origin
// (headers: { origin: "http://127.0.0.1:8666" }), or the Host/Origin guard returns 403.
import { spawn } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import type { Server } from "node:http";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createAdaptorServer } from "@hono/node-server";
import { Hono, type Context } from "hono";
import { streamSSE, type SSEStreamingApi } from "hono/streaming";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import { defaultDbPath, openBoard } from "../core/board.js";
import { openDatabase, type Db } from "../db/schema.js";
import { BoardError, HUMAN, type ApiError, type Board, type Ctx } from "../shared/types.js";

export const DEFAULT_PORT = 8666;
const POLL_MS = 500;
const HEARTBEAT_MS = 15_000;

type ErrorCode = ApiError["error"]["code"];

class HttpError extends Error {
  constructor(
    public status: ContentfulStatusCode,
    public code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

function errorBody(code: ErrorCode, message: string): { error: { code: ErrorCode; message: string } } {
  return { error: { code, message } };
}

// ---------------------------------------------------------------------------------------
// SSE hub: one poller + one heartbeat timer per server, running only while clients exist.

export interface ChangeHub {
  /** Broadcast `changed` now (used after the server's own writes). */
  notify(): void;
  /** Number of connected SSE clients. */
  readonly clientCount: number;
  /** Disconnect every client and stop all timers. */
  close(): void;
}

interface Client {
  stream: SSEStreamingApi;
  done: () => void;
}

class SseHub implements ChangeHub {
  private readonly clients = new Set<Client>();
  private poller: NodeJS.Timeout | undefined;
  private heartbeat: NodeJS.Timeout | undefined;
  private lastVersion = 0;
  private closed = false;

  constructor(
    private readonly board: Board,
    private readonly pollMs: number,
    private readonly heartbeatMs: number,
  ) {}

  get clientCount(): number {
    return this.clients.size;
  }

  /** Registers a client; resolves when it disconnects or the hub closes. */
  attach(stream: SSEStreamingApi, signal: AbortSignal): Promise<void> {
    if (this.closed) return Promise.resolve();
    return new Promise<void>((done) => {
      const client: Client = { stream, done };
      const drop = () => this.detach(client);
      stream.onAbort(drop);
      signal.addEventListener("abort", drop, { once: true });
      this.clients.add(client);
      if (this.clients.size === 1) this.start();
      void stream.write(": connected\n\n");
    });
  }

  private detach(client: Client): void {
    if (!this.clients.delete(client)) return;
    client.done();
    if (this.clients.size === 0) this.stop();
  }

  private start(): void {
    this.lastVersion = this.safeVersion() ?? this.lastVersion;
    this.poller = setInterval(() => this.poll(), this.pollMs);
    this.heartbeat = setInterval(() => this.send(": heartbeat\n\n"), this.heartbeatMs);
    this.poller.unref();
    this.heartbeat.unref();
  }

  private stop(): void {
    clearInterval(this.poller);
    clearInterval(this.heartbeat);
    this.poller = this.heartbeat = undefined;
  }

  private safeVersion(): number | undefined {
    try {
      return this.board.dataVersion();
    } catch {
      return undefined; // e.g. board closed during shutdown, or a transient SQLITE_BUSY
    }
  }

  private poll(): void {
    const v = this.safeVersion();
    if (v === undefined || v === this.lastVersion) return;
    this.lastVersion = v;
    this.broadcast(v);
  }

  notify(): void {
    if (this.clients.size === 0) return;
    const v = this.safeVersion() ?? this.lastVersion;
    this.lastVersion = v;
    this.broadcast(v);
  }

  private broadcast(dataVersion: number): void {
    this.send(`event: changed\ndata: ${JSON.stringify({ dataVersion })}\n\n`);
  }

  private send(chunk: string): void {
    for (const c of this.clients) {
      if (c.stream.aborted || c.stream.closed) this.detach(c);
      else void c.stream.write(chunk);
    }
  }

  close(): void {
    this.closed = true;
    for (const c of [...this.clients]) this.detach(c);
    this.stop();
  }
}

// ---------------------------------------------------------------------------------------
// Static UI

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

const BUILD_HINT =
  "keijiban: the web UI hasn't been built (dist/web is missing).\n" +
  "Run `npm run build` in the keijiban repo, then reload this page.\n";

async function isFile(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
}

async function serveStatic(c: Context, root: string): Promise<Response> {
  let rel: string;
  try {
    rel = decodeURIComponent(new URL(c.req.url).pathname);
  } catch {
    rel = "/";
  }
  const candidate = resolve(root, "." + rel);
  const inside = candidate === root || candidate.startsWith(root.endsWith(sep) ? root : root + sep);
  const file = inside && !rel.includes("\0") && (await isFile(candidate)) ? candidate : resolve(root, "index.html");
  if (!(await isFile(file))) {
    return c.text(BUILD_HINT, 404);
  }
  const body = await readFile(file);
  const type = MIME[extname(file).toLowerCase()] ?? "application/octet-stream";
  const isIndex = file === resolve(root, "index.html");
  c.header("Content-Type", type);
  c.header("Cache-Control", isIndex ? "no-cache" : "public, max-age=3600");
  c.header("X-Content-Type-Options", "nosniff");
  if (c.req.method === "HEAD") return c.body(null, 200);
  return c.body(body, 200);
}

// ---------------------------------------------------------------------------------------
// App

export interface CreateAppOptions {
  /** The port the server is (or will be) listening on; drives the Host/Origin allowlist. */
  port: number;
  /** DB file the board uses; a separate read-only-in-practice connection looks up thread projects. Default: defaultDbPath(). */
  dbPath?: string;
  /** Directory with the built UI. Default: `new URL("./web/", import.meta.url)` (dist/web next to dist/cli.js). */
  webRoot?: string | URL;
  /** Override timers (tests). */
  pollMs?: number;
  heartbeatMs?: number;
}

export interface KeijibanApp {
  app: Hono;
  hub: ChangeHub;
  /** Disconnects SSE clients, stops timers, closes the lookup connection. Does not close the board. */
  close(): void;
}

const NewThreadBody = z.object({ title: z.string(), body: z.string() });
const PostBody = z.object({ body: z.string() });
const ResolveBody = z.object({ resolved: z.boolean() });

export function createApp(board: Board, opts: CreateAppOptions): KeijibanApp {
  const { port } = opts;
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const allowedOrigins = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);
  const webRootOpt = opts.webRoot ?? new URL("./web/", import.meta.url);
  const webRoot = resolve(typeof webRootOpt === "string" ? webRootOpt : fileURLToPath(webRootOpt));
  const hub = new SseHub(board, opts.pollMs ?? POLL_MS, opts.heartbeatMs ?? HEARTBEAT_MS);

  // Thread → project lookup on a separate connection (Board has no such method).
  // Open/closed state is tracked here: DatabaseSync.isOpen / isTransaction need Node >= 22.15/22.16.
  let lookupDb: Db | null = null;
  let appClosed = false;
  const threadProjectId = (threadId: number): number | undefined => {
    if (appClosed) throw new Error("keijiban web: server is shutting down");
    lookupDb ??= openDatabase(opts.dbPath ?? defaultDbPath());
    const row = lookupDb.prepare("SELECT project_id FROM threads WHERE id = ?").get(threadId) as
      | { project_id: number | bigint }
      | undefined;
    return row ? Number(row.project_id) : undefined;
  };

  const parseId = (raw: string | undefined, what: string): number => {
    const n = raw !== undefined && /^\d{1,15}$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isSafeInteger(n) || n <= 0) throw new HttpError(400, "BAD_REQUEST", `${what} id must be a positive integer`);
    return n;
  };
  const projectCtx = (raw: string | undefined): Ctx => {
    const pid = parseId(raw, "project");
    if (!board.listProjects().some((p) => p.id === pid)) {
      throw new HttpError(404, "NOT_FOUND", `project #${pid} not found`);
    }
    return { projectId: pid, identity: HUMAN };
  };
  const threadCtx = (raw: string | undefined): { ctx: Ctx; threadId: number } => {
    const threadId = parseId(raw, "thread");
    const projectId = threadProjectId(threadId);
    if (projectId === undefined) throw new HttpError(404, "NOT_FOUND", `thread #${threadId} not found`);
    return { ctx: { projectId, identity: HUMAN }, threadId };
  };
  const jsonBody = async <T>(c: Context, schema: z.ZodType<T>): Promise<T> => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw new HttpError(400, "BAD_REQUEST", "request body must be valid JSON");
    }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const where = issue && issue.path.length ? issue.path.join(".") + ": " : "";
      throw new HttpError(400, "BAD_REQUEST", `invalid request body: ${where}${issue?.message ?? "bad shape"}`);
    }
    return parsed.data;
  };

  const app = new Hono();

  // Host / Origin guard (DNS rebinding + CSRF).
  app.use("*", async (c, next) => {
    const host = c.req.header("host")?.toLowerCase();
    if (!host || !allowedHosts.has(host)) {
      return c.json(errorBody("FORBIDDEN", `forbidden Host header: ${host ?? "(missing)"}`), 403);
    }
    const method = c.req.method;
    if (method !== "GET" && method !== "HEAD") {
      const origin = c.req.header("origin")?.toLowerCase();
      if (!origin || !allowedOrigins.has(origin)) {
        return c.json(errorBody("FORBIDDEN", `forbidden Origin: ${origin ?? "(missing)"}`), 403);
      }
    }
    await next();
  });

  app.get("/api/projects", (c) => c.json(board.listProjects()));

  app.get("/api/projects/:pid/threads", (c) => {
    const ctx = projectCtx(c.req.param("pid"));
    const resolved = c.req.query("resolved");
    const includeResolved = resolved === "1" || resolved === "true";
    return c.json(board.listThreads(ctx, { includeResolved }));
  });

  app.post("/api/projects/:pid/threads", async (c) => {
    const ctx = projectCtx(c.req.param("pid"));
    const { title, body } = await jsonBody(c, NewThreadBody);
    const out = board.newThread(ctx, title, body);
    hub.notify();
    return c.json(out);
  });

  app.get("/api/threads/:id", (c) => {
    const { ctx, threadId } = threadCtx(c.req.param("id"));
    return c.json(board.readThread(ctx, threadId, { markRead: true }));
  });

  app.post("/api/threads/:id/posts", async (c) => {
    const { ctx, threadId } = threadCtx(c.req.param("id"));
    const { body } = await jsonBody(c, PostBody);
    const post = board.post(ctx, threadId, body);
    hub.notify();
    return c.json(post);
  });

  app.post("/api/threads/:id/resolve", async (c) => {
    const { ctx, threadId } = threadCtx(c.req.param("id"));
    const { resolved } = await jsonBody(c, ResolveBody);
    const thread = board.resolveThread(ctx, threadId, resolved);
    hub.notify();
    return c.json(thread);
  });

  app.get("/api/events", (c) =>
    streamSSE(c, async (stream) => {
      await hub.attach(stream, c.req.raw.signal);
    }),
  );

  app.all("/api/*", (c) => c.json(errorBody("NOT_FOUND", `no such API route: ${c.req.method} ${c.req.path}`), 404));
  app.on(["GET", "HEAD"], "*", (c) => serveStatic(c, webRoot));
  app.all("*", (c) => c.text("not found\n", 404));

  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json(errorBody(err.code, err.message), err.status);
    if (err instanceof BoardError) {
      const status = err.code === "NOT_FOUND" ? 404 : 400;
      return c.json(errorBody(err.code, err.message), status);
    }
    console.error("keijiban web: internal error:", err);
    return c.json(errorBody("INTERNAL", err instanceof Error ? err.message : String(err)), 500);
  });

  return {
    app,
    hub,
    close() {
      if (appClosed) return;
      appClosed = true;
      hub.close();
      const db = lookupDb;
      lookupDb = null;
      if (db) {
        try {
          db.close();
        } catch {
          // already closed; nothing to do
        }
      }
    },
  };
}

// ---------------------------------------------------------------------------------------
// Entry point (Contract: `keijiban web`)

export interface StartWebServerOptions {
  port?: number;
  open?: boolean;
  /** Test/advanced overrides. */
  dbPath?: string;
  webRoot?: string | URL;
  pollMs?: number;
  /** Suppress the startup line. */
  quiet?: boolean;
}

function resolvePort(explicit: number | undefined): number {
  if (explicit !== undefined) return explicit;
  const env = process.env.KEIJIBAN_PORT;
  if (env === undefined || env === "") return DEFAULT_PORT;
  const n = Number(env);
  if (!Number.isInteger(n) || n < 0 || n > 65535) throw new Error(`KEIJIBAN_PORT must be a port number (got "${env}")`);
  return n;
}

export function openBrowser(url: string): void {
  const [cmd, args] =
    process.platform === "darwin" ? ["open", [url]]
    : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]]
    : ["xdg-open", [url]];
  try {
    const child = spawn(cmd, args, { detached: true, stdio: "ignore" });
    child.on("error", () => {});
    child.unref();
  } catch {
    // ignore: the URL is printed anyway
  }
}

/**
 * Start `keijiban web`. Binds 127.0.0.1 on opts.port → KEIJIBAN_PORT → 8666 (0 = any free port).
 * Rejects with a clear message if the port is in use.
 */
export async function startWebServer(
  opts: StartWebServerOptions = {},
): Promise<{ url: string; close: () => Promise<void> }> {
  const requestedPort = resolvePort(opts.port);
  const dbPath = opts.dbPath ?? defaultDbPath();
  const board = openBoard(dbPath);

  // The app is built after listen() so the Host/Origin allowlist knows the real port (port 0).
  let kapp: KeijibanApp | undefined;
  const server = createAdaptorServer({
    fetch: (req, env) => (kapp ? kapp.app.fetch(req, env) : new Response("starting", { status: 503 })),
    hostname: "127.0.0.1",
  }) as Server;

  let port: number;
  try {
    port = await new Promise<number>((resolveListen, rejectListen) => {
      const onError = (err: NodeJS.ErrnoException) => {
        if (err.code === "EADDRINUSE") {
          rejectListen(
            new Error(`port ${requestedPort} is in use; is keijiban web already running? set KEIJIBAN_PORT`),
          );
        } else rejectListen(err);
      };
      server.once("error", onError);
      server.listen(requestedPort, "127.0.0.1", () => {
        server.off("error", onError);
        const addr = server.address();
        resolveListen(typeof addr === "object" && addr ? addr.port : requestedPort);
      });
    });
  } catch (err) {
    board.close();
    throw err;
  }

  kapp = createApp(board, { port, dbPath, webRoot: opts.webRoot, pollMs: opts.pollMs });
  const url = `http://127.0.0.1:${port}`;
  if (!opts.quiet) console.log(`keijiban web → ${url}`);
  if (opts.open) openBrowser(url);

  let closing: Promise<void> | undefined;
  const close = () =>
    (closing ??= new Promise<void>((done) => {
      kapp?.close();
      server.close(() => {
        board.close();
        done();
      });
      server.closeAllConnections();
    }));

  return { url, close };
}
