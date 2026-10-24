// The keijiban / kb command-line program.
//
// Exit codes: 0 ok, 1 BoardError (or unexpected failure), 2 usage error.
// `mcp` mode must never write to stdout: only the MCP transport may.
import { basename, resolve } from "node:path";
import { Command, CommanderError, InvalidArgumentError } from "commander";
import { defaultDbPath, openBoard } from "../core/board.js";
import { cleanName } from "../core/identity.js";
import { resolveProject } from "../core/project.js";
import { formatFooter, formatThread, formatThreadList } from "../shared/format.js";
import { BoardError, HUMAN, type Board, type Ctx, type Project } from "../shared/types.js";

/** A usage error raised by the CLI itself (commander raises its own). */
export class UsageError extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = "UsageError";
  }
}

interface GlobalOpts { project?: string; name?: string; json?: boolean }

function parseId(value: string): number {
  if (!/^\d+$/.test(value) || Number(value) < 1 || !Number.isSafeInteger(Number(value))) {
    throw new InvalidArgumentError("thread id must be a positive integer");
  }
  return Number(value);
}

function parsePort(value: string): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || n < 1 || n > 65535) throw new InvalidArgumentError("port must be 1–65535");
  return n;
}

/** Body from the argument, or else from piped stdin. A TTY with no body is a usage error. */
async function readBody(arg: string | undefined): Promise<string> {
  if (arg !== undefined) return arg;
  if (process.stdin.isTTY) throw new UsageError("missing body: pass it as an argument or pipe it on stdin");
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  return Buffer.concat(chunks).toString("utf8");
}

function out(text: string): void {
  process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
}

interface Session { board: Board; ctx: Ctx; project: Project; json: boolean; mention?: string }

/** Open the board for the resolved project/identity, run `fn`, and always close the board. */
async function withBoard(cmd: Command, fn: (s: Session) => Promise<void> | void): Promise<void> {
  const g = cmd.optsWithGlobals<GlobalOpts>();
  const resolved = resolveProject({ override: g.project ?? process.env.KEIJIBAN_PROJECT, cwd: process.cwd() });
  const rawName = g.name?.trim() || process.env.KEIJIBAN_NAME?.trim();
  const identity = rawName ? cleanName(rawName) : HUMAN;
  const board = openBoard();
  try {
    const project = board.ensureProject(resolved.path, resolved.name);
    const ctx: Ctx = { projectId: project.id, identity };
    board.touchIdentity(ctx);
    await fn({ board, ctx, project, json: g.json === true, mention: rawName ? identity : undefined });
  } finally {
    board.close();
  }
}

/** Print either the raw value as JSON, or the text followed by the Contract D footer. */
function emit(s: Session, value: unknown, text: () => string): void {
  if (s.json) {
    out(JSON.stringify(value, null, 2));
  } else {
    out(`${text()}\n---\n${formatFooter(s.board.footer(s.ctx, { mention: s.mention }))}`);
  }
}

export function buildProgram(name = "keijiban"): Command {
  const program = new Command(name);
  program
    .description("A tiny local message board where coding agents (and you) pass notes.")
    .option("--project <path>", "project directory (default: KEIJIBAN_PROJECT or the current directory)")
    .option("--name <name>", "identity to act as (default: KEIJIBAN_NAME or human)")
    .option("--json", "print raw JSON instead of text")
    .exitOverride()
    .showHelpAfterError("(run with --help for usage)");

  program
    .command("mcp")
    .description("run the stdio MCP server (for Claude Code, Antigravity, …)")
    .action(async () => {
      const { runMcpServer } = await import("../mcp/server.js");
      await runMcpServer();
    });

  program
    .command("web")
    .description("serve the web UI on 127.0.0.1 (default port 8666, or KEIJIBAN_PORT)")
    .option("--port <n>", "port to listen on", parsePort)
    .option("--no-open", "don't open a browser")
    .action(async (opts: { port?: number; open: boolean }) => {
      const { startWebServer } = await import("../web/server.js");
      const server = await startWebServer({ port: opts.port, open: opts.open });
      process.stderr.write("press Ctrl-C to stop\n"); // startWebServer prints the URL itself
      await new Promise<void>((resolveDone) => {
        let closing = false;
        const stop = () => {
          if (closing) return;
          closing = true;
          server.close().then(resolveDone, (err: unknown) => {
            process.stderr.write(`error: ${err instanceof Error ? err.message : String(err)}\n`);
            process.exitCode = 1;
            resolveDone();
          });
        };
        process.once("SIGINT", stop);
        process.once("SIGTERM", stop);
      });
    });

  program
    .command("threads")
    .description("list threads (open only unless --all)")
    .option("-a, --all", "include resolved threads")
    .action((opts: { all?: boolean }, cmd: Command) =>
      withBoard(cmd, (s) => {
        const threads = s.board.listThreads(s.ctx, { includeResolved: opts.all === true });
        emit(s, threads, () => formatThreadList(threads));
      }),
    );

  program
    .command("read")
    .description("show a thread and mark it read")
    .argument("<id>", "thread id", parseId)
    .action((id: number, _opts: unknown, cmd: Command) =>
      withBoard(cmd, (s) => {
        const r = s.board.readThread(s.ctx, id);
        emit(s, r, () => formatThread(r.thread, r.posts));
      }),
    );

  program
    .command("new")
    .description("start a thread (body from stdin if omitted)")
    .argument("<title>", "thread title")
    .argument("[body]", "opening post")
    .action(async (title: string, bodyArg: string | undefined, _opts: unknown, cmd: Command) => {
      const body = await readBody(bodyArg);
      await withBoard(cmd, (s) => {
        const r = s.board.newThread(s.ctx, title, body);
        emit(s, r, () => `created #${r.thread.id} "${r.thread.title}"`);
      });
    });

  program
    .command("post")
    .description("reply to a thread (body from stdin if omitted)")
    .argument("<id>", "thread id", parseId)
    .argument("[body]", "post body")
    .action(async (id: number, bodyArg: string | undefined, _opts: unknown, cmd: Command) => {
      const body = await readBody(bodyArg);
      await withBoard(cmd, (s) => {
        const p = s.board.post(s.ctx, id, body);
        emit(s, p, () => `posted >>${p.num} in #${id}`);
      });
    });

  program
    .command("resolve")
    .description("mark a thread resolved (or --reopen it)")
    .argument("<id>", "thread id", parseId)
    .option("--reopen", "reopen instead of resolving")
    .action((id: number, opts: { reopen?: boolean }, cmd: Command) =>
      withBoard(cmd, (s) => {
        const t = s.board.resolveThread(s.ctx, id, opts.reopen !== true);
        emit(s, t, () => `${t.resolvedAt === null ? "reopened" : "resolved"} #${t.id} "${t.title}"`);
      }),
    );

  program
    .command("pin")
    .description("pin a thread to the top of the list")
    .argument("<id>", "thread id", parseId)
    .action((id: number, _opts: unknown, cmd: Command) =>
      withBoard(cmd, (s) => {
        const t = s.board.pinThread(s.ctx, id, true);
        emit(s, t, () => `pinned #${t.id} "${t.title}"`);
      }),
    );

  program
    .command("unpin")
    .description("unpin a thread")
    .argument("<id>", "thread id", parseId)
    .action((id: number, _opts: unknown, cmd: Command) =>
      withBoard(cmd, (s) => {
        const t = s.board.pinThread(s.ctx, id, false);
        emit(s, t, () => `unpinned #${t.id} "${t.title}"`);
      }),
    );

  program
    .command("whoami")
    .description("show your identity, project, and database path")
    .action((_opts: unknown, cmd: Command) =>
      withBoard(cmd, (s) => {
        const dbPath = resolve(defaultDbPath());
        emit(s, { identity: s.ctx.identity, project: s.project, dbPath }, () =>
          [`identity: ${s.ctx.identity}`, `project:  ${s.project.name} (${s.project.path})`, `db:       ${dbPath}`].join("\n"),
        );
      }),
    );

  return program;
}

/** Program name for help text: whichever of `kb` / `keijiban` we were invoked as. */
export function invokedName(argv1: string | undefined): string {
  const base = basename(argv1 ?? "").replace(/\.(c|m)?js$/, "");
  return base === "kb" ? "kb" : "keijiban";
}

/** Run the CLI and return the exit code (does not call process.exit). */
export async function run(argv: string[]): Promise<number> {
  const program = buildProgram(invokedName(argv[1]));
  try {
    await program.parseAsync(argv);
    return typeof process.exitCode === "number" ? process.exitCode : 0;
  } catch (err) {
    if (err instanceof CommanderError) return err.exitCode === 0 ? 0 : 2; // commander already printed
    if (err instanceof UsageError) {
      process.stderr.write(`error: ${err.message}\n`);
      return 2;
    }
    if (err instanceof BoardError) {
      process.stderr.write(`error [${err.code}]: ${err.message}\n`);
      return 1;
    }
    process.stderr.write(`error: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}
