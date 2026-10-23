import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolveProject } from "../../src/core/project.js";

let base: string; // un-realpathed tmp (on macOS: /var/folders/..., real: /private/var/...)
let realBase: string;
let repo: string;
let worktree: string;
let plain: string;

function git(cwd: string, ...args: string[]) {
  execFileSync("git", args, { cwd, stdio: "ignore", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } });
}

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "keijiban-proj-"));
  realBase = realpathSync(base);
  repo = join(base, "my-repo");
  mkdirSync(join(repo, "src", "deep"), { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
  worktree = join(base, "wt-feature");
  git(repo, "worktree", "add", "-q", "-b", "feature", worktree);
  plain = join(base, "not-a-repo");
  mkdirSync(plain);
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

describe("resolveProject", () => {
  const repoReal = () => join(realBase, "my-repo");

  it("uses the repo root from the main checkout and subdirs", () => {
    expect(resolveProject({ cwd: repo })).toEqual({ path: repoReal(), name: "my-repo" });
    expect(resolveProject({ cwd: join(repo, "src", "deep") })).toEqual({ path: repoReal(), name: "my-repo" });
  });

  it("maps a git worktree to the main repo path", () => {
    expect(resolveProject({ cwd: worktree })).toEqual({ path: repoReal(), name: "my-repo" });
  });

  it("falls back to the realpath for non-git dirs", () => {
    expect(resolveProject({ cwd: plain })).toEqual({ path: join(realBase, "not-a-repo"), name: "not-a-repo" });
    const link = join(base, "link-to-plain");
    symlinkSync(plain, link);
    expect(resolveProject({ cwd: link }).path).toBe(join(realBase, "not-a-repo"));
  });

  it("precedence: override > first file:// root > cwd", () => {
    const roots = ["https://example.com/x", pathToFileURL(worktree).href, pathToFileURL(plain).href];
    expect(resolveProject({ cwd: plain, roots }).path).toBe(repoReal());
    expect(resolveProject({ cwd: repo, roots: ["http://nope"] }).path).toBe(repoReal());
    expect(resolveProject({ cwd: repo, roots: [] }).path).toBe(repoReal());
    expect(resolveProject({ cwd: repo, roots, override: plain }).path).toBe(join(realBase, "not-a-repo"));
    // relative override resolves against cwd
    expect(resolveProject({ cwd: base, override: "wt-feature" }).path).toBe(repoReal());
  });

  it("tolerates a nonexistent override path", () => {
    const missing = join(base, "does-not-exist");
    expect(resolveProject({ cwd: base, override: missing })).toEqual({ path: missing, name: "does-not-exist" });
  });
});
