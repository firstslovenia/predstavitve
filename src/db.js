// SQLite database of one round: schema, default data and migrations between schema versions.
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { BACKUP_DIR, SCHEMA_FILE, SEED_FILE, realNow, rel, sqlPath, stamp } from './config.js';
import { fillDayDates } from './days.js';
import { T } from './i18n.js';
import { DEFAULT_STANJA, MIGRATIONS, checkMigrations, pendingMigrations, stanjeColors, stanjeDone } from './migrations.js';

export const SCHEMA_SQL = readFileSync(SCHEMA_FILE, 'utf8');
export const SCHEMA_VERSION = Number(SCHEMA_SQL.match(/PRAGMA user_version = (\d+)/)[1]);
export const VIEWS_SQL = SCHEMA_SQL.slice(SCHEMA_SQL.indexOf('-- ==== VIEWS ===='));   // the CREATE VIEW part
checkMigrations(SCHEMA_VERSION);

const version = conn => conn.prepare('PRAGMA user_version').get().user_version;
const columns = (conn, t) => conn.prepare(`PRAGMA table_info("${t}")`).all().map(c => c.name);

// Bring an older database up to the current schema (see src/migrations.js): rename the old tables, create the current
// ones, copy every column both have (minus the copyWhere rows), then run the data steps of the skipped versions, oldest
// first. One transaction: on any error nothing changes. Returns the versions it went through ([] = already current, so
// running it again is a no-op). `list` is only for tests.
export function migrate(conn, list = MIGRATIONS) {
  const from = version(conn);
  const steps = pendingMigrations(from, list);
  if (!steps.length) return [];
  const copyWhere = {};
  for (const m of steps) {
    for (const [t, cond] of Object.entries(m.copyWhere || {})) copyWhere[t] = copyWhere[t] ? `(${copyWhere[t]}) AND (${cond})` : cond;
  }
  const objs = conn.prepare("SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").all();
  const oldTables = objs.filter(o => o.type === 'table').map(o => o.name);
  const oldCols = t => (oldTables.includes(t) ? columns(conn, `old__${t}`) : []);
  conn.exec('PRAGMA foreign_keys = OFF; PRAGMA legacy_alter_table = ON;');
  conn.exec('BEGIN');
  try {
    for (const o of objs) if (o.type === 'view' || o.type === 'index') conn.exec(`DROP ${o.type.toUpperCase()} "${o.name}"`);
    for (const t of oldTables) conn.exec(`ALTER TABLE "${t}" RENAME TO "old__${t}"`);
    conn.exec(SCHEMA_SQL);
    for (const t of oldTables) {
      if (!conn.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t)) continue;   // table was dropped
      const old = new Set(oldCols(t));
      const common = columns(conn, t).filter(c => old.has(c)).map(c => `"${c}"`).join(', ');
      conn.exec(`DELETE FROM "${t}"`);   // the schema's default rows (settings, period times) give way to the old data
      conn.exec(`INSERT INTO "${t}"(${common}) SELECT ${common} FROM "old__${t}"${copyWhere[t] ? ` WHERE ${copyWhere[t]}` : ''}`);
    }
    for (const m of steps) m.data?.(conn, oldCols);
    for (const t of oldTables) conn.exec(`DROP TABLE "old__${t}"`);
    const fk = conn.prepare('PRAGMA foreign_key_check').all();
    if (fk.length) throw new Error(`${fk.length} pokvarjenih povezav po migraciji`);
    if (version(conn) !== SCHEMA_VERSION) throw new Error(`Po migraciji je verzija ${version(conn)}, pričakovana ${SCHEMA_VERSION}`);
    conn.exec('COMMIT');
  } catch (e) { conn.exec('ROLLBACK'); throw e; }
  finally { conn.exec('PRAGMA legacy_alter_table = OFF; PRAGMA foreign_keys = ON;'); }
  return steps.map(m => m.version);
}

// A new database with the current schema and no data except the defaults
export function createEmpty(file) {
  const conn = new DatabaseSync(file);
  conn.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
  conn.exec(SCHEMA_SQL);
  return conn;
}

// Open a round's database file: create it (schema + seed.sql or default stanja) or bring it up to the current schema
// (a copy is saved to data/backups/ first).
export function openDatabase(file) {
  if (!existsSync(file)) {
    const conn = createEmpty(file);
    if (existsSync(SEED_FILE)) {
      conn.exec(readFileSync(SEED_FILE, 'utf8'));
      stanjeColors(conn); stanjeDone(conn); fillDayDates(conn, realNow().slice(0, 10));
      console.log(`Nova baza iz db/seed.sql: ${rel(file)}`);
    } else {
      const ins = conn.prepare('INSERT INTO stanje(label, sort_order, color, confirmed, done) VALUES (?, ?, ?, ?, ?)');
      DEFAULT_STANJA.forEach((s, i) => ins.run(s.label, i, s.color, s.confirmed, s.done));
      console.log(`Nova prazna baza (ni db/seed.sql): ${rel(file)}`);
    }
    return conn;
  }
  const conn = new DatabaseSync(file);
  conn.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
  if (version(conn) < SCHEMA_VERSION) {
    mkdirSync(BACKUP_DIR, { recursive: true });
    const backup = path.join(BACKUP_DIR, `${path.basename(file, '.db')}-pred-migracijo-${stamp()}.db`);
    conn.exec(`VACUUM INTO ${sqlPath(backup)}`);
    const done = migrate(conn);
    console.log(`Baza ${path.basename(file)} posodobljena z verzije ${done[0] - 1} na ${SCHEMA_VERSION} (koraki ${done.join(', ')}; kopija prej: ${rel(backup)})`);
  }
  return conn;
}

// Which round a database belongs to: { uid, name } or undefined (older file)
export const roundInfo = conn => conn.prepare('SELECT uid, name FROM round_info WHERE id = 1').get();
export function setRoundInfo(conn, uid, name) {
  conn.prepare(`INSERT INTO round_info(id, uid, name) VALUES (1, ?, ?)
    ON CONFLICT(id) DO UPDATE SET uid = excluded.uid, name = excluded.name`).run(uid, name);
}

// A message for the user (shown as it is when an import fails)
const userError = msg => Object.assign(new Error(msg), { known: true });

// Check an uploaded database (any version of this app), migrate it and give it this version's views.
// Throws a message for the user if it is not usable. Returns { counts, from } (row counts, the round it came from).
export function prepareImport(file) {
  const up = new DatabaseSync(file);
  try {
    if (up.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw userError(T('Baza je poškodovana'));
    const core = ['teacher', 'day', 'stanje', 'class', 'slot_option', 'student', 'student_lesson', 'presenter'];
    const have = new Set(up.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(r => r.name));
    const missingCore = core.filter(t => !have.has(t));
    if (missingCore.length) throw userError(T('To ni baza te aplikacije — manjka: {tables}', { tables: missingCore.join(', ') }));
    migrate(up);
    // every table / column of the current schema must be there
    const ref = new DatabaseSync(':memory:');
    ref.exec(SCHEMA_SQL);
    const missing = [];
    for (const { name } of ref.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()) {
      const cols = new Set(columns(up, name));
      if (!cols.size) { missing.push(name); continue; }
      for (const c of columns(ref, name)) if (!cols.has(c)) missing.push(`${name}.${c}`);
    }
    ref.close();
    if (missing.length) throw userError(T('To ni baza te aplikacije — manjka: {tables}', { tables: missing.slice(0, 8).join(', ') + (missing.length > 8 ? ' …' : '') }));
    const fk = up.prepare('PRAGMA foreign_key_check').all();
    if (fk.length) throw userError(T('Baza ima {n} pokvarjenih povezav med tabelami', { n: fk.length }));
    for (const v of up.prepare("SELECT name FROM sqlite_master WHERE type = 'view'").all()) up.exec(`DROP VIEW "${v.name}"`);
    up.exec(VIEWS_SQL);
    up.exec('PRAGMA journal_mode = DELETE');
    return { counts: Object.fromEntries(core.map(t => [t, up.prepare(`SELECT count(*) AS n FROM ${t}`).get().n])), from: roundInfo(up) };
  } finally { up.close(); }
}
