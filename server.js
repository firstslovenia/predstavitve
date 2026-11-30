// Predstavitve po razredih — plain Node http server + SQLite (built into Node, no dependencies)
import http from 'node:http';
import fs from 'node:fs/promises';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { classLessons, labelToIso, periodTimes } from './eatt.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'predstavitve.db');

// ---------- database ----------
const SCHEMA_SQL = readFileSync(path.join(__dirname, 'db', 'schema.sql'), 'utf8');
const SCHEMA_VERSION = Number(SCHEMA_SQL.match(/PRAGMA user_version = (\d+)/)[1]);
const VIEWS_SQL = SCHEMA_SQL.slice(SCHEMA_SQL.indexOf('-- ==== VIEWS ===='));   // the CREATE VIEW part
const DATA_DIR = path.dirname(DB_PATH);
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const ROUNDS_FILE = path.join(DATA_DIR, 'rounds.json');   // list of rounds: [{ id, name, file, created_at }]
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
      conn.exec(`DELETE FROM "${t}"`);   // the schema's default rows (settings, period times) give way to the old data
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
    // v2 → v3: group choices are per hour; an hour where a group was already picked counts as chosen by hand
    if (oldTables.includes('student_lesson') && !cols('old__student_lesson').includes('manual')) {
      conn.exec('UPDATE student_lesson SET manual = 1 WHERE alternatives IS NOT NULL AND teacher IS NOT NULL');
    }
    // v3 → v4: stanja get a colour and a "potrjeno" flag
    if (oldTables.includes('stanje') && !cols('old__stanje').includes('color')) stanjeDefaults(conn);
    // v4 → v5: a stanje can mean "opravljeno"; period times start from the school's bell times (schema defaults)
    else if (oldTables.includes('stanje') && !cols('old__stanje').includes('done')) doneDefaults(conn);
    // v5 → v6: "vse ure opravičene" is gone — the hours of that student's presentations become excused instead
    if (oldTables.includes('student') && cols('old__student').includes('all_excused')) {
      conn.exec(`INSERT INTO student_lesson(student_name, day_id, period, opravicilo)
        SELECT p.student_name, v.day_id, v.period, 1
        FROM presenter p JOIN v_class_slot v ON v.code = p.class_code JOIN old__student s ON s.name = p.student_name
        WHERE s.all_excused = 1 AND v.day_id IS NOT NULL AND v.period IS NOT NULL
        ON CONFLICT(student_name, day_id, period) DO UPDATE SET opravicilo = 1`);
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
// Default stanja with their colour and whether they mean "potrjeno" (confirmed)
const DEFAULT_STANJA = [
  ['nismo pisal prof.', '#f4cccc', 0, 0],
  ['pisal prof', '#fff2cc', 0, 0],
  ['dobil dovoljenje', '#b7e1cd', 1, 0],
  ['nismo dobil dovoljenja', '#e06666', 0, 0],
  ['opravili predstavitev', '#a4c2f4', 1, 1],
  ['pišejo test tist teden, probi najdit alternativo če se da', '#f9cb9c', 0, 0],
];
// Give the default stanja their colour / confirmed / done flags (only where no colour is set yet)
function stanjeDefaults(conn) {
  const up = conn.prepare('UPDATE stanje SET color = ?, confirmed = ?, done = ? WHERE label = ? AND color IS NULL');
  for (const [label, color, confirmed, done] of DEFAULT_STANJA) up.run(color, confirmed, done, label);
}
const doneDefaults = conn => {
  const up = conn.prepare('UPDATE stanje SET done = 1 WHERE label = ?');
  for (const [label, , , done] of DEFAULT_STANJA) if (done) up.run(label);
};

// Open one round's database file: create it (schema + optional seed) or bring it up to the current schema.
function openDbFile(file) {
  const isNew = !existsSync(file);
  const conn = new DatabaseSync(file);
  conn.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
  if (isNew || !conn.prepare("SELECT 1 FROM sqlite_master WHERE name = 'teacher'").get()) {
    conn.exec(SCHEMA_SQL);
    // db/seed.sql (school data from the spreadsheet) is optional and not in git
    const seed = path.join(__dirname, 'db', 'seed.sql');
    if (existsSync(seed)) {
      conn.exec(readFileSync(seed, 'utf8'));
      stanjeDefaults(conn);
      console.log('Nova baza ustvarjena iz db/schema.sql + db/seed.sql:', file);
    } else {
      const ins = conn.prepare('INSERT INTO stanje(label, sort_order, color, confirmed, done) VALUES (?, ?, ?, ?, ?)');
      DEFAULT_STANJA.forEach(([label, color, confirmed, done], i) => ins.run(label, i, color, confirmed, done));
      console.log('Nova prazna baza (ni db/seed.sql) — podatke dodaj v Nastavitvah ali uvozi .db datoteko:', file);
    }
  } else if (conn.prepare('PRAGMA user_version').get().user_version < SCHEMA_VERSION) {
    mkdirSync(BACKUP_DIR, { recursive: true });
    const backup = path.join(BACKUP_DIR, `${path.basename(file, '.db')}-pred-migracijo-${stamp()}.db`);
    conn.exec(`VACUUM INTO ${sqlPath(backup)}`);
    migrate(conn);
    console.log(`Baza ${path.basename(file)} posodobljena na verzijo ${SCHEMA_VERSION} (kopija prej: ${path.relative(__dirname, backup)})`);
  }
  return conn;
}

// ---------- rounds (runde predstavitev) ----------
// Every round is its own database file in DATA_DIR; rounds.json lists them. The first one is DB_PATH.
// Each request works on one round: the X-Round header (or ?round=), default the newest round.
let rounds = [];
const conns = new Map();   // round id → open connection
function saveRounds() {
  writeFileSync(ROUNDS_FILE + '.tmp', JSON.stringify(rounds, null, 2));
  renameSync(ROUNDS_FILE + '.tmp', ROUNDS_FILE);
}
if (existsSync(ROUNDS_FILE)) rounds = JSON.parse(readFileSync(ROUNDS_FILE, 'utf8'));
if (!rounds.length) { rounds = [{ id: 1, name: 'Runda 1', file: path.basename(DB_PATH), created_at: new Date().toISOString() }]; saveRounds(); }
for (const r of rounds) conns.set(r.id, openDbFile(path.join(DATA_DIR, r.file)));
// Every round's database knows which round it is (round_info), so an import from another round can be noticed
function stampRound(conn, r, newUid = false) {
  if (!r.uid || newUid) { r.uid = randomUUID(); saveRounds(); }
  conn.prepare(`INSERT INTO round_info(id, uid, name) VALUES (1, ?, ?)
    ON CONFLICT(id) DO UPDATE SET uid = excluded.uid, name = excluded.name`).run(r.uid, r.name);
}
for (const r of rounds) stampRound(conns.get(r.id), r);

const als = new AsyncLocalStorage();
const newestRound = () => rounds.reduce((a, b) => (b.id > a.id ? b : a));
const roundFor = id => rounds.find(r => r.id === Number(id)) || newestRound();
const curRound = () => als.getStore() || newestRound();
const db = () => conns.get(curRound().id);
const roundFile = r => path.join(DATA_DIR, r.file);
const slug = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'runda';

// Settings (Nastavitve → Omejitve)
const SETTINGS = {
  max_periods:      { label: 'Največ ur na dan', min: 1, max: 20 },
  max_alternatives: { label: 'Največ alternativ', min: 0, max: 10 },
  max_presenters:   { label: 'Največ predavateljev', min: 1, max: 20 },
};
function settings() {
  const out = {};
  for (const r of db().prepare('SELECT key, value FROM setting').all()) if (r.key in SETTINGS) out[r.key] = Number(r.value);
  return out;
}

// q(sql, params) → rows. Queries use $1, $2 … placeholders (turned into SQLite's ?1, ?2 …).
const toSqlite = v => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v);
function q(sql, params = []) {
  return db().prepare(sql.replace(/\$(\d+)/g, '?$1')).all(...params.map(toSqlite)).map(r => ({ ...r }));
}
// Run fn inside a transaction (fn must be synchronous).
function tx(fn) {
  const conn = db();
  conn.exec('BEGIN');
  try { const r = fn(); conn.exec('COMMIT'); return r; }
  catch (e) { conn.exec('ROLLBACK'); throw e; }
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
  round: { id: curRound().id, name: curRound().name },
  rounds: rounds.map(({ id, name }) => ({ id, name })),
  days: await q('SELECT id, label FROM day ORDER BY sort_order, id'),
  teachers: (await q('SELECT name FROM teacher ORDER BY name')).map(r => r.name),
  stanja: (await q('SELECT label FROM stanje ORDER BY sort_order, label')).map(r => r.label),
  stanja_info: await q('SELECT label, color, confirmed, done FROM stanje ORDER BY sort_order, label'),
  period_times: q('SELECT period, start_time, end_time FROM period_time ORDER BY period'),
  n_passed: passedSlots().filter(c => !c.done).length,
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
      stanje: empty, chosen_option: intOrNull },
    'code = $1', [code]);
  const rows = await q(sql, params);
  if (!rows.length) throw new HttpError(404, 'Oddelek ne obstaja');
  return { ...rows[0], willing: 'chosen_option' in body ? addWilling({ classCode: rows[0].code }) : undefined };
});

route('DELETE', '/api/classes/:code', async ({ code }) => { await q('DELETE FROM class WHERE code = $1', [code]); return { ok: true }; });

route('PUT', '/api/classes/:code/options/:n', async ({ code, n }, body) => {
  const no = intOrNull(n);
  const { max_alternatives, max_periods } = settings();
  if (no === null || no < 0 || no > max_alternatives) throw new HttpError(400, `Opcija mora biti med 0 in ${max_alternatives}`);
  const fields = { day_id: intOrNull, period: intOrNull, room: empty, subject: empty, teacher: empty };
  const vals = Object.keys(fields).map(k => fields[k](body[k]));
  if (vals[1] !== null && (vals[1] < 0 || vals[1] > max_periods)) throw new HttpError(400, `Ura mora biti med 0 in ${max_periods}`);
  const row = (await q(`INSERT INTO slot_option(class_code, option_no, day_id, period, room, subject, teacher)
    VALUES ($1,$2,$3,$4,$5,$6,$7)
    ON CONFLICT (class_code, option_no) DO UPDATE SET day_id=$3, period=$4, room=$5, subject=$6, teacher=$7
    RETURNING *`, [code, no, ...vals]))[0];
  return { ...row, willing: addWilling({ classCode: code }) };
});

// Fill room / subject / teacher of a slot from the class's own timetable on v.sync.si (day + period must be set)
route('POST', '/api/classes/:code/options/:n/fill', async ({ code, n }) => {
  const o = q('SELECT * FROM slot_option WHERE class_code=$1 AND option_no=$2', [code, intOrNull(n)])[0];
  if (!o || o.day_id === null || o.period === null) throw new HttpError(400, 'Najprej izberi dan in uro');
  const day = q('SELECT id, label FROM day WHERE id=$1', [o.day_id]);
  let result;
  try { result = await classLessons(code, day, q('SELECT name FROM teacher').map(r => r.name)); }
  catch (e) { throw new HttpError(502, e.message); }
  if (result.unknownDays.length) throw new HttpError(400, `Dan "${day[0].label}" nima datuma, ki bi ga našel na v.sync.si`);
  const opts = result.lessons.find(l => l.period === o.period)?.options || [];
  const addedTeachers = [];
  for (const x of opts) if (!x.teacher && /[a-zA-Z]/.test(x.apiTeacher)) {   // same as the student import
    if (q('INSERT INTO teacher(name) VALUES ($1) ON CONFLICT DO NOTHING RETURNING name', [x.apiTeacher]).length) addedTeachers.push(x.apiTeacher);
    x.teacher = x.apiTeacher;
  }
  const uniq = a => [...new Set(a.filter(Boolean))];
  const teachers = uniq(opts.map(x => x.teacher));
  const fill = opts.length
    ? { room: uniq(opts.map(x => x.room)).join(' / ') || null, subject: uniq(opts.map(x => x.subject)).join(' / '), teacher: teachers.length === 1 ? teachers[0] : null }
    : { room: null, subject: '/', teacher: null };   // free hour for this class
  const row = q('UPDATE slot_option SET room=$3, subject=$4, teacher=$5 WHERE class_code=$1 AND option_no=$2 RETURNING *',
    [code, o.option_no, fill.room, fill.subject, fill.teacher])[0];
  return { ...row, groups: opts.length > 1 ? opts.length : 0, free: !opts.length, addedTeachers };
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
  q(`SELECT s.*, (SELECT count(*) FROM student_lesson l WHERE l.student_name = s.name AND (l.subject IS NOT NULL OR l.teacher IS NOT NULL)) AS n_lessons,
            (SELECT count(*) FROM student_lesson l WHERE l.student_name = s.name AND l.alternatives IS NOT NULL AND l.teacher IS NULL AND l.manual = 0) AS n_unpicked,
            (SELECT count(*) FROM presenter p WHERE p.student_name = s.name) AS n_presentations
     FROM student s ORDER BY s.student_class IS NULL, s.student_class, s.name`));
route('POST', '/api/students', async (_, body) =>
  (await q('INSERT INTO student(name, student_class, razrednik) VALUES ($1,$2,$3) RETURNING *',
    [required('ime')(body.name), empty(body.student_class), empty(body.razrednik)]))[0]);
route('PATCH', '/api/students/:name', async ({ name }, body) => {
  const [sql, params] = buildUpdate('student', body,
    { name: required('ime'), student_class: empty, razrednik: empty }, 'name = $1', [name]);
  const rows = await q(sql, params);
  if (!rows.length) throw new HttpError(404, 'Dijak ne obstaja');
  return rows[0];
});
// Mark the hours of all this student's presentations as excused (Opravičilo = 1)
route('POST', '/api/students/:name/excuse-presentations', async ({ name }) => {
  const hours = q(`INSERT INTO student_lesson(student_name, day_id, period, opravicilo)
    SELECT p.student_name, v.day_id, v.period, 1 FROM presenter p JOIN v_class_slot v ON v.code = p.class_code
    WHERE p.student_name = $1 AND v.day_id IS NOT NULL AND v.period IS NOT NULL
    ON CONFLICT(student_name, day_id, period) DO UPDATE SET opravicilo = 1
    RETURNING day_id, period`, [name]);
  return { hours: hours.length };
});
route('DELETE', '/api/students/:name', async ({ name }) => { await q('DELETE FROM student WHERE name=$1', [name]); return { ok: true }; });

const parseAlts = r => ({ ...r, alternatives: r.alternatives ? JSON.parse(r.alternatives) : null });
route('GET', '/api/students/:name/lessons', async ({ name }) =>
  q('SELECT day_id, period, subject, teacher, alternatives, manual, jaka, opravicilo, willing FROM student_lesson WHERE student_name = $1', [name]).map(parseAlts));
// Set subject / teacher of one hour by hand (any teacher from the list). It is kept on the next v.sync.si import.
route('PUT', '/api/students/:name/lessons', async ({ name }, body) => {
  const day = intOrNull(body.day_id), period = intOrNull(body.period);
  if (day === null || period === null) throw new HttpError(400, 'Manjka dan ali ura');
  const subject = empty(body.subject), teacher = empty(body.teacher);
  q(`INSERT INTO student_lesson(student_name, day_id, period, subject, teacher, manual) VALUES ($1,$2,$3,$4,$5,1)
     ON CONFLICT (student_name, day_id, period) DO UPDATE SET subject=$4, teacher=$5, manual=1`, [name, day, period, subject, teacher]);
  dropEmptyLesson(name, day, period);
  return { ok: true };
});
// Pick one of the parallel group lessons for this hour only.
// index null = not picked yet; index "free" = the student is in none of the groups ("nič — prosto": subject '/', no excuse needed)
route('PUT', '/api/students/:name/lessons/choice', async ({ name }, body) => {
  const day = intOrNull(body.day_id), period = intOrNull(body.period), free = body.index === 'free', idx = free ? null : intOrNull(body.index);
  const alts = q('SELECT alternatives FROM student_lesson WHERE student_name=$1 AND day_id=$2 AND period=$3', [name, day, period]).map(parseAlts)[0]?.alternatives;
  if (!alts) throw new HttpError(400, 'Ta ura nima skupin');
  if (idx !== null && !alts[idx]) throw new HttpError(400, 'Ni takšne skupine');
  const r = free ? { subject: '/', teacher: null } : idx === null ? unpicked(alts) : { subject: alts[idx].subject, teacher: alts[idx].teacher };
  q('UPDATE student_lesson SET subject=$4, teacher=$5, manual=$6 WHERE student_name=$1 AND day_id=$2 AND period=$3',
    [name, day, period, r.subject, r.teacher, free || idx !== null ? 1 : 0]);
  return { ok: true };
});
// An hour with groups where nothing is picked yet
const unpicked = alts => ({ subject: alts.map(a => a.subject).join(' / '), teacher: null });
// Remove a timetable row that no longer holds anything (a hand-cleared hour of an imported timetable stays: it means "free")
function dropEmptyLesson(name, day, period) {
  q(`DELETE FROM student_lesson WHERE student_name=$1 AND day_id=$2 AND period=$3
     AND subject IS NULL AND teacher IS NULL AND alternatives IS NULL AND jaka IS NULL AND opravicilo IS NULL AND willing = 0
     AND (manual = 0 OR (SELECT imported_at FROM student WHERE name = $1) IS NULL)`, [name, day, period]);
}
// Set Jaka / Opravičilo of one timetable hour
route('PUT', '/api/students/:name/lessons/flags', async ({ name }, body) => {
  const day = intOrNull(body.day_id), period = intOrNull(body.period);
  if (day === null || period === null) throw new HttpError(400, 'Manjka dan ali ura');
  const jaka = flag(body.jaka), oprav = body.opravicilo === true || String(body.opravicilo) === '1' ? 1 : null;
  const willing = body.willing === true || String(body.willing) === '1' ? 1 : 0;
  const was = q('SELECT willing FROM student_lesson WHERE student_name=$1 AND day_id=$2 AND period=$3', [name, day, period])[0]?.willing ?? 0;
  return tx(() => {
    q(`INSERT INTO student_lesson(student_name, day_id, period, jaka, opravicilo, willing) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (student_name, day_id, period) DO UPDATE SET jaka=$4, opravicilo=$5, willing=$6`, [name, day, period, jaka, oprav, willing]);
    dropEmptyLesson(name, day, period);
    if (willing && !was) return { ok: true, ...addWilling({ student: name, day, period }) };
    if (!willing && was) {
      // no longer willing to miss this hour → off the presentations held then
      const removed = q(`DELETE FROM presenter WHERE student_name=$1 AND class_code IN
        (SELECT code FROM v_class_slot WHERE day_id=$2 AND period=$3) RETURNING class_code`, [name, day, period]).map(r => r.class_code);
      return { ok: true, removed };
    }
    return { ok: true };
  });
});
// "Pripravljen manjkati": put willing students on the presentations held in that hour (chosen slot of the class).
// Limited to one student/hour or one class, so a presenter removed by hand is not put back by unrelated changes.
// Fills an empty presenter row first; a class that already has max_presenters is reported in `full`.
function addWilling({ student, day, period, classCode }) {
  const where = classCode ? 'v.code = $1' : 'l.student_name = $1 AND l.day_id = $2 AND l.period = $3';
  const cand = q(`SELECT v.code, l.student_name FROM student_lesson l
    JOIN v_class_slot v ON v.day_id = l.day_id AND v.period = l.period
    WHERE l.willing = 1 AND ${where}
      AND NOT EXISTS (SELECT 1 FROM presenter p WHERE p.class_code = v.code AND p.student_name = l.student_name)
    ORDER BY v.sort_order, l.student_name`, classCode ? [classCode] : [student, day, period]);
  const max = settings().max_presenters, added = [], full = [];
  for (const c of cand) {
    const empty = q('SELECT id FROM presenter WHERE class_code=$1 AND student_name IS NULL ORDER BY position, id LIMIT 1', [c.code])[0];
    if (empty) q('UPDATE presenter SET student_name=$2 WHERE id=$1', [empty.id, c.student_name]);
    else if (q('SELECT count(*) AS n FROM presenter WHERE class_code=$1', [c.code])[0].n >= max) { full.push(c.code); continue; }
    else q(`INSERT INTO presenter(class_code, position, student_name)
      VALUES ($1, (SELECT COALESCE(MAX(position),0)+1 FROM presenter WHERE class_code=$1), $2)`, [c.code, c.student_name]);
    added.push(classCode ? c.student_name : c.code);
  }
  return { added, full };
}
// Jaka / Opravičilo are the student's own — keep them when the lessons are replaced (import, copy)
const saveFlags = (name) => q('SELECT day_id, period, jaka, opravicilo, willing FROM student_lesson WHERE student_name=$1 AND (jaka IS NOT NULL OR opravicilo IS NOT NULL OR willing = 1)', [name]);
function restoreFlags(name, flags) {
  for (const f of flags) q(`INSERT INTO student_lesson(student_name, day_id, period, jaka, opravicilo, willing) VALUES ($1,$2,$3,$4,$5,$6)
    ON CONFLICT (student_name, day_id, period) DO UPDATE SET jaka=$4, opravicilo=$5, willing=$6`, [name, f.day_id, f.period, f.jaka, f.opravicilo, f.willing]);
}
// Replace a student's timetable with a copy of another student's (same class = same timetable).
route('POST', '/api/students/:name/copy-lessons', async ({ name }, body) => {
  const from = required('dijak')(body.from);
  tx(() => {
    const flags = saveFlags(name);
    q('DELETE FROM student_lesson WHERE student_name=$1', [name]);
    q(`INSERT INTO student_lesson(student_name, day_id, period, subject, teacher, alternatives, manual)
       SELECT $1, day_id, period, subject, teacher, alternatives, manual FROM student_lesson WHERE student_name=$2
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
route('PATCH', '/api/stanja/:label', async ({ label }, body) => {
  const color = v => { const c = empty(v); if (c && !/^#[0-9a-f]{6}$/i.test(c)) throw new HttpError(400, 'Barva mora biti #rrggbb'); return c; };
  const [sql, params] = buildUpdate('stanje', body, { color, confirmed: v => !!v, done: v => !!v }, 'label = $1', [label]);
  const rows = q(sql, params);
  if (!rows.length) throw new HttpError(404, 'Stanje ne obstaja');
  return rows[0];
});
// ---- Period times (Nastavitve → Časi ur) ----
const hhmm = label => v => { const s = empty(v); if (s && !/^([01]\d|2[0-3]):[0-5]\d$/.test(s)) throw new HttpError(400, `${label}: vpiši čas kot HH:MM`); return s; };
route('PUT', '/api/period-times/:period', async ({ period }, body) => {
  const p = intOrNull(period);
  if (p === null || p < 0 || p > settings().max_periods) throw new HttpError(400, `Ura mora biti med 0 in ${settings().max_periods}`);
  const start = hhmm('Začetek')(body.start_time), end = hhmm('Konec')(body.end_time);
  if (start && end && end <= start) throw new HttpError(400, 'Konec mora biti po začetku');
  return q(`INSERT INTO period_time(period, start_time, end_time) VALUES ($1,$2,$3)
    ON CONFLICT (period) DO UPDATE SET start_time=$2, end_time=$3 RETURNING *`, [p, start, end])[0];
});
// Replace the period times with the school's bell times from v.sync.si
route('POST', '/api/period-times/import', async () => {
  let times;
  try { times = await periodTimes(); } catch (e) { throw new HttpError(502, e.message); }
  tx(() => { for (const t of times) q(`INSERT INTO period_time(period, start_time, end_time) VALUES ($1,$2,$3)
    ON CONFLICT (period) DO UPDATE SET start_time=$2, end_time=$3`, [t.period, t.start_time, t.end_time]); });
  return { periods: times.length };
});

// ---- Passed slots (Minili termini): the chosen slot of a class has ended ----
const pad = n => String(n).padStart(2, '0');
function localNow() {   // server's local time (TZ=Europe/Ljubljana in Docker) as "YYYY-MM-DDTHH:MM"
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function passedSlots() {
  const now = localNow(), today = now.slice(0, 10);
  const times = new Map(q('SELECT period, start_time, end_time FROM period_time').map(t => [t.period, t]));
  const rows = q(`SELECT v.code, v.sort_order, v.day_label, v.day_sort, v.period, v.room, v.subject, v.teacher, v.stanje,
      v.n_presenters, v.status, COALESCE(s.done, 0) AS done,
      (SELECT group_concat(p.student_name, ', ') FROM presenter p WHERE p.class_code = v.code AND p.student_name IS NOT NULL) AS presenters
    FROM v_class v LEFT JOIN stanje s ON s.label = v.stanje
    WHERE v.day_id IS NOT NULL AND v.period IS NOT NULL`);
  const out = [];
  for (const r of rows) {
    const date = labelToIso(r.day_label, today);
    if (!date) continue;   // day label without a date
    const t = times.get(r.period) || {};
    if (`${date}T${t.end_time || '23:59'}` > now) continue;
    out.push({ ...r, date, start_time: t.start_time || null, end_time: t.end_time || null });
  }
  return out.sort((a, b) => (a.date + (a.start_time || '')).localeCompare(b.date + (b.start_time || '')) || a.sort_order - b.sort_order);
}
route('GET', '/api/passed', async () => passedSlots());
// "Opravljeno": the class gets the first stanje marked as opravljeno in Nastavitve
route('POST', '/api/classes/:code/done', async ({ code }) => {
  const st = q('SELECT label FROM stanje WHERE done = 1 ORDER BY sort_order, label LIMIT 1')[0];
  if (!st) throw new HttpError(400, 'Nobeno stanje ni označeno kot opravljeno — označi ga v Nastavitvah → Stanja');
  const r = q('UPDATE class SET stanje = $2 WHERE code = $1 RETURNING code, stanje', [code, st.label]);
  if (!r.length) throw new HttpError(404, 'Oddelek ne obstaja');
  return r[0];
});

route('DELETE', '/api/stanja/:label', async ({ label }) => { await q('DELETE FROM stanje WHERE label=$1', [label]); return { ok: true }; });

// ---- Timetable import from v.sync.si ----


async function importStudent(name) {
  const st = (await q('SELECT * FROM student WHERE name = $1', [name]))[0];
  if (!st) throw new HttpError(404, 'Dijak ne obstaja');
  if (!st.student_class) throw new HttpError(400, `Dijak ${name} nima vpisanega oddelka`);
  const days = await q('SELECT id, label FROM day');
  const teachers = (await q('SELECT name FROM teacher')).map(r => r.name);
  let result;
  try { result = await classLessons(st.student_class, days, teachers); }
  catch (e) { throw new HttpError(502, e.message); }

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
    // hours set by hand (subject/teacher typed, or a group picked) are kept, each hour on its own
    const manual = q('SELECT day_id, period, subject, teacher FROM student_lesson WHERE student_name=$1 AND manual = 1', [name]);
    q('DELETE FROM student_lesson WHERE student_name = $1 AND day_id IN (SELECT value FROM json_each($2))', [name, JSON.stringify(importedDays)]);
    for (const l of result.lessons) {
      const alts = l.options.length > 1 ? l.options.map(o => ({ subject: o.subject, teacher: o.teacher, room: o.room })) : null;
      const r = alts ? unpicked(alts) : { subject: l.options[0].subject, teacher: l.options[0].teacher };
      q(`INSERT INTO student_lesson(student_name, day_id, period, subject, teacher, alternatives)
         VALUES ($1,$2,$3,$4,$5,$6)`, [name, l.day_id, l.period, r.subject, r.teacher, alts && JSON.stringify(alts)]);
    }
    for (const m of manual) q(`INSERT INTO student_lesson(student_name, day_id, period, subject, teacher, manual) VALUES ($1,$2,$3,$4,$5,1)
      ON CONFLICT (student_name, day_id, period) DO UPDATE SET subject=$4, teacher=$5, manual=1`, [name, m.day_id, m.period, m.subject, m.teacher]);
    restoreFlags(name, flags);
    ambiguous = q('SELECT count(*) AS n FROM student_lesson WHERE student_name=$1 AND alternatives IS NOT NULL AND teacher IS NULL AND manual = 0', [name])[0].n;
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

// ---- Rounds (Nastavitve → Runde) ----
route('GET', '/api/rounds', async () => rounds.map(({ id, name, created_at }) => ({ id, name, created_at })));
const roundName = (v, exceptId) => {
  const name = required('ime runde')(v);
  if (rounds.some(r => r.id !== exceptId && r.name.toLowerCase() === name.toLowerCase())) throw new HttpError(400, `Runda "${name}" že obstaja`);
  return name;
};
// New round: a fresh database with everything from Nastavitve copied from the current round
// (settings, period times, stanja, teachers, days, classes); optionally the students (without timetables).
route('POST', '/api/rounds', async (_, body) => {
  const name = roundName(body.name);
  const id = Math.max(...rounds.map(r => r.id)) + 1;
  const round = { id, name, file: `runda-${id}.db`, created_at: new Date().toISOString(), uid: randomUUID() };
  const file = roundFile(round), src = roundFile(curRound());
  for (const f of [file, file + '-wal', file + '-shm']) rmSync(f, { force: true });
  const conn = new DatabaseSync(file);
  try {
    conn.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
    conn.exec(SCHEMA_SQL);
    conn.exec(`ATTACH ${sqlPath(src)} AS src`);
    conn.exec('BEGIN');
    conn.exec(`
      DELETE FROM setting;     INSERT INTO setting(key, value) SELECT key, value FROM src.setting;
      DELETE FROM period_time; INSERT INTO period_time(period, start_time, end_time) SELECT period, start_time, end_time FROM src.period_time;
      INSERT INTO stanje(label, sort_order, color, confirmed, done) SELECT label, sort_order, color, confirmed, done FROM src.stanje;
      INSERT INTO teacher(name) SELECT name FROM src.teacher;
      INSERT INTO day(id, label, sort_order) SELECT id, label, sort_order FROM src.day;
      INSERT INTO class(code, sort_order, stanje)
        SELECT code, sort_order, (SELECT label FROM stanje ORDER BY sort_order, label LIMIT 1) FROM src.class;`);
    if (body.students) conn.exec('INSERT INTO student(name, student_class, razrednik) SELECT name, student_class, razrednik FROM src.student');
    conn.exec('COMMIT');
    conn.exec('DETACH src');
  } catch (e) {
    conn.close();
    for (const f of [file, file + '-wal', file + '-shm']) rmSync(f, { force: true });
    throw e;
  }
  rounds.push(round); saveRounds();
  conns.set(id, conn);
  stampRound(conn, round);
  return { id, name, created_at: round.created_at };
});
route('PATCH', '/api/rounds/:id', async ({ id }, body) => {
  const r = rounds.find(x => x.id === Number(id));
  if (!r) throw new HttpError(404, 'Runda ne obstaja');
  r.name = roundName(body.name, r.id); saveRounds();
  stampRound(conns.get(r.id), r);
  return { id: r.id, name: r.name, created_at: r.created_at };
});
// Delete a round: its database is kept in data/backups/ (not deleted for good)
route('DELETE', '/api/rounds/:id', async ({ id }) => {
  const r = rounds.find(x => x.id === Number(id));
  if (!r) throw new HttpError(404, 'Runda ne obstaja');
  if (rounds.length === 1) throw new HttpError(400, 'Zadnje runde ni mogoče izbrisati');
  mkdirSync(BACKUP_DIR, { recursive: true });
  const backup = path.join(BACKUP_DIR, `runda-${slug(r.name)}-izbrisana-${stamp()}.db`);
  const conn = conns.get(r.id);
  snapshot(backup, conn);
  conn.close(); conns.delete(r.id);
  rounds = rounds.filter(x => x !== r); saveRounds();
  for (const f of [roundFile(r), roundFile(r) + '-wal', roundFile(r) + '-shm']) rmSync(f, { force: true });
  return { ok: true, backup: path.relative(__dirname, backup) };
});

// ---- Database export / import (Nastavitve → Baza podatkov) ----
const MAIN_TABLES = ['class', 'slot_option', 'teacher', 'day', 'stanje', 'student', 'student_lesson', 'presenter'];

// Consistent snapshot of the live database as a single file
function snapshot(file, conn = db()) { rmSync(file, { force: true }); conn.exec(`VACUUM INTO ${sqlPath(file)}`); }

route('GET', '/api/db/export', async () => {
  const tmp = roundFile(curRound()) + '.export-tmp';
  snapshot(tmp);
  try { return new FileResponse(readFileSync(tmp), `predstavitve-${slug(curRound().name)}-${stamp()}.db`); }
  finally { rmSync(tmp, { force: true }); }
});

// Replace the current round's database with an uploaded .db file (a copy from "Prenesi kopijo baze").
// The current database is saved to data/backups/ first.
route('POST', '/api/db/import', async (_, body, sp) => {
  if (body.length < 100 || body.subarray(0, 16).toString('latin1') !== 'SQLite format 3\0')
    throw new HttpError(400, 'To ni SQLite baza (.db)');
  const round = curRound(), file = roundFile(round);
  const tmp = file + '.import-tmp';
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
      // a file from another round (or one without that information) needs a second confirmation
      const from = up.prepare('SELECT uid, name FROM round_info WHERE id = 1').get();
      if (from?.uid !== round.uid && sp.get('confirm') !== '1') {
        throw Object.assign(new HttpError(409, from
          ? `Ta datoteka je iz runde "${from.name}", ti pa uvažaš v rundo "${round.name}".`
          : `Ni znano, iz katere runde je ta datoteka (starejša kopija). Uvažaš v rundo "${round.name}".`), { confirm: true });
      }
      up.exec('DELETE FROM round_info');   // it belongs to this round now (set again when reopened)
    } finally { up.close(); }
  } catch (e) {
    rmSync(tmp, { force: true });
    if (e.status) throw e;
    throw new HttpError(400, 'Baze ni mogoče prebrati: ' + e.message);
  }
  // keep the current database, then swap the files
  mkdirSync(BACKUP_DIR, { recursive: true });
  const backup = path.join(BACKUP_DIR, `${path.basename(file, '.db')}-pred-uvozom-${stamp()}.db`);
  snapshot(backup);
  conns.get(round.id).close();
  try {
    for (const f of [file + '-wal', file + '-shm']) rmSync(f, { force: true });
    renameSync(tmp, file);
  } finally { conns.set(round.id, openDbFile(file)); stampRound(conns.get(round.id), round); }   // reopen even if the swap failed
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
    await als.run(roundFor(req.headers['x-round'] || url.searchParams.get('round')), () => handle(req, res, url));
  } catch (e) {
    const known = !e.status && dbError(e);
    const status = e.status || (known ? 400 : 500);
    const msg = e.status ? e.message : known || 'Napaka na strežniku';
    if (status === 500) console.error(e);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: msg, confirm: e.confirm || undefined }));
  }
});

async function handle(req, res, url) {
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
}

server.listen(PORT, () => console.log(`Predstavitve: http://localhost:${PORT}`));

// Clean shutdown (docker stop / Ctrl+C): stop accepting requests and close the database
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => {
  server.close();
  for (const c of conns.values()) try { c.close(); } catch { /* already closed */ }
  process.exit(0);
});
