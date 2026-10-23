// Project resolution: override → first file:// MCP root → cwd, normalized to the
// git common dir so every worktree of a repo shares one board.
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";

function realpathOr(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

/** Repo root shared by all worktrees, or null if `dir` isn't inside a git work tree / repo. */
function gitCommonRoot(dir: string): string | null {
  let out: string;
  try {
    out = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
      cwd: dir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5000,
    }).trim();
  } catch {
    return null;
  }
  if (!out) return null;
  const common = out.replace(/[\\/]+$/, "");
  const root = /[\\/]\.git$/.test(common) ? common.slice(0, -".git".length - 1) : common;
  return realpathOr(root || "/");
}

export function resolveProject(opts: { override?: string; roots?: string[]; cwd: string }): { path: string; name: string } {
  let dir: string | undefined;
  if (opts.override && opts.override.trim()) {
    dir = resolve(opts.cwd, opts.override.trim());
  } else {
    const root = opts.roots?.find((r) => r.startsWith("file://"));
    if (root) {
      try {
        dir = fileURLToPath(root);
      } catch {
        dir = undefined;
      }
    }
  }
  dir = resolve(dir ?? opts.cwd);
  const path = gitCommonRoot(dir) ?? realpathOr(dir);
  return { path, name: basename(path) || path };
}
