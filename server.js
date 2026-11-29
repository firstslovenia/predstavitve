// Predstavitve po razredih — plain Node http server + SQLite (built into Node, no dependencies)
import http from 'node:http';
import fs from 'node:fs/promises';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { classLessons } from './eatt.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'predstavitve.db');

// ---------- database ----------
const SCHEMA_SQL = readFileSync(path.join(__dirname, 'db', 'schema.sql'), 'utf8');
const SCHEMA_VERSION = Number(SCHEMA_SQL.match(/PRAGMA user_version = (\d+)/)[1]);
const VIEWS_SQL = SCHEMA_SQL.slice(SCHEMA_SQL.indexOf('-- ==== VIEWS ===='));   // the CREATE VIEW part
const BACKUP_DIR = path.join(path.dirname(DB_PATH), 'backups');
// local time, e.g. 2026-11-29-22-03-46
const stamp = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace(/[:T]/g, '-');
const sqlPath = f => `'${f.replace(/'/g, "''")}'`;
mkdirSync(path.dirname(DB_PATH), { recursive: true });

// Bring an older database up to the current schema: rename old tables, create the current ones,
// copy every column both have, then apply data moves between versions. Returns true if it migrated.
function migrate(conn) {
  if (conn.prepare('PRAGMA user_version').get().user_version >= SCHEMA_VERSION) return false;
  const objs = conn.prepare("SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").all();
  const oldTables = objs.filter(o => o.type === 'table').map(o => o.name);
  const cols = (t) => conn.prepare(`PRAGMA table_info("${t}")`).all().map(c => c.name);
  conn.exec('PRAGMA foreign_keys = OFF; PRAGMA legacy_alter_table = ON;');
  conn.exec('BEGIN');
  try {
    for (const o of objs) if (o.type === 'view') conn.exec(`DROP VIEW "${o.name}"`);
    for (const o of objs) if (o.type === 'index') conn.exec(`DROP INDEX "${o.name}"`);
    for (const t of oldTables) conn.exec(`ALTER TABLE "${t}" RENAME TO "old__${t}"`);
    conn.exec(SCHEMA_SQL);
    for (const t of oldTables) {
      if (!conn.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t)) continue;
      const old = new Set(cols(`old__${t}`));
      const common = cols(t).filter(c => old.has(c)).map(c => `"${c}"`).join(', ');
      if (t === 'setting') conn.exec('DELETE FROM setting');
      conn.exec(`INSERT INTO "${t}"(${common}) SELECT ${common} FROM "old__${t}"`);
    }
    // v1 → v2: Jaka / Opravičilo moved from the presenter to that hour of the student's timetable
    if (oldTables.includes('presenter') && cols('old__presenter').includes('jaka')) {
      conn.exec(`INSERT INTO student_lesson(student_name, day_id, period, jaka, opravicilo)
        SELECT p.student_name, v.day_id, v.period, p.jaka, p.opravicilo
        FROM old__presenter p JOIN v_class_slot v ON v.code = p.class_code
        WHERE p.student_name IS NOT NULL AND v.day_id IS NOT NULL AND v.period IS NOT NULL
          AND (p.jaka IS NOT NULL OR p.opravicilo IS NOT NULL)
        ON CONFLICT(student_name, day_id, period) DO UPDATE SET jaka = excluded.jaka, opravicilo = excluded.opravicilo`);
    }
    for (const t of oldTables) conn.exec(`DROP TABLE "old__${t}"`);
    const fk = conn.prepare('PRAGMA foreign_key_check').all();
    if (fk.length) throw new Error(`${fk.length} pokvarjenih povezav po migraciji`);
    conn.exec('COMMIT');
  } catch (e) { conn.exec('ROLLBACK'); throw e; }
  finally { conn.exec('PRAGMA legacy_alter_table = OFF; PRAGMA foreign_keys = ON;'); }
  return true;
}

// Dropdown values of "Stanje" for a new database without seed.sql
const DEFAULT_STANJA = ['nismo pisal prof.', 'pisal prof', 'dobil dovoljenje', 'nismo dobil dovoljenja', 'opravili predstavitev',
  'pišejo test tist teden, probi najdit alternativo če se da'];

let db;
function openDb() {
  const isNew = !existsSync(DB_PATH);
  db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
  if (isNew || !db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'teacher'").get()) {
    db.exec(SCHEMA_SQL);
    // db/seed.sql (school data from the spreadsheet) is optional and not in git
    const seed = path.join(__dirname, 'db', 'seed.sql');
    if (existsSync(seed)) {
      db.exec(readFileSync(seed, 'utf8'));
      console.log('Nova baza ustvarjena iz db/schema.sql + db/seed.sql:', DB_PATH);
    } else {
      const ins = db.prepare('INSERT INTO stanje(label, sort_order) VALUES (?, ?)');
      DEFAULT_STANJA.forEach((label, i) => ins.run(label, i));
      console.log('Nova prazna baza (ni db/seed.sql) — podatke dodaj v Nastavitvah ali uvozi .db datoteko:', DB_PATH);
    }
  } else if (db.prepare('PRAGMA user_version').get().user_version < SCHEMA_VERSION) {
    mkdirSync(BACKUP_DIR, { recursive: true });
    const backup = path.join(BACKUP_DIR, `predstavitve-pred-migracijo-${stamp()}.db`);
    db.exec(`VACUUM INTO ${sqlPath(backup)}`);
    migrate(db);
    console.log(`Baza posodobljena na verzijo ${SCHEMA_VERSION} (kopija prej: ${path.relative(__dirname, backup)})`);
  }
}
openDb();

// Settings (Nastavitve → Omejitve)
const SETTINGS = {
  max_periods:      { label: 'Največ ur na dan', min: 1, max: 20 },
  max_alternatives: { label: 'Največ alternativ', min: 0, max: 10 },
  max_presenters:   { label: 'Največ predavateljev', min: 1, max: 20 },
};
function settings() {
  const out = {};
  for (const r of db.prepare('SELECT key, value FROM setting').all()) if (r.key in SETTINGS) out[r.key] = Number(r.value);
  return out;
}

// q(sql, params) → rows. Queries use $1, $2 … placeholders (turned into SQLite's ?1, ?2 …).
const toSqlite = v => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v);
function q(sql, params = []) {
  return db.prepare(sql.replace(/\$(\d+)/g, '?$1')).all(...params.map(toSqlite)).map(r => ({ ...r }));
}
// Run fn inside a transaction (fn must be synchronous).
function tx(fn) {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}

// ---------- helpers ----------
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const empty = v => (v === undefined || v === null || String(v).trim() === '' ? null : String(v).trim());
const intOrNull = v => { const s = empty(v); if (s === null) return null; const n = Number(s); if (!Number.isInteger(n)) throw new HttpError(400, `Ni celo število: ${s}`); return n; };
const flag = v => { const s = empty(v); if (s === null) return null; if (s === '0' || s === '1') return Number(s); throw new HttpError(400, 'Vrednost mora biti 0, 1 ali prazno'); };

// Raw request body (file upload), at most `limit` bytes
async function readRaw(req, limit) {
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > limit) throw new HttpError(413, 'Datoteka je prevelika'); chunks.push(c); }
  return Buffer.concat(chunks);
}
// A handler can return this to send a file download instead of JSON
class FileResponse { constructor(buffer, filename) { this.buffer = buffer; this.filename = filename; } }

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new HttpError(400, 'Neveljaven JSON'); }
}

// Build "UPDATE t SET a=$1, b=$2 WHERE ..." from only the allowed keys present in body.
function buildUpdate(table, body, allowed, whereSql, whereParams) {
  const sets = [], params = [...whereParams];
  for (const [key, conv] of Object.entries(allowed)) {
    if (key in body) { params.push(conv(body[key])); sets.push(`${key} = $${params.length}`); }
  }
  if (!sets.length) throw new HttpError(400, 'Ni polj za posodobitev');
  return [`UPDATE ${table} SET ${sets.join(', ')} WHERE ${whereSql} RETURNING *`, params];
}

// SQLite constraint errors → readable messages
function dbError(e) {
  const m = String(e.message || '');
  if (/UNIQUE constraint failed/.test(m)) return 'Ta vrednost že obstaja';
  if (/FOREIGN KEY constraint failed/.test(m)) return 'Neznana vrednost (npr. profesor ni na seznamu Profesorji)';
  if (/CHECK constraint failed|NOT NULL constraint failed/.test(m)) return 'Neveljavna vrednost';
  return null;
}

// ---------- routes ----------
const routes = [];
const route = (method, pattern, handler, opts = {}) => {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, handler, raw: !!opts.raw });
};

// Lists for dropdowns
route('GET', '/api/meta', async () => ({
  days: await q('SELECT id, label FROM day ORDER BY sort_order, id'),
  teachers: (await q('SELECT name FROM teacher ORDER BY name')).map(r => r.name),
  stanja: (await q('SELECT label FROM stanje ORDER BY sort_order, label')).map(r => r.label),
  students: (await q('SELECT name FROM student ORDER BY name')).map(r => r.name),
  settings: settings(),
  periods: settings().max_periods,
}));

route('PATCH', '/api/settings', async (_, body) => {
  const cur = settings();
  for (const [key, raw] of Object.entries(body)) {
    const def = SETTINGS[key];
    if (!def) throw new HttpError(400, `Neznana nastavitev: ${key}`);
    const v = intOrNull(raw);
    if (v === null || v < def.min || v > def.max) throw new HttpError(400, `${def.label}: vrednost mora biti med ${def.min} in ${def.max}`);
    // don't allow a limit below what is already used
    if (key === 'max_periods') {
      const r = q('SELECT class_code, period FROM slot_option WHERE period > $1 ORDER BY period DESC LIMIT 1', [v])[0];
      if (r) throw new HttpError(400, `Oddelek ${r.class_code} ima termin v ${r.period}. uri — najprej ga spremeni`);
    }
    if (key === 'max_alternatives') {
      const r = q(`SELECT class_code AS code, option_no AS n FROM slot_option WHERE option_no > $1
                   AND (day_id IS NOT NULL OR period IS NOT NULL OR room IS NOT NULL OR subject IS NOT NULL OR teacher IS NOT NULL)
                   UNION ALL SELECT code, chosen_option FROM class WHERE chosen_option > $1 ORDER BY 2 DESC LIMIT 1`, [v])[0];
      if (r) throw new HttpError(400, `Oddelek ${r.code} uporablja alternativo ${r.n} — najprej jo izprazni`);
      q('DELETE FROM slot_option WHERE option_no > $1', [v]);
    }
    if (key === 'max_presenters') {
      const r = q('SELECT class_code, count(*) AS n FROM presenter GROUP BY class_code HAVING count(*) > $1 ORDER BY n DESC LIMIT 1', [v])[0];
      if (r) throw new HttpError(400, `Oddelek ${r.class_code} ima ${r.n} predavateljev — najprej jih odstrani`);
    }
    q('INSERT INTO setting(key, value) VALUES ($1, $2) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, String(v)]);
    cur[key] = v;
  }
  return cur;
});

// Classes with options + presenters + computed status (editstanje + editdijaki sheets)
route('GET', '/api/classes', async () => {
  const classes = await q('SELECT * FROM v_class ORDER BY sort_order, code');
  const options = await q('SELECT * FROM slot_option ORDER BY class_code, option_no');
  const presenters = await q('SELECT * FROM v_presenter ORDER BY class_code, position, id');
  for (const c of classes) {
    c.options = Array.from({ length: settings().max_alternatives + 1 }, (_, n) => n).map(n => options.find(o => o.class_code === c.code && o.option_no === n) || { option_no: n });
    c.presenters = presenters.filter(p => p.class_code === c.code);
  }
  return classes;
});

route('POST', '/api/classes', async (_, body) => {
  const code = empty(body.code);
  if (!code) throw new HttpError(400, 'Manjka oddelek');
  return (await q(`INSERT INTO class(code, sort_order, stanje)
    VALUES ($1, (SELECT COALESCE(MAX(sort_order),0)+1 FROM class), (SELECT label FROM stanje ORDER BY sort_order LIMIT 1)) RETURNING *`, [code]))[0];
});

// Add many classes at once (generator in Nastavitve → Oddelki); existing codes are skipped.
route('POST', '/api/classes/bulk', async (_, body) => {
  const codes = [...new Set((Array.isArray(body.codes) ? body.codes : []).map(empty).filter(Boolean))];
  if (!codes.length) throw new HttpError(400, 'Ni oddelkov za dodajanje');
  if (codes.length > 1000) throw new HttpError(400, 'Preveč oddelkov naenkrat (največ 1000)');
  const created = [], existing = [];
  tx(() => {
    for (const code of codes) {
      const r = q(`INSERT INTO class(code, sort_order, stanje)
        VALUES ($1, (SELECT COALESCE(MAX(sort_order),0)+1 FROM class), (SELECT label FROM stanje ORDER BY sort_order LIMIT 1))
        ON CONFLICT DO NOTHING RETURNING code`, [code]);
      (r.length ? created : existing).push(code);
    }
  });
  return { created, existing };
});

route('PATCH', '/api/classes/:code', async ({ code }, body) => {
  if ('chosen_option' in body) {
    const n = intOrNull(body.chosen_option);
    if (n !== null && (n < 0 || n > settings().max_alternatives)) throw new HttpError(400, `Opcija mora biti med 0 in ${settings().max_alternatives}`);
  }
  const [sql, params] = buildUpdate('class', body,
    { code: v => { const s = empty(v); if (!s) throw new HttpError(400, 'Manjka oddelek'); return s; },
      stanje: empty, chosen_option: intOrNull, jaka_lahko: v => !!v },
    'code = $1', [code]);
  const rows = await q(sql, params);
  if (!rows.length) throw new HttpError(404, 'Oddelek ne obstaja');
  return rows[0];
});

route('DELETE', '/api/classes/:code', async ({ code }) => { await q('DELETE FROM class WHERE code = $1', [code]); return { ok: true }; });

route('PUT', '/api/classes/:code/options/:n', async ({ code, n }, body) => {
  const no = intOrNull(n);
  const { max_alternatives, max_periods } = settings();
  if (no === null || no < 0 || no > max_alternatives) throw new HttpError(400, `Opcija mora biti med 0 in ${max_alternatives}`);
  const fields = { day_id: intOrNull, period: intOrNull, room: empty, subject: empty, teacher: empty };
  const vals = Object.keys(fields).map(k => fields[k](body[k]));
  if (vals[1] !== null && (vals[1] < 0 || vals[1] > max_periods)) throw new HttpError(400, `Ura mora biti med 0 in ${max_periods}`);
  return (await q(`INSERT INTO slot_option(class_code, option_no, day_id, period, room, subject, teacher)
    VALUES ($1,$2,$3,$4,$5,$6,$7)
    ON CONFLICT (class_code, option_no) DO UPDATE SET day_id=$3, period=$4, room=$5, subject=$6, teacher=$7
    RETURNING *`, [code, no, ...vals]))[0];
});

// Presenters (class/razrednik/subject/teacher come from the student's data — see v_presenter)
// Jaka / Opravičilo now live on the student's timetable hour (student_lesson), not on the presenter.
const presenterFields = { student_name: empty, position: intOrNull };
route('POST', '/api/presenters', async (_, body) => {
  const cls = empty(body.class_code);
  if (!cls) throw new HttpError(400, 'Manjka oddelek');
  const max = settings().max_presenters;
  if (q('SELECT count(*) AS n FROM presenter WHERE class_code = $1', [cls])[0].n >= max)
    throw new HttpError(400, `Oddelek ima že največ predavateljev (${max}) — mejo spremeniš v Nastavitvah`);
  return (await q(`INSERT INTO presenter(class_code, position, student_name)
    VALUES ($1, (SELECT COALESCE(MAX(position),0)+1 FROM presenter WHERE class_code=$1), $2) RETURNING *`,
    [cls, empty(body.student_name)]))[0];
});
route('PATCH', '/api/presenters/:id', async ({ id }, body) => {
  const [sql, params] = buildUpdate('presenter', body, presenterFields, 'id = $1', [intOrNull(id)]);
  const rows = await q(sql, params);
  if (!rows.length) throw new HttpError(404, 'Predavatelj ne obstaja');
  return rows[0];
});
route('DELETE', '/api/presenters/:id', async ({ id }) => { await q('DELETE FROM presenter WHERE id = $1', [intOrNull(id)]); return { ok: true }; });

// Students (Nastavitve → Dijaki): who can present, their class, razrednik and timetable
const required = label => v => { const s = empty(v); if (!s) throw new HttpError(400, `Manjka ${label}`); return s; };
route('GET', '/api/students', async () =>
  q(`SELECT s.*, (SELECT count(*) FROM student_lesson l WHERE l.student_name = s.name) AS n_lessons,
            (SELECT count(*) FROM student_lesson l WHERE l.student_name = s.name AND l.alternatives IS NOT NULL AND l.teacher IS NULL) AS n_unpicked,
            (SELECT count(*) FROM presenter p WHERE p.student_name = s.name) AS n_presentations
     FROM student s ORDER BY s.student_class IS NULL, s.student_class, s.name`));
route('POST', '/api/students', async (_, body) =>
  (await q('INSERT INTO student(name, student_class, razrednik) VALUES ($1,$2,$3) RETURNING *',
    [required('ime')(body.name), empty(body.student_class), empty(body.razrednik)]))[0]);
route('PATCH', '/api/students/:name', async ({ name }, body) => {
  const [sql, params] = buildUpdate('student', body,
    { name: required('ime'), student_class: empty, razrednik: empty, all_excused: v => (v ? 1 : 0) }, 'name = $1', [name]);
  const rows = await q(sql, params);
  if (!rows.length) throw new HttpError(404, 'Dijak ne obstaja');
  return rows[0];
});
route('DELETE', '/api/students/:name', async ({ name }) => { await q('DELETE FROM student WHERE name=$1', [name]); return { ok: true }; });

const parseAlts = r => ({ ...r, alternatives: r.alternatives ? JSON.parse(r.alternatives) : null });
route('GET', '/api/students/:name/lessons', async ({ name }) =>
  q('SELECT day_id, period, subject, teacher, alternatives, jaka, opravicilo FROM student_lesson WHERE student_name = $1', [name]).map(parseAlts));
// Set one timetable cell; empty subject + teacher removes it.
route('PUT', '/api/students/:name/lessons', async ({ name }, body) => {
  const day = intOrNull(body.day_id), period = intOrNull(body.period);
  if (day === null || period === null) throw new HttpError(400, 'Manjka dan ali ura');
  const subject = empty(body.subject), teacher = empty(body.teacher);
  q(`INSERT INTO student_lesson(student_name, day_id, period, subject, teacher) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (student_name, day_id, period) DO UPDATE SET subject=$4, teacher=$5`, [name, day, period, subject, teacher]);
  dropEmptyLesson(name, day, period);
  return { ok: true };
});
// Remove a timetable row that no longer holds anything
function dropEmptyLesson(name, day, period) {
  q(`DELETE FROM student_lesson WHERE student_name=$1 AND day_id=$2 AND period=$3
     AND subject IS NULL AND teacher IS NULL AND alternatives IS NULL AND jaka IS NULL AND opravicilo IS NULL`, [name, day, period]);
}
// Set Jaka / Opravičilo of one timetable hour
route('PUT', '/api/students/:name/lessons/flags', async ({ name }, body) => {
  const day = intOrNull(body.day_id), period = intOrNull(body.period);
  if (day === null || period === null) throw new HttpError(400, 'Manjka dan ali ura');
  const jaka = flag(body.jaka), oprav = body.opravicilo === true || String(body.opravicilo) === '1' ? 1 : null;
  q(`INSERT INTO student_lesson(student_name, day_id, period, jaka, opravicilo) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (student_name, day_id, period) DO UPDATE SET jaka=$4, opravicilo=$5`, [name, day, period, jaka, oprav]);
  dropEmptyLesson(name, day, period);
  return { ok: true };
});
// Jaka / Opravičilo are the student's own — keep them when the lessons are replaced (import, copy)
const saveFlags = (name) => q('SELECT day_id, period, jaka, opravicilo FROM student_lesson WHERE student_name=$1 AND (jaka IS NOT NULL OR opravicilo IS NOT NULL)', [name]);
function restoreFlags(name, flags) {
  for (const f of flags) q(`INSERT INTO student_lesson(student_name, day_id, period, jaka, opravicilo) VALUES ($1,$2,$3,$4,$5)
    ON CONFLICT (student_name, day_id, period) DO UPDATE SET jaka=$4, opravicilo=$5`, [name, f.day_id, f.period, f.jaka, f.opravicilo]);
}
// Replace a student's timetable with a copy of another student's (same class = same timetable).
route('POST', '/api/students/:name/copy-lessons', async ({ name }, body) => {
  const from = required('dijak')(body.from);
  tx(() => {
    const flags = saveFlags(name);
    q('DELETE FROM student_lesson WHERE student_name=$1', [name]);
    q(`INSERT INTO student_lesson(student_name, day_id, period, subject, teacher, alternatives)
       SELECT $1, day_id, period, subject, teacher, alternatives FROM student_lesson WHERE student_name=$2
         AND (subject IS NOT NULL OR teacher IS NOT NULL OR alternatives IS NOT NULL)`, [name, from]);
    restoreFlags(name, flags);
  });
  return { ok: true };
});

// Teachers (sheet Profesorji)
route('POST', '/api/teachers', async (_, body) => {
  const name = empty(body.name); if (!name) throw new HttpError(400, 'Manjka ime');
  return (await q('INSERT INTO teacher(name) VALUES ($1) RETURNING *', [name]))[0];
});
route('PATCH', '/api/teachers/:name', async ({ name }, body) => {
  const nn = empty(body.name); if (!nn) throw new HttpError(400, 'Manjka ime');
  return (await q('UPDATE teacher SET name=$2 WHERE name=$1 RETURNING *', [name, nn]))[0];
});
route('DELETE', '/api/teachers/:name', async ({ name }) => { await q('DELETE FROM teacher WHERE name=$1', [name]); return { ok: true }; });

// Days (header of sheet Urnik)
route('POST', '/api/days', async (_, body) => {
  const label = empty(body.label); if (!label) throw new HttpError(400, 'Manjka dan');
  return (await q('INSERT INTO day(label, sort_order) VALUES ($1, (SELECT COALESCE(MAX(sort_order),0)+1 FROM day)) RETURNING *', [label]))[0];
});
route('PATCH', '/api/days/:id', async ({ id }, body) => {
  const [sql, params] = buildUpdate('day', body, { label: v => { const s = empty(v); if (!s) throw new HttpError(400, 'Manjka dan'); return s; }, sort_order: intOrNull }, 'id = $1', [intOrNull(id)]);
  return (await q(sql, params))[0];
});
route('DELETE', '/api/days/:id', async ({ id }) => { await q('DELETE FROM day WHERE id=$1', [intOrNull(id)]); return { ok: true }; });

// Stanja (dropdown values)
route('POST', '/api/stanja', async (_, body) => {
  const label = empty(body.label); if (!label) throw new HttpError(400, 'Manjka stanje');
  return (await q('INSERT INTO stanje(label, sort_order) VALUES ($1, (SELECT COALESCE(MAX(sort_order),0)+1 FROM stanje)) RETURNING *', [label]))[0];
});
route('DELETE', '/api/stanja/:label', async ({ label }) => { await q('DELETE FROM stanje WHERE label=$1', [label]); return { ok: true }; });

// ---- Timetable import from v.sync.si ----

// Pick the student's lesson among parallel group lessons using their remembered group choices.
function resolveGroup(options, groups) {
  if (options.length === 1) return { subject: options[0].subject, teacher: options[0].teacher, alternatives: null };
  const picked = options.filter(o => groups.some(g => g.subject === o.subject && (g.teacher === '' || g.teacher === o.teacher)));
  const alts = options.map(o => ({ subject: o.subject, teacher: o.teacher, room: o.room }));
  if (picked.length === 1) return { subject: picked[0].subject, teacher: picked[0].teacher, alternatives: alts };
  return { subject: options.map(o => o.subject).join(' / '), teacher: null, alternatives: alts };
}

async function importStudent(name) {
  const st = (await q('SELECT * FROM student WHERE name = $1', [name]))[0];
  if (!st) throw new HttpError(404, 'Dijak ne obstaja');
  if (!st.student_class) throw new HttpError(400, `Dijak ${name} nima vpisanega oddelka`);
  const days = await q('SELECT id, label FROM day');
  const teachers = (await q('SELECT name FROM teacher')).map(r => r.name);
  let result;
  try { result = await classLessons(st.student_class, days, teachers); }
  catch (e) { throw new HttpError(502, e.message); }
  const groups = await q('SELECT subject, teacher FROM student_group WHERE student_name = $1', [name]);

  const addedTeachers = new Set();
  let ambiguous = 0;
  tx(() => {
    // Teachers missing from our list are added under the API's short name (rename them later in Nastavitve).
    for (const l of result.lessons) for (const o of l.options) {
      if (!o.teacher && /[a-zA-Z]/.test(o.apiTeacher)) {
        if (q('INSERT INTO teacher(name) VALUES ($1) ON CONFLICT DO NOTHING RETURNING name', [o.apiTeacher]).length) addedTeachers.add(o.apiTeacher);
        o.teacher = o.apiTeacher;
      }
    }
    const importedDays = days.filter(d => !result.unknownDays.includes(d.label)).map(d => d.id);
    const flags = saveFlags(name);
    q('DELETE FROM student_lesson WHERE student_name = $1 AND day_id IN (SELECT value FROM json_each($2))', [name, JSON.stringify(importedDays)]);
    for (const l of result.lessons) {
      const r = resolveGroup(l.options, groups);
      if (r.alternatives && !r.teacher) ambiguous++;
      q(`INSERT INTO student_lesson(student_name, day_id, period, subject, teacher, alternatives)
         VALUES ($1,$2,$3,$4,$5,$6)`, [name, l.day_id, l.period, r.subject, r.teacher, r.alternatives && JSON.stringify(r.alternatives)]);
    }
    restoreFlags(name, flags);
    q("UPDATE student SET imported_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE name = $1", [name]);
  });
  return { name, lessons: result.lessons.length, days: new Set(result.lessons.map(l => l.day_id)).size, ambiguous,
    addedTeachers: [...addedTeachers], unknownDays: result.unknownDays };
}

route('POST', '/api/students/:name/import', async ({ name }) => importStudent(name));

route('POST', '/api/students-import-all', async () => {
  const names = (await q('SELECT name FROM student WHERE student_class IS NOT NULL ORDER BY name')).map(r => r.name);
  const results = [];
  for (const n of names) {
    try { results.push(await importStudent(n)); }
    catch (e) { results.push({ name: n, error: e.message }); }
  }
  return results;
});

// The student picks their group in one parallel-lesson slot; the choice applies to every slot with that option.
route('POST', '/api/students/:name/groups', async ({ name }, body) => {
  const day = intOrNull(body.day_id), period = intOrNull(body.period), idx = intOrNull(body.index);
  const lesson = q('SELECT alternatives FROM student_lesson WHERE student_name=$1 AND day_id=$2 AND period=$3', [name, day, period]).map(parseAlts)[0];
  const alts = lesson?.alternatives;
  if (!alts || idx === null || !alts[idx]) throw new HttpError(400, 'Ni takšne skupine');
  const chosen = alts[idx];
  const sameSubject = alts.filter(a => a.subject === chosen.subject).length > 1;
  tx(() => {
    // forget earlier choices among this slot's options, then remember the new one
    for (const a of alts) q('DELETE FROM student_group WHERE student_name=$1 AND subject=$2', [name, a.subject]);
    q('INSERT INTO student_group VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [name, chosen.subject, sameSubject ? chosen.teacher || '' : '']);
    // re-resolve every group slot of this student
    const groups = q('SELECT subject, teacher FROM student_group WHERE student_name = $1', [name]);
    const rows = q('SELECT day_id, period, alternatives FROM student_lesson WHERE student_name=$1 AND alternatives IS NOT NULL', [name]).map(parseAlts);
    for (const r of rows) {
      const res = resolveGroup(r.alternatives, groups);
      q('UPDATE student_lesson SET subject=$4, teacher=$5 WHERE student_name=$1 AND day_id=$2 AND period=$3',
        [name, r.day_id, r.period, res.subject, res.teacher]);
    }
  });
  return { ok: true };
});

// ---- Database export / import (Nastavitve → Baza podatkov) ----
const MAIN_TABLES = ['class', 'slot_option', 'teacher', 'day', 'stanje', 'student', 'student_lesson', 'student_group', 'presenter'];

// Consistent snapshot of the live database as a single file
function snapshot(file) { rmSync(file, { force: true }); db.exec(`VACUUM INTO ${sqlPath(file)}`); }

route('GET', '/api/db/export', async () => {
  const tmp = DB_PATH + '.export-tmp';
  snapshot(tmp);
  try { return new FileResponse(readFileSync(tmp), `predstavitve-${stamp()}.db`); }
  finally { rmSync(tmp, { force: true }); }
});

// Replace the whole database with an uploaded .db file (a copy from "Prenesi kopijo baze").
// The current database is saved to data/backups/ first.
route('POST', '/api/db/import', async (_, body) => {
  if (body.length < 100 || body.subarray(0, 16).toString('latin1') !== 'SQLite format 3\0')
    throw new HttpError(400, 'To ni SQLite baza (.db)');
  const tmp = DB_PATH + '.import-tmp';
  for (const f of [tmp, tmp + '-wal', tmp + '-shm']) rmSync(f, { force: true });
  writeFileSync(tmp, body);
  const counts = {};
  try {
    const up = new DatabaseSync(tmp);
    try {
      if (up.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new HttpError(400, 'Baza je poškodovana');
      // must be a database of this app (any version), then bring it up to date
      const core = ['teacher', 'day', 'stanje', 'class', 'slot_option', 'student', 'student_lesson', 'presenter'];
      const haveTables = new Set(up.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(r => r.name));
      const missingCore = core.filter(t => !haveTables.has(t));
      if (missingCore.length) throw new HttpError(400, `To ni baza te aplikacije — manjka: ${missingCore.join(', ')}`);
      migrate(up);
      // every table/column of our schema must be there
      const ref = new DatabaseSync(':memory:');
      ref.exec(SCHEMA_SQL);
      const missing = [];
      for (const { name } of ref.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()) {
        const have = new Set(up.prepare(`PRAGMA table_info(${name})`).all().map(c => c.name));
        if (!have.size) { missing.push(name); continue; }
        for (const c of ref.prepare(`PRAGMA table_info(${name})`).all()) if (!have.has(c.name)) missing.push(`${name}.${c.name}`);
      }
      ref.close();
      if (missing.length) throw new HttpError(400, `To ni baza te aplikacije — manjka: ${missing.slice(0, 8).join(', ')}${missing.length > 8 ? ' …' : ''}`);
      const fk = up.prepare('PRAGMA foreign_key_check').all();
      if (fk.length) throw new HttpError(400, `Baza ima ${fk.length} pokvarjenih povezav med tabelami`);
      // always use this version's views (status logic etc.)
      for (const v of up.prepare("SELECT name FROM sqlite_master WHERE type = 'view'").all()) up.exec(`DROP VIEW "${v.name}"`);
      up.exec(VIEWS_SQL);
      up.exec('PRAGMA journal_mode = DELETE');
      for (const t of MAIN_TABLES) counts[t] = up.prepare(`SELECT count(*) AS n FROM ${t}`).get().n;
    } finally { up.close(); }
  } catch (e) {
    rmSync(tmp, { force: true });
    if (e.status) throw e;
    throw new HttpError(400, 'Baze ni mogoče prebrati: ' + e.message);
  }
  // keep the current database, then swap the files
  mkdirSync(BACKUP_DIR, { recursive: true });
  const backup = path.join(BACKUP_DIR, `predstavitve-pred-uvozom-${stamp()}.db`);
  snapshot(backup);
  db.close();
  try {
    for (const f of [DB_PATH + '-wal', DB_PATH + '-shm']) rmSync(f, { force: true });
    renameSync(tmp, DB_PATH);
  } finally { openDb(); }   // reopen even if the swap failed, so the app keeps working
  return { ok: true, counts, backup: path.relative(__dirname, backup) };
}, { raw: true });

// ---- Read-only report sheets ----

// Sheet "Urnik": which class presents when
route('GET', '/api/schedule', async () =>
  q(`SELECT code, day_id, period, room, teacher, status, n_presenters
     FROM v_class WHERE day_id IS NOT NULL AND period IS NOT NULL ORDER BY sort_order`));

// Sheet "UrnikDijaka": one student's presentations
route('GET', '/api/student-schedule', async (_, __, sp) =>
  q(`SELECT class_code, day_id, period, room, profesor, jaka, n_presenters, status
     FROM v_presenter
     WHERE name = $1 AND day_id IS NOT NULL AND period IS NOT NULL
       AND ($2 = 'Da' OR jaka = 1)
     ORDER BY day_sort, period`, [sp.get('name') || '', sp.get('vsi') || 'Da']));

// Sheet "UrnikOpravičevanje": students a teacher must excuse
route('GET', '/api/excuses', async (_, __, sp) => {
  const asProf = (sp.get('who') || 'Profesor') === 'Profesor';
  const col = asProf ? 'profesor' : 'razrednik', other = asProf ? 'razrednik' : 'profesor';
  return q(`SELECT name, student_class, day_label, period, subject_at_hour, ${other} AS other_teacher,
                   CASE WHEN n_presenters > 2 THEN 1 WHEN n_presenters = 2 THEN 2 ELSE 3 END AS priority,
                   class_code, n_presenters, status
            FROM v_presenter
            WHERE ${col} = $1
              AND subject_at_hour IS NOT '/'
              AND ($2 = 'Da' OR jaka = 1)
              AND profesor IS NOT class_teacher
            ORDER BY day_sort, period, name`, [sp.get('teacher') || '', sp.get('vsi') || 'Da']);
});

// Sheet "UrnikProfesorja": presentations held in a teacher's lessons
route('GET', '/api/teacher-schedule', async (_, __, sp) =>
  q(`SELECT code, day_label, period, room, subject, stanje, status
     FROM v_class WHERE teacher = $1 ORDER BY day_sort, period`, [sp.get('teacher') || '']));

// Sheet "ProfesorjiZaTepst": teachers to chase for an excuse
route('GET', '/api/teachers-to-nag', async () =>
  q(`SELECT profesor, group_concat(name || ' (' || class_code || ', ' || COALESCE(day_label,'?') || ' ' || COALESCE(CAST(period AS TEXT),'?') || '. ura)', '; ' ORDER BY day_sort, period) AS students
     FROM v_presenter
     WHERE jaka = 1 AND opravicilo IS NOT 1 AND profesor IS NOT NULL
     GROUP BY profesor ORDER BY profesor`));

// ---------- static files ----------
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.ico': 'image/x-icon' };
async function serveStatic(res, pathname) {
  const pub = path.join(__dirname, 'public');
  const file = path.normalize(path.join(pub, pathname === '/' ? 'index.html' : pathname));
  if (!file.startsWith(pub + path.sep)) { res.writeHead(403).end(); return; }
  try {
    const data = await fs.readFile(file);
    res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' }).end(data);
  } catch { res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found'); }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (!url.pathname.startsWith('/api/')) return serveStatic(res, url.pathname);
  try {
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = url.pathname.match(r.re);
      if (!m) continue;
      const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
      const body = r.raw ? await readRaw(req, 200 * 1024 * 1024)
        : ['POST', 'PUT', 'PATCH'].includes(req.method) ? await readBody(req) : {};
      const result = await r.handler(params, body, url.searchParams);
      if (result instanceof FileResponse) {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': result.buffer.length,
          'Content-Disposition': `attachment; filename="${result.filename}"` }).end(result.buffer);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(result));
      return;
    }
    throw new HttpError(404, 'Ni takšne poti');
  } catch (e) {
    const known = !e.status && dbError(e);
    const status = e.status || (known ? 400 : 500);
    const msg = e.status ? e.message : known || 'Napaka na strežniku';
    if (status === 500) console.error(e);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: msg }));
  }
});

server.listen(PORT, () => console.log(`Predstavitve: http://localhost:${PORT}`));

// Clean shutdown (docker stop / Ctrl+C): stop accepting requests and close the database
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => {
  server.close();
  try { db.close(); } catch { /* already closed */ }
  process.exit(0);
});
