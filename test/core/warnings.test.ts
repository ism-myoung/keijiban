import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../", import.meta.url));
const schema = pathToFileURL(fileURLToPath(new URL("../../src/db/schema.ts", import.meta.url))).href;

describe("ExperimentalWarning suppression", () => {
  it("hides only the node:sqlite warning", () => {
    const dir = mkdtempSync(join(tmpdir(), "keijiban-warn-"));
    try {
      const code = `
        const { openDatabase } = await import(${JSON.stringify(schema)});
        openDatabase(${JSON.stringify(join(dir, "w.db"))}).close();
        process.emitWarning("some other experiment", "ExperimentalWarning");
        process.emitWarning("plain warning");
      `;
      const r = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code], { cwd: root, encoding: "utf8" });
      expect(r.status).toBe(0);
      expect(r.stderr).not.toMatch(/SQLite is an experimental/);
      expect(r.stderr).toMatch(/ExperimentalWarning: some other experiment/);
      expect(r.stderr).toMatch(/plain warning/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
