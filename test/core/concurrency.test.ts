import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tmpBoard, type TmpBoard } from "./helpers.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const writer = fileURLToPath(new URL("./concurrent-writer.ts", import.meta.url));

interface Writer {
  ready: Promise<void>;
  go: () => void;
  done: Promise<{ nums: number[]; stderr: string }>;
}

function startWriter(args: string[]): Writer {
  const child = spawn(process.execPath, ["--import", "tsx", writer, ...args], { cwd: root, stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  let err = "";
  let markReady: () => void = () => {};
  const ready = new Promise<void>((r) => (markReady = r));
  child.stdout.on("data", (d) => {
    out += d;
    if (out.startsWith("ready\n")) markReady();
  });
  child.stderr.on("data", (d) => (err += d));
  const done = new Promise<{ nums: number[]; stderr: string }>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) return reject(new Error(`writer exited ${code}: ${err}`));
      const last = out.trim().split("\n").pop() ?? "[]";
      resolve({ nums: JSON.parse(last) as number[], stderr: err });
    });
  });
  return { ready, go: () => child.stdin.end("go\n"), done };
}

let tb: TmpBoard;
beforeEach(() => (tb = tmpBoard()));
afterEach(() => tb.cleanup());

describe("concurrent writers", () => {
  it("3 processes × 50 posts produce contiguous, unique nums", async () => {
    const pid = tb.board.ensureProject("/repo/c", "c").id;
    const { thread } = tb.board.newThread({ projectId: pid, identity: "starter" }, "race", "go");
    const per = 50;
    const writers = ["w1", "w2", "w3"];
    const procs = writers.map((w) => startWriter([tb.dbPath, String(pid), String(thread.id), w, String(per)]));
    await Promise.all(procs.map((p) => p.ready));
    for (const p of procs) p.go();
    const results = await Promise.all(procs.map((p) => p.done));

    for (const r of results) {
      expect(r.nums).toHaveLength(per);
      // each writer sees strictly increasing nums
      expect([...r.nums].sort((a, b) => a - b)).toEqual(r.nums);
      // no node:sqlite ExperimentalWarning leaks to stderr
      expect(r.stderr).not.toMatch(/ExperimentalWarning/);
    }
    const all = results.flatMap((r) => r.nums).sort((a, b) => a - b);
    const total = writers.length * per;
    expect(all).toEqual(Array.from({ length: total }, (_, i) => i + 2));

    const { thread: t, posts } = tb.board.readThread({ projectId: pid, identity: "starter" }, thread.id);
    expect(t.postCount).toBe(total + 1);
    expect(posts.map((p) => p.num)).toEqual(Array.from({ length: total + 1 }, (_, i) => i + 1));
    for (const w of writers) expect(posts.filter((p) => p.author === w)).toHaveLength(per);
  });
});
