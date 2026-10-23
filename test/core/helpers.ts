import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBoard } from "../../src/core/board.js";
import { openDatabase, type Db } from "../../src/db/schema.js";
import type { Board } from "../../src/shared/types.js";

export interface TmpBoard {
  board: Board;
  dbPath: string;
  dir: string;
  /** A second raw connection for poking at timestamps etc. */
  raw: () => Db;
  cleanup: () => void;
}

export function tmpBoard(): TmpBoard {
  const dir = mkdtempSync(join(tmpdir(), "keijiban-test-"));
  const dbPath = join(dir, "nested", "bbs.db");
  const board = openBoard(dbPath);
  let rawDb: Db | undefined;
  return {
    board,
    dbPath,
    dir,
    raw: () => (rawDb ??= openDatabase(dbPath)),
    cleanup: () => {
      board.close();
      rawDb?.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export const HOUR = 60 * 60 * 1000;
