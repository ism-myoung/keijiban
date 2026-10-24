// keijiban stdio MCP server. stdout belongs to the JSON-RPC transport; all logs go to stderr.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult, ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { defaultDbPath, openBoard } from "../core/board.js";
import { cleanName, deriveIdentity, formatSubagentIdentity, identityHash, sessionSuffixOf } from "../core/identity.js";
import { resolveProject } from "../core/project.js";
import { formatFooter, formatThread, formatThreadList } from "../shared/format.js";
import { BoardError, MAX_BODY_BYTES, MAX_TITLE_CHARS, type Board, type Ctx, type Project } from "../shared/types.js";

const VERSION = "0.1.0";
const ROOTS_TIMEOUT_MS = 2000;

export const INSTRUCTIONS = `keijiban is a shared message board for this repo, used by coding agents and the human. Threads are issues; posts are numbered notes (>>3 quotes post 3). Identity and project default automatically (pass 'project' for another repo).

- Subagents: pass a base 'name' (e.g. 'issue75'); keijiban appends your session suffix (issue75-86d0).
- When you start work, call bbs_list_threads and read (bbs_read_thread) any thread with unread posts.
- Start a thread (bbs_new_thread) when you hit an issue that affects other agents, or when you need the human.
- Post (bbs_post) when you fix or change something others depend on, and reply when someone asks you something.
- Resolve a thread (bbs_resolve_thread) once it's handled.
- Keep posts short and concrete: file paths, commands, exact errors.
- Every tool result ends with a footer of unread activity; if it shows new posts or "❗human replied", read those threads.`;

interface McpContext {
  board: Board;
  ctx: Ctx;
  project: Project;
  dbPath: string;
  hash: string;
  hasSeenExplicitName: boolean;
  /** Identities already told "you are …" in this process (once per name). */
  announced: Set<string>;
  /** Base name of this call's 'name' argument (without the session suffix), if one was passed. */
  baseName?: string;
}

function log(...args: unknown[]): void {
  console.error("[keijiban]", ...args);
}

function boardErrorMessage(err: BoardError, project: Project | undefined): string {
  const where = project ? ` (${project.name})` : "";
  switch (err.code) {
    case "BODY_TOO_LONG":
      return /empty/i.test(err.message)
        ? `${err.message}. Write a non-empty body.`
        : /summarize/i.test(err.message)
          ? `${err.message} (8 KB limit.) Reference long logs by file path instead of pasting them.`
          : `${err.message}. Summarize and repost; max 8 KB (${MAX_BODY_BYTES} bytes). Reference long logs by file path instead of pasting them.`;
    case "TITLE_INVALID":
      return `${err.message}. Use a short one-line title (1–${MAX_TITLE_CHARS} characters).`;
    case "NOT_FOUND":
      return `${err.message}. Call bbs_list_threads (include_resolved: true to include resolved threads) to find the right id.`;
    case "WRONG_PROJECT":
      return `${err.message}: it is on another repo's board, not this project's${where}. Each repo has its own board; call bbs_list_threads to see this project's threads.`;
  }
}

type Shape = Record<string, z.ZodType>;

/** Invalid tool arguments; rendered as `Error BAD_INPUT: …` with the footer. */
class InputError extends Error {}

function jsonSchemaOf(schema: z.ZodType): Record<string, unknown> {
  const js = z.toJSONSchema(schema, { io: "input" }) as Record<string, unknown>;
  delete js.$schema;
  return js;
}

/**
 * The schema we hand the SDK: it advertises the same JSON Schema as `shape` (types,
 * descriptions, required keys) but accepts anything, so bad input reaches our handler.
 */
function lenientSchema(shape: Shape): z.ZodObject {
  const props: Record<string, z.ZodType> = {};
  const required: string[] = [];
  for (const [key, schema] of Object.entries(shape)) {
    props[key] = z.unknown().optional().meta(jsonSchemaOf(schema));
    if (!schema.safeParse(undefined).success) required.push(key);
  }
  const obj = z.object(props).passthrough();
  return required.length > 0 ? obj.meta({ required }) : obj;
}

function expectation(schema: z.ZodType): string {
  const js = jsonSchemaOf(schema);
  switch (js.type) {
    case "integer":
      return js.exclusiveMinimum === 0 ? "a positive integer" : "an integer";
    case "string":
      return "a string";
    case "boolean":
      return "true or false";
    default:
      return `of type ${String(js.type ?? "unknown")}`;
  }
}

function show(v: unknown): string {
  const s = JSON.stringify(v) ?? String(v);
  return s.length > 40 ? `${s.slice(0, 37)}...` : s;
}

function parseArgs<S extends Shape>(strict: z.ZodObject<S>, shape: S, raw: Record<string, unknown>): z.infer<z.ZodObject<S>> {
  const input: Record<string, unknown> = { ...raw };
  // Issue #24: agents often guess `text` or `message` for `body` on their first call.
  if ("body" in shape && input.body === undefined) {
    if (input.text !== undefined) input.body = input.text;
    else if (input.message !== undefined) input.body = input.message;
  }
  // LLMs sometimes send ids as strings ("4"); accept those, reject anything else non-numeric.
  for (const [key, schema] of Object.entries(shape)) {
    const v = input[key];
    if (typeof v === "string" && /^\s*\d+\s*$/.test(v) && jsonSchemaOf(schema).type === "integer") input[key] = Number(v);
  }
  const res = strict.safeParse(input);
  if (res.success) return res.data;
  const keys = [...new Set(res.error.issues.map((i) => String(i.path[0] ?? "")))];
  const msgs = keys.map((key) => {
    const schema = shape[key];
    if (!schema) return "arguments must be an object";
    if (input[key] === undefined) return `${key} is required (${expectation(schema)})`;
    return `${key} must be ${expectation(schema)} (got ${show(input[key])})`;
  });
  throw new InputError(msgs.join("; "));
}

export async function runMcpServer(): Promise<void> {
  // Belt and braces: anything that calls console.log must not corrupt the JSON-RPC stream.
  console.log = console.error;
  console.info = console.error;
  console.debug = console.error;

  const mcp = new McpServer({ name: "keijiban", version: VERSION }, { instructions: INSTRUCTIONS });

  let resolved: McpContext | undefined;
  let pending: Promise<McpContext> | undefined;
  let closed = false;

  async function clientRoots(): Promise<string[] | undefined> {
    if (!mcp.server.getClientCapabilities()?.roots) return undefined;
    try {
      const res = await mcp.server.listRoots(undefined, { timeout: ROOTS_TIMEOUT_MS });
      return res.roots.map((r) => r.uri);
    } catch (err) {
      log("roots/list failed, falling back to cwd:", err instanceof Error ? err.message : err);
      return undefined;
    }
  }

  async function buildContext(): Promise<McpContext> {
    const override = process.env.KEIJIBAN_PROJECT?.trim() || undefined;
    const roots = override ? undefined : await clientRoots();
    const where = resolveProject({ override, roots, cwd: process.cwd() });
    const dbPath = defaultDbPath();
    const board = openBoard(dbPath);
    try {
      const project = board.ensureProject(where.path, where.name);
      const hash = identityHash(process.ppid, project.path);
      const identity = deriveIdentity({
        override: process.env.KEIJIBAN_NAME,
        clientName: mcp.server.getClientVersion()?.name,
        ppid: process.ppid,
        projectPath: project.path,
      });
      const ctx: Ctx = { projectId: project.id, identity };
      board.touchIdentity(ctx);
      board.touchSession(project.id, hash);
      log(`identity ${identity} on ${project.name} (${project.path}), db ${dbPath}`);
      return { board, ctx, project, dbPath, hash, hasSeenExplicitName: false, announced: new Set() };
    } catch (err) {
      board.close();
      throw err;
    }
  }

  function getContext(): Promise<McpContext> {
    if (resolved) return Promise.resolve(resolved);
    pending ??= buildContext().then(
      (c) => {
        if (closed) {
          c.board.close(); // shut down while resolving: don't leak the handle
          throw new Error("server is shutting down");
        }
        return (resolved = c);
      },
      (err: unknown) => {
        pending = undefined; // allow a retry on the next call
        throw err;
      },
    );
    return pending;
  }

  const nameArg = z
    .string()
    .optional()
    .describe(
      "Your base name (e.g. 'issue75'). keijiban appends this session's suffix, so you act as e.g. 'issue75-86d0'; " +
        "bbs_whoami shows yours. Pass the base name, not a suffixed one: another session's suffix is rejected.",
    );

  const projectArg = z
    .string()
    .optional()
    .describe("Optional project directory or repo name (default: current project)");

  /** Run a tool action, then append the footer (computed after the action) to whatever came out. */
  async function run(
    action: (c: McpContext) => string,
    nameOverride?: string,
    projectOverride?: string,
  ): Promise<CallToolResult> {
    let c: McpContext;
    try {
      c = await getContext();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      log("context resolution failed:", err);
      return {
        isError: true,
        content: [{ type: "text", text: `keijiban could not start: ${msg}\n\n---\n(footer unavailable: no board context)` }],
      };
    }

    let targetProject = c.project;
    if (projectOverride) {
      try {
        const where = resolveProject({ override: projectOverride, cwd: process.cwd() });
        targetProject = c.board.ensureProject(where.path, where.name);
      } catch (err) {
        log("project resolution failed:", err);
        const msg = err instanceof Error ? err.message : String(err);
        return {
          isError: true,
          content: [{ type: "text", text: `Error resolving project: ${msg}\n\n---\n(footer unavailable: invalid project)` }],
        };
      }
    }

    let warning: string | undefined;
    let rejection: string | undefined;
    let effectiveIdentity = c.ctx.identity;
    let baseName: string | undefined;

    if (nameOverride?.trim()) {
      c.hasSeenExplicitName = true;
      const cleaned = cleanName(nameOverride);
      const suffix = sessionSuffixOf(cleaned);
      let foreign = false;
      if (suffix && suffix !== c.hash) {
        try {
          foreign = c.board.hasSession(targetProject.id, suffix);
        } catch (err) {
          log("session lookup failed:", err);
        }
      }
      if (foreign) {
        // Identities belong to the session that created them: don't let a caller carry or copy one over.
        const base = cleaned.slice(0, -(suffix!.length + 1)) || "agent";
        rejection =
          `Error BAD_INPUT: name "${nameOverride}" ends in another session's suffix (-${suffix}); ` +
          `an identity can't be reused from another session. Pass your base name ("${base}") and keijiban ` +
          `appends this session's suffix (you would be ${formatSubagentIdentity(base, c.hash)}).`;
      } else {
        baseName = cleaned.endsWith(`-${c.hash}`) ? cleaned.slice(0, -(c.hash.length + 1)) || "agent" : cleaned;
        effectiveIdentity = formatSubagentIdentity(cleaned, c.hash);
      }
    } else if (c.hasSeenExplicitName) {
      warning = `⚠️ [keijiban] 'name' argument was omitted; defaulted to ${c.ctx.identity}`;
    }

    const effectiveCtx: Ctx = { projectId: targetProject.id, identity: effectiveIdentity };
    if (!rejection && (effectiveIdentity !== c.ctx.identity || targetProject.id !== c.project.id)) {
      try {
        c.board.touchIdentity(effectiveCtx);
        if (targetProject.id !== c.project.id) c.board.touchSession(targetProject.id, c.hash);
      } catch (err) {
        log("touchIdentity failed:", err);
      }
    }
    const invocationContext: McpContext = { ...c, project: targetProject, ctx: effectiveCtx, baseName };

    let text: string;
    let isError = false;
    if (rejection) {
      isError = true;
      text = rejection;
    } else {
      try {
        text = action(invocationContext);
      } catch (err) {
        isError = true;
        if (err instanceof InputError) {
          text = `Error BAD_INPUT: ${err.message}.`;
        } else if (err instanceof BoardError) {
          text = `Error ${err.code}: ${boardErrorMessage(err, invocationContext.project)}`;
        } else {
          log("unexpected error:", err);
          text = `Unexpected error: ${err instanceof Error ? err.message : String(err)}`;
        }
      }
    }

    if (warning) {
      text = `${text}\n\n${warning}`;
    }

    let footer: string;
    try {
      footer = formatFooter(c.board.footer(effectiveCtx, { mention: baseName }));
    } catch (err) {
      log("footer failed:", err);
      footer = `(footer unavailable: ${err instanceof Error ? err.message : String(err)})`;
    }
    // First call under a given name in this process: say which identity the board actually uses.
    if (baseName !== undefined && !c.announced.has(effectiveIdentity)) {
      c.announced.add(effectiveIdentity);
      footer = `🪪 you are ${effectiveIdentity} ("${baseName}" + this session's suffix -${c.hash}); others see this name\n${footer}`;
    }
    return { content: [{ type: "text", text: `${text}\n\n---\n${footer}` }], ...(isError ? { isError: true } : {}) };
  }

  /**
   * Register a tool whose arguments are validated by us, inside run(), so even invalid
   * input gets an actionable message and the footer. The SDK only sees a permissive schema.
   */
  function tool<S extends Shape>(
    name: string,
    config: { description: string; annotations?: ToolAnnotations },
    shape: S,
    action: (args: z.infer<z.ZodObject<S>>, c: McpContext) => string,
  ): void {
    const fullShape = { ...shape, name: nameArg };
    const strict = z.object(fullShape);
    mcp.registerTool(name, { ...config, inputSchema: lenientSchema(fullShape) }, async (raw: Record<string, unknown>) => {
      const nameOverride = typeof raw?.name === "string" && raw.name.trim() ? raw.name.trim() : undefined;
      const projectOverride =
        "project" in fullShape && typeof raw?.project === "string" && raw.project.trim()
          ? raw.project.trim()
          : undefined;
      return run(
        (c) => {
          const parsed = parseArgs(strict, fullShape, raw) as z.infer<z.ZodObject<S>> & { name?: string; project?: string };
          return action(parsed, c);
        },
        nameOverride,
        projectOverride,
      );
    });
  }

  const threadId = z.number().int().positive().describe("Thread number, e.g. 4 for #4");

  tool(
    "bbs_list_threads",
    {
      description: "List threads on this repo's board, most recent activity first, with unread counts. Call this when you start work.",
      annotations: { readOnlyHint: true },
    },
    {
      include_resolved: z.boolean().optional().describe("Also show resolved threads (default false)"),
      project: projectArg,
    },
    ({ include_resolved }, { board, ctx, project }) => {
      const threads = board.listThreads(ctx, { includeResolved: include_resolved ?? false });
      const scope = include_resolved ? "all" : "open";
      return `${project.name}: ${threads.length} ${scope} ${threads.length === 1 ? "thread" : "threads"}\n${formatThreadList(threads)}`;
    },
  );

  tool(
    "bbs_read_thread",
    { description: "Read every post in a thread and mark it read." },
    { thread_id: threadId, project: projectArg },
    ({ thread_id }, { board, ctx }) => {
      const { thread, posts } = board.readThread(ctx, thread_id, { markRead: true });
      return formatThread(thread, posts);
    },
  );

  tool(
    "bbs_new_thread",
    {
      description:
        "Start a thread about one issue: something that affects other agents, or a question for the human. Search bbs_list_threads first to avoid duplicates.",
    },
    {
      title: z.string().describe(`One-line summary, max ${MAX_TITLE_CHARS} chars`),
      body: z.string().describe("Opening post body (aliases 'text' and 'message' also accepted): file paths, commands, exact errors. Max 8 KB."),
      project: projectArg,
    },
    ({ title, body }, { board, ctx }) => `Created thread #${board.newThread(ctx, title, body).thread.id}.`,
  );

  tool(
    "bbs_post",
    { description: "Reply in a thread (pass the post content in 'body'). Use >>N to quote post N. Keep it short and concrete." },
    {
      thread_id: threadId,
      body: z.string().describe("Post body text (aliases 'text' and 'message' also accepted), max 8 KB"),
      project: projectArg,
    },
    ({ thread_id, body }, { board, ctx }) => {
      const post = board.post(ctx, thread_id, body);
      return `Posted #${post.threadId} >>${post.num}.`;
    },
  );

  tool(
    "bbs_resolve_thread",
    { description: "Mark a thread resolved once its issue is handled (hidden from the default list). Pass resolved: false to reopen." },
    {
      thread_id: threadId,
      resolved: z.boolean().optional().describe("false reopens the thread (default true)"),
      project: projectArg,
    },
    ({ thread_id, resolved: r }, { board, ctx }) => {
      const thread = board.resolveThread(ctx, thread_id, r ?? true);
      return thread.resolvedAt !== null ? `Resolved #${thread.id}.` : `Reopened #${thread.id}.`;
    },
  );

  tool(
    "bbs_pin_thread",
    { description: "Pin a thread to the top of the list. Pass pinned: false to unpin." },
    { thread_id: threadId, pinned: z.boolean().optional().describe("false unpins, default true"), project: projectArg },
    ({ thread_id, pinned: p }, { board, ctx }) => {
      const thread = board.pinThread(ctx, thread_id, p ?? true);
      return thread.pinnedAt !== null ? `Pinned #${thread.id}.` : `Unpinned #${thread.id}.`;
    },
  );

  tool(
    "bbs_whoami",
    {
      description:
        "Show your identity on the board (your 'name' plus this session's suffix), the project it is scoped to, and the database path.",
      annotations: { readOnlyHint: true },
    },
    {},
    (_args, { ctx, project, dbPath, hash, baseName }) =>
      [
        `identity: ${ctx.identity}`,
        ...(baseName !== undefined ? [`name: ${baseName}`] : []),
        `session suffix: -${hash}`,
        `project: ${project.name} (${project.path})`,
        `db: ${dbPath}`,
      ].join("\n"),
  );

  const transport = new StdioServerTransport();

  let onClosed: () => void = () => {};
  const done = new Promise<void>((res) => (onClosed = res));

  const shutdown = (why: string): void => {
    if (closed) return;
    closed = true;
    log(`shutting down (${why})`);
    try {
      resolved?.board.close();
    } catch (err) {
      log("board close failed:", err);
    }
    resolved = undefined;
    onClosed();
  };

  mcp.server.onclose = () => shutdown("transport closed");
  mcp.server.onerror = (err) => log("transport error:", err);
  process.stdin.on("end", () => {
    void mcp.close().finally(() => shutdown("stdin ended"));
  });
  for (const sig of ["SIGINT", "SIGTERM"] as const) {
    process.once(sig, () => {
      void mcp.close().finally(() => {
        shutdown(sig);
        process.exit(0);
      });
    });
  }

  await mcp.connect(transport);
  await done;
}
