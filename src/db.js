// SQLite database of one round: schema, default data and migrations between schema versions.
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { BACKUP_DIR, SCHEMA_FILE, SEED_FILE, realNow, rel, sqlPath, stamp } from './config.js';
import { fillDayDates } from './days.js';
import { T } from './i18n.js';

export const SCHEMA_SQL = readFileSync(SCHEMA_FILE, 'utf8');
export const SCHEMA_VERSION = Number(SCHEMA_SQL.match(/PRAGMA user_version = (\d+)/)[1]);
export const VIEWS_SQL = SCHEMA_SQL.slice(SCHEMA_SQL.indexOf('-- ==== VIEWS ===='));   // the CREATE VIEW part

// Stanja of a new database: label, colour, potrjeno (chosen option bold), opravljeno (set by the Opravljeno button)
const DEFAULT_STANJA = [
  { label: 'nismo pisal prof.', color: '#f4cccc', confirmed: 0, done: 0 },
  { label: 'pisal prof', color: '#fff2cc', confirmed: 0, done: 0 },
  { label: 'dobil dovoljenje', color: '#b7e1cd', confirmed: 1, done: 0 },
  { label: 'nismo dobil dovoljenja', color: '#e06666', confirmed: 0, done: 0 },
  { label: 'opravili predstavitev', color: '#a4c2f4', confirmed: 1, done: 1 },
  { label: 'pišejo test tist teden, probi najdit alternativo če se da', color: '#f9cb9c', confirmed: 0, done: 0 },
];
const stanjeColors = conn => {
  const up = conn.prepare('UPDATE stanje SET color = ?, confirmed = ? WHERE label = ? AND color IS NULL');
  for (const s of DEFAULT_STANJA) up.run(s.color, s.confirmed, s.label);
};
const stanjeDone = conn => {
  const up = conn.prepare('UPDATE stanje SET done = 1 WHERE label = ?');
  for (const s of DEFAULT_STANJA) if (s.done) up.run(s.label);
};

// Data moves when a database skips a schema version (run after the matching columns are copied).
// oldCols(table) = columns the table had before the migration.
const DATA_STEPS = {
  // v2: Jaka / Opravičilo belong to an hour of the student's timetable, not to the presenter
  2: (conn, oldCols) => {
    if (!oldCols('presenter').includes('jaka')) return;
    conn.exec(`INSERT INTO student_lesson(student_name, day_id, period, jaka, opravicilo)
      SELECT p.student_name, v.day_id, v.period, p.jaka, p.opravicilo
      FROM old__presenter p JOIN v_class_slot v ON v.code = p.class_code
      WHERE p.student_name IS NOT NULL AND v.day_id IS NOT NULL AND v.period IS NOT NULL
        AND (p.jaka IS NOT NULL OR p.opravicilo IS NOT NULL)
      ON CONFLICT(student_name, day_id, period) DO UPDATE SET jaka = excluded.jaka, opravicilo = excluded.opravicilo`);
  },
  // v3: the group is chosen per hour; an hour with a group already picked counts as set by hand
  3: conn => conn.exec('UPDATE student_lesson SET manual = 1 WHERE alternatives IS NOT NULL AND teacher IS NOT NULL'),
  // v4: stanja have a colour and a "potrjeno" flag
  4: stanjeColors,
  // v5: a stanje can mean "opravljeno" (period times start from the schema's bell times)
  5: stanjeDone,
  // v6: "vse ure opravičene" is gone — the hours of that student's presentations are excused instead
  //     ("Lahko Jaka pride?" is dropped with its column; round_info is filled when the database is opened)
  6: (conn, oldCols) => {
    if (!oldCols('student').includes('all_excused')) return;
    conn.exec(`INSERT INTO student_lesson(student_name, day_id, period, opravicilo)
      SELECT p.student_name, v.day_id, v.period, 1
      FROM presenter p JOIN v_class_slot v ON v.code = p.class_code JOIN old__student s ON s.name = p.student_name
      WHERE s.all_excused = 1 AND v.day_id IS NOT NULL AND v.period IS NOT NULL
      ON CONFLICT(student_name, day_id, period) DO UPDATE SET opravicilo = 1`);
  },
  // v10: days have a date (taken from the label, "SREDA 2. 12."), the round's period (start_date / end_date) is the
  //      first and last of them, and labels are generated from the dates
  10: conn => fillDayDates(conn, realNow().slice(0, 10)),
};

// Rows left out when a table is copied by the migration. v12: teachers with name NULL (an import bug added one for every
// lesson without a teacher; nothing can point to them, so dropping them is safe).
const COPY_WHERE = { teacher: 'name IS NOT NULL' };

const version = conn => conn.prepare('PRAGMA user_version').get().user_version;
const columns = (conn, t) => conn.prepare(`PRAGMA table_info("${t}")`).all().map(c => c.name);

// Bring an older database up to the current schema: rename the old tables, create the current ones,
// copy every column both have, then run the data steps of the skipped versions. Returns true if it migrated.
export function migrate(conn) {
  const from = version(conn);
  if (from >= SCHEMA_VERSION) return false;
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
      conn.exec(`INSERT INTO "${t}"(${common}) SELECT ${common} FROM "old__${t}"${COPY_WHERE[t] ? ` WHERE ${COPY_WHERE[t]}` : ''}`);
    }
    for (const [v, step] of Object.entries(DATA_STEPS)) if (from < Number(v)) step(conn, oldCols);
    for (const t of oldTables) conn.exec(`DROP TABLE "old__${t}"`);
    const fk = conn.prepare('PRAGMA foreign_key_check').all();
    if (fk.length) throw new Error(`${fk.length} pokvarjenih povezav po migraciji`);
    conn.exec('COMMIT');
  } catch (e) { conn.exec('ROLLBACK'); throw e; }
  finally { conn.exec('PRAGMA legacy_alter_table = OFF; PRAGMA foreign_keys = ON;'); }
  return true;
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
    migrate(conn);
    console.log(`Baza ${path.basename(file)} posodobljena na verzijo ${SCHEMA_VERSION} (kopija prej: ${rel(backup)})`);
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
