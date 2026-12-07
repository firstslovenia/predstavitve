// Schema versions of a round's database, in order. One entry per PRAGMA user_version (db/schema.sql).
//
// How a migration runs (migrate() in src/db.js): the old tables are renamed, db/schema.sql creates the current ones,
// every column both have is copied, then the `data` step of each version the database skips runs, oldest first, all in
// one transaction (a failure leaves the file as it was). So a structural change (new table / column, dropped column,
// changed CHECK) needs only schema.sql; an entry here needs `data` only when existing rows must be transformed, and
// `copyWhere` when some rows must not survive the copy.
//
// To change the schema: edit db/schema.sql, bump its PRAGMA user_version, and add the next entry at the end of this list
// (the server refuses to start when the list and the schema's version disagree). Each `data` step must be safe on any
// older database: check oldCols() for the columns it reads, since a database can skip several versions at once.
import { realNow } from './config.js';
import { fillDayDates } from './days.js';

// Stanja of a new database: label, colour, potrjeno (chosen option bold), opravljeno (set by the Opravljeno button)
export const DEFAULT_STANJA = [
  { label: 'nismo pisal prof.', color: '#f4cccc', confirmed: 0, done: 0 },
  { label: 'pisal prof', color: '#fff2cc', confirmed: 0, done: 0 },
  { label: 'dobil dovoljenje', color: '#b7e1cd', confirmed: 1, done: 0 },
  { label: 'nismo dobil dovoljenja', color: '#e06666', confirmed: 0, done: 0 },
  { label: 'opravili predstavitev', color: '#a4c2f4', confirmed: 1, done: 1 },
  { label: 'pišejo test tist teden, probi najdit alternativo če se da', color: '#f9cb9c', confirmed: 0, done: 0 },
];
export const stanjeColors = conn => {
  const up = conn.prepare('UPDATE stanje SET color = ?, confirmed = ? WHERE label = ? AND color IS NULL');
  for (const s of DEFAULT_STANJA) up.run(s.color, s.confirmed, s.label);
};
export const stanjeDone = conn => {
  const up = conn.prepare('UPDATE stanje SET done = 1 WHERE label = ?');
  for (const s of DEFAULT_STANJA) if (s.done) up.run(s.label);
};

// { version, name, data?(conn, oldCols), copyWhere?: { table: 'SQL condition' } }
// data runs after the copy; old tables are still there as old__<table>, oldCols(table) = the columns it had before.
export const MIGRATIONS = [
  { version: 1, name: 'first versioned schema (0 = before versions; no data change)' },
  {
    version: 2,
    name: 'Jaka / Opravičilo move from the presenter to the hour of the student\'s timetable',
    data: (conn, oldCols) => {
      if (!oldCols('presenter').includes('jaka')) return;
      conn.exec(`INSERT INTO student_lesson(student_name, day_id, period, jaka, opravicilo)
        SELECT p.student_name, v.day_id, v.period, p.jaka, p.opravicilo
        FROM old__presenter p JOIN v_class_slot v ON v.code = p.class_code
        WHERE p.student_name IS NOT NULL AND v.day_id IS NOT NULL AND v.period IS NOT NULL
          AND (p.jaka IS NOT NULL OR p.opravicilo IS NOT NULL)
        ON CONFLICT(student_name, day_id, period) DO UPDATE SET jaka = excluded.jaka, opravicilo = excluded.opravicilo`);
    },
  },
  {
    version: 3,
    name: 'group chosen per hour: an hour with a group already picked counts as set by hand',
    data: conn => conn.exec('UPDATE student_lesson SET manual = 1 WHERE alternatives IS NOT NULL AND teacher IS NOT NULL'),
  },
  { version: 4, name: 'stanja get a colour and a "potrjeno" flag', data: stanjeColors },
  { version: 5, name: 'stanje "opravljeno"; period times (start from the schema\'s bell times)', data: stanjeDone },
  {
    version: 6,
    name: 'round_info; "vse ure opravičene" becomes excused presentation hours ("Lahko Jaka pride?" dropped)',
    data: (conn, oldCols) => {
      if (!oldCols('student').includes('all_excused')) return;
      conn.exec(`INSERT INTO student_lesson(student_name, day_id, period, opravicilo)
        SELECT p.student_name, v.day_id, v.period, 1
        FROM presenter p JOIN v_class_slot v ON v.code = p.class_code JOIN old__student s ON s.name = p.student_name
        WHERE s.all_excused = 1 AND v.day_id IS NOT NULL AND v.period IS NOT NULL
        ON CONFLICT(student_name, day_id, period) DO UPDATE SET opravicilo = 1`);
    },
  },
  { version: 7, name: 'checklist ticks (teacher_check)' },
  { version: 8, name: 'teacher e-mails, e-mail templates (email_template)' },
  { version: 9, name: 'option comments (slot_option.comment), sent \'!\' alerts (discord_alert)' },
  {
    version: 10,
    name: 'day.date from the old label ("SREDA 2. 12."), period start_date / end_date, generated labels',
    data: conn => fillDayDates(conn, realNow().slice(0, 10)),
  },
  { version: 11, name: 'per-student default flags per subject (student_default)' },
  {
    version: 12,
    name: 'teacher.name NOT NULL: teachers with name NULL are dropped (an import bug added one per lesson without a teacher)',
    copyWhere: { teacher: 'name IS NOT NULL' },
  },
];

// The list must be 1, 2, … without gaps and end at the schema's version (catches a forgotten entry or bump)
export function checkMigrations(schemaVersion, list = MIGRATIONS) {
  list.forEach((m, i) => {
    if (m.version !== i + 1) throw new Error(`src/migrations.js: entry ${i} has version ${m.version}, expected ${i + 1}`);
  });
  const last = list.at(-1)?.version ?? 0;
  if (last !== schemaVersion) {
    throw new Error(`src/migrations.js ends at version ${last}, db/schema.sql has PRAGMA user_version = ${schemaVersion}`);
  }
}

// The entries a database at version `from` still needs, oldest first
export const pendingMigrations = (from, list = MIGRATIONS) => list.filter(m => m.version > from);
