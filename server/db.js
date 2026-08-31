// SQLite (better-sqlite3) persistence for the section/event log — PLAN.md §4 schema, transcribed
// verbatim (do not change column names/types without updating PLAN.md).
//
// Phase 3 scope note (see PLAN.md §6 "Phase 3" and the task brief that resolved this ambiguity):
// PLAN.md lists persistence under Phase 4, but two Phase 3 acceptance criteria reference
// `sections` and `events` rows directly ("every played section has exactly one sections row and
// >=1 events row"). So Phase 3 owns the WRITE path only: schema creation + insert statements.
// Phase 4 owns the READ path (leaderboard queries, marginals, cost meter, and verifying that a
// server restart reloads history intact).
//
// `better-sqlite3` is synchronous and CJS; this module is server-only (the project's `server/`
// tree is explicitly exempt from the "must bundle for the browser" rule — see PLAN.md's project
// invariants). Never import this from anything under `src/`.

import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

// `*.sqlite` is already gitignored (see .gitignore) — no new ignore rule needed.
export const DEFAULT_DB_PATH = path.join(projectRoot, 'data', 'evotechno.sqlite');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sections (
  id           INTEGER PRIMARY KEY,
  genome_hash  TEXT NOT NULL,
  genome_json  TEXT NOT NULL,
  code         TEXT NOT NULL,
  source       TEXT NOT NULL,     -- 'llm' | 'fallback' | 'cache'
  parent_a     TEXT,
  parent_b     TEXT,
  operator     TEXT NOT NULL,     -- 'seed' | 'mutate' | 'crossover' | 'random'
  started_at   INTEGER NOT NULL,
  blind_mode   INTEGER NOT NULL,
  usage_json   TEXT,               -- Phase 4: API usage data as JSON (optional, for cost tracking)
  role         TEXT                -- arrangement role this section was rendered under (see
                                   -- src/arrangement/plan.js); NULL for sections predating the
                                   -- planner. Recorded so fitness can separate "bad genome"
                                   -- from "bad place in the arc" — a skipped breakdown may be
                                   -- a vote against either.
);

CREATE TABLE IF NOT EXISTS events (            -- APPEND ONLY. Never UPDATE, never DELETE.
  id          INTEGER PRIMARY KEY,
  section_id  INTEGER NOT NULL REFERENCES sections(id),
  type        TEXT NOT NULL,     -- 'upvote' | 'skip' | 'completed'
  offset_ms   INTEGER NOT NULL,
  created_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_events_section_id ON events(section_id);
CREATE INDEX IF NOT EXISTS idx_sections_genome_hash ON sections(genome_hash);
`;

/**
 * Open (creating if necessary) the SQLite store and prepare the write-path statements Phase 3
 * needs. `dbPath = ':memory:'` is the standard hermetic-test path — no file, no network, no
 * cross-test pollution.
 *
 * @param {string} [dbPath]
 * @returns {{
 *   db: import('better-sqlite3').Database,
 *   insertSection: (row: {genomeHash:string, genomeJson:string, code:string, source:string, parentA?:string|null, parentB?:string|null, operator:string, startedAt:number, blindMode:boolean}) => number,
 *   insertEvent: (row: {sectionId:number, type:string, offsetMs:number, createdAt?:number}) => number,
 *   close: () => void,
 * }}
 */
/**
 * Additive schema migrations for databases created by an earlier version.
 *
 * `CREATE TABLE IF NOT EXISTS` is a no-op against an existing table, so adding a
 * column to SCHEMA silently does nothing to a DB that already exists — and the
 * first prepare() naming that column then throws SQLITE_ERROR at startup. Tests
 * all run against a fresh ':memory:' DB and never hit this; only a real on-disk
 * DB from a prior run does. That is exactly how `usage_json` (added in Phase 4)
 * crashed the server on Bruce's Phase 3 database.
 *
 * Every future column addition needs a line here as well as in SCHEMA.
 */
function migrate(db) {
  const columns = new Set(db.prepare('PRAGMA table_info(sections)').all().map((c) => c.name));
  if (!columns.has('usage_json')) {
    db.exec('ALTER TABLE sections ADD COLUMN usage_json TEXT');
  }
  if (!columns.has('role')) {
    db.exec('ALTER TABLE sections ADD COLUMN role TEXT');
  }
}

export function createDb(dbPath = DEFAULT_DB_PATH) {
  if (dbPath !== ':memory:') {
    mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.exec(SCHEMA);
  migrate(db);

  const insertSectionStmt = db.prepare(`
    INSERT INTO sections (genome_hash, genome_json, code, source, parent_a, parent_b, operator, started_at, blind_mode, usage_json, role)
    VALUES (@genomeHash, @genomeJson, @code, @source, @parentA, @parentB, @operator, @startedAt, @blindMode, @usageJson, @role)
  `);
  const insertEventStmt = db.prepare(`
    INSERT INTO events (section_id, type, offset_ms, created_at)
    VALUES (@sectionId, @type, @offsetMs, @createdAt)
  `);

  return {
    db,

    /** Insert one `sections` row. Returns the new row's id. */
    insertSection(row) {
      const info = insertSectionStmt.run({
        genomeHash: row.genomeHash,
        genomeJson: row.genomeJson,
        code: row.code,
        source: row.source,
        parentA: row.parentA ?? null,
        parentB: row.parentB ?? null,
        operator: row.operator,
        startedAt: row.startedAt,
        blindMode: row.blindMode ? 1 : 0,
        usageJson: row.usageJson ? JSON.stringify(row.usageJson) : null,
        role: row.role ?? null,
      });
      return Number(info.lastInsertRowid);
    },

    /** Append one `events` row (append-only: never update/delete). Returns the new row's id. */
    insertEvent(row) {
      const info = insertEventStmt.run({
        sectionId: row.sectionId,
        type: row.type,
        offsetMs: row.offsetMs,
        createdAt: row.createdAt ?? Date.now(),
      });
      return Number(info.lastInsertRowid);
    },

    close() {
      db.close();
    },
  };
}
