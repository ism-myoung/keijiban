// SQLite schema, migrations, and connection setup for keijiban.
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";

export type Db = DatabaseSyncType;

let sqliteModule: typeof import("node:sqlite") | undefined;

/**
 * Load `node:sqlite` lazily, swallowing only its "SQLite is an experimental feature"
 * ExperimentalWarning. A static import can't do this: builtins are loaded before any
 * user code runs. Every other warning still goes through the original emitWarning.
 */
function loadSqlite(): typeof import("node:sqlite") {
  if (sqliteModule) return sqliteModule;
  const original = process.emitWarning;
  process.emitWarning = function (this: unknown, warning: string | Error, ...rest: unknown[]): void {
    const msg = typeof warning === "string" ? warning : warning.message;
    const first = rest[0];
    const type =
      typeof first === "string" ? first
      : first && typeof first === "object" && "type" in first ? String((first as { type?: unknown }).type)
      : typeof warning === "string" ? undefined : warning.name;
    if (type === "ExperimentalWarning" && /SQLite/i.test(msg)) return;
    (original as (...args: unknown[]) => void).call(process, warning, ...rest);
  } as typeof process.emitWarning;
  try {
    sqliteModule = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
  } finally {
    process.emitWarning = original;
  }
  return sqliteModule;
}

/** Each entry migrates from user_version = index to index + 1. */
const MIGRATIONS: string[] = [
  `
  CREATE TABLE projects (
    id          INTEGER PRIMARY KEY,
    path        TEXT NOT NULL UNIQUE,
    name        TEXT NOT NULL,
    created_at  INTEGER NOT NULL
  );
  CREATE TABLE threads (
    id            INTEGER PRIMARY KEY,
    project_id    INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title         TEXT NOT NULL,
    author        TEXT NOT NULL,
    created_at    INTEGER NOT NULL,
    last_post_at  INTEGER NOT NULL,
    post_count    INTEGER NOT NULL DEFAULT 0,
    resolved_at   INTEGER,
    resolved_by   TEXT
  );
  CREATE TABLE posts (
    id          INTEGER PRIMARY KEY,
    thread_id   INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    num         INTEGER NOT NULL,
    author      TEXT NOT NULL,
    body        TEXT NOT NULL,
    created_at  INTEGER NOT NULL,
    UNIQUE (thread_id, num)
  );
  CREATE TABLE identities (
    identity       TEXT NOT NULL,
    project_id     INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    first_seen_at  INTEGER NOT NULL,
    PRIMARY KEY (identity, project_id)
  );
  CREATE TABLE read_cursors (
    identity       TEXT NOT NULL,
    thread_id      INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    last_read_num  INTEGER NOT NULL,
    PRIMARY KEY (identity, thread_id)
  );
  -- thread list per project, newest activity first (also listProjects aggregates)
  CREATE INDEX threads_project_last_post ON threads(project_id, last_post_at DESC);
  -- "participating" lookups: did identity X post in thread T?
  CREATE INDEX posts_thread_author ON posts(thread_id, author);
  -- unread counts use the UNIQUE(thread_id, num) index for num > cursor scans
  `,
  `
  ALTER TABLE identities ADD COLUMN last_listed_at INTEGER;
  `,
  `
  ALTER TABLE threads ADD COLUMN pinned_at INTEGER;
  `,
  // Session suffixes (identityHash) seen per project, so a 'name' that ends in another
  // session's suffix can be rejected. Backfilled from identities that already end in -xxxx hex.
  `
  CREATE TABLE sessions (
    project_id     INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    hash           TEXT NOT NULL,
    first_seen_at  INTEGER NOT NULL,
    PRIMARY KEY (project_id, hash)
  );
  INSERT OR IGNORE INTO sessions (project_id, hash, first_seen_at)
    SELECT project_id, lower(substr(identity, -4)), min(first_seen_at)
    FROM identities
    WHERE lower(identity) GLOB '*-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]'
    GROUP BY project_id, lower(substr(identity, -4));
  `,
];

export const SCHEMA_VERSION = MIGRATIONS.length;

function migrate(db: Db): void {
  const current = () => (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
  if (current() >= SCHEMA_VERSION) return;
  // Serialize concurrent first-openers: re-check the version under the write lock.
  db.exec("BEGIN IMMEDIATE");
  try {
    for (let v = current(); v < SCHEMA_VERSION; v++) {
      db.exec(MIGRATIONS[v]!);
      db.exec(`PRAGMA user_version = ${v + 1}`);
    }
    db.exec("COMMIT");
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // nothing to roll back
    }
    throw err;
  }
}

/** Open (creating if needed) the DB file, apply pragmas, and run migrations. */
export function openDatabase(dbPath: string): Db {
  if (dbPath !== ":memory:") mkdirSync(dirname(dbPath), { recursive: true });
  const { DatabaseSync } = loadSqlite();
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA foreign_keys = ON");
    db.exec("PRAGMA synchronous = NORMAL");
    migrate(db);
  } catch (err) {
    db.close();
    throw err;
  }
  return db;
}
