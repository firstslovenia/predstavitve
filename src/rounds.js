// Rounds of presentations (runde): the one module that knows about them. Every round is its own database file in
// DATA_DIR (the first is DB_PATH, new ones runda-N.db); rounds.json lists them as { id, name, file, created_at, uid } and
// round_info inside each file repeats uid / name, so a file imported into the wrong round is noticed.
// A request works on one round, chosen by the X-Round header (inRound / currentRound / currentDb).
// Here: list, create (new round wizard, copy from a source round), rename, delete; the current round's file (export,
// import, backups, restore). HTTP routes: src/routes/rounds.js. Settings and what a new round copies: src/settings.js.
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { BACKUP_DIR, DATA_DIR, DB_PATH, ROUNDS_FILE, rel, slug, sqlPath, stamp } from './config.js';
import { createEmpty, openDatabase, prepareImport, setRoundInfo } from './db.js';
import { dayRange, insertDays, relabelDays, setPeriod } from './days.js';
import { HttpError } from './http.js';
import { T, contentLangOf } from './i18n.js';
import { NEVER_COPIED, OPTIONAL_SETTINGS, getSetting, setSetting } from './settings.js';

let rounds = [];            // [{ id, name, file, created_at, uid }]
const conns = new Map();    // round id → open connection
const context = new AsyncLocalStorage();

const fileOf = r => path.join(DATA_DIR, r.file);
const removeDbFiles = file => { for (const f of [file, file + '-wal', file + '-shm']) rmSync(f, { force: true }); };
const save = () => { writeFileSync(ROUNDS_FILE + '.tmp', JSON.stringify(rounds, null, 2)); renameSync(ROUNDS_FILE + '.tmp', ROUNDS_FILE); };
const pub = ({ id, name, created_at }) => ({ id, name, created_at });

// Open a round's database and write which round it is into it (round_info), so an import from another round is noticed
function open(r) {
  const conn = openDatabase(fileOf(r));
  setRoundInfo(conn, r.uid, r.name);
  conns.set(r.id, conn);
}

export function openRounds() {
  mkdirSync(DATA_DIR, { recursive: true });
  if (existsSync(ROUNDS_FILE)) rounds = JSON.parse(readFileSync(ROUNDS_FILE, 'utf8'));
  if (!rounds.length) rounds = [{ id: 1, name: 'Runda 1', file: path.basename(DB_PATH), created_at: new Date().toISOString() }];
  for (const r of rounds) r.uid ||= randomUUID();
  save();
  rounds.forEach(open);
}
export const closeRounds = () => { for (const c of conns.values()) try { c.close(); } catch { /* already closed */ } };

// ---- the round of the current request ----
const newest = () => rounds.reduce((a, b) => (b.id > a.id ? b : a));
// Run fn for round `id` (unknown / missing id = the newest round)
export const inRound = (id, fn) => context.run(rounds.find(r => r.id === Number(id)) || newest(), fn);
export const currentRound = () => context.getStore() || newest();
export const currentDb = () => conns.get(currentRound().id);
export const currentDbFile = () => fileOf(currentRound());
export const listRounds = () => rounds.map(pub);

// Consistent copy of a round's database as one file
function snapshot(file, conn = currentDb()) { rmSync(file, { force: true }); conn.exec(`VACUUM INTO ${sqlPath(file)}`); }

// Copy of the current round's database in data/backups/ before a bulk change (e.g. "pred-uvozom-rur"); returns its path
export function backupCurrent(what) {
  mkdirSync(BACKUP_DIR, { recursive: true });
  const base = path.join(BACKUP_DIR, `${path.basename(fileOf(currentRound()), '.db')}-${what}-${stamp()}`);
  let file = `${base}.db`;
  for (let n = 2; existsSync(file); n++) file = `${base}-${n}.db`;   // two changes in the same second keep both copies
  snapshot(file);
  return rel(file);
}

function checkName(name, exceptId) {
  if (rounds.some(r => r.id !== exceptId && r.name.toLowerCase() === name.toLowerCase())) throw new HttpError(400, T('Runda "{name}" že obstaja', { name }));
}
function find(id) {
  const r = rounds.find(x => x.id === Number(id));
  if (!r) throw new HttpError(404, T('Runda ne obstaja'));
  return r;
}

// What a round holds, for the new round wizard (Nastavitve → Runde in baza): what can be copied from it
export function roundSummary(id) {
  const r = find(id), conn = conns.get(r.id);
  const n = sql => conn.prepare(sql).get().n;
  const setting = key => getSetting(conn, key);
  return {
    id: r.id, name: r.name,
    language: contentLangOf(conn),
    ...dayRange(conn),
    days: conn.prepare('SELECT date FROM day WHERE date IS NOT NULL ORDER BY date').all().map(d => d.date),
    classes: conn.prepare('SELECT code FROM class ORDER BY sort_order, code').all().map(c => c.code),
    students: n('SELECT count(*) AS n FROM student'),
    teachers: n('SELECT count(*) AS n FROM teacher'),
    teacher_emails: n('SELECT count(*) AS n FROM teacher WHERE email IS NOT NULL'),
    templates: n('SELECT count(*) AS n FROM email_template'),
    stanja: n('SELECT count(*) AS n FROM stanje'),
    signature: !!setting('email_signature'),
    sender: setting('email_from'),
    discord: { webhook: !!setting('discord_webhook'), time: setting('discord_time') },
  };
}

// New round, copied from round opts.source (default: the current one). Always copied: settings (limits, language, …,
// see src/settings.js), period times, stanja. Optional (all default true): teachers (with e-mails), templates (e-mail
// templates), and the setting groups of OPTIONAL_SETTINGS: signature (e-mail signature), sender (Pošiljatelj), discord (webhook,
// send time); classes (true = all, or a list of codes, new codes are added; their stanje starts at the first stanje, no slots or presenters),
// students (name, oddelek, razrednik, default flags per subject; no timetables; default false).
// days: a list of dates (Monday–Friday in start…end, minus holidays) with start / end = the round's period; without
// them the source's days are copied as they are. language: content language (default the source's).
// Nothing in an existing round changes, so no backup is needed; a failed creation leaves no file behind.
export function createRound(name, opts = {}) {
  checkName(name);
  const src = opts.source ? find(opts.source) : currentRound();
  const want = k => opts[k] !== false;
  const id = Math.max(...rounds.map(r => r.id)) + 1;
  const round = { id, name, file: `runda-${id}.db`, created_at: new Date().toISOString(), uid: randomUUID() };
  const file = fileOf(round);
  removeDbFiles(file);
  const conn = createEmpty(file);
  try {
    conn.exec(`ATTACH ${sqlPath(fileOf(src))} AS src`);
    conn.exec('BEGIN');
    conn.exec(`
      DELETE FROM setting;     INSERT INTO setting(key, value) SELECT key, value FROM src.setting;
      DELETE FROM period_time; INSERT INTO period_time(period, start_time, end_time) SELECT period, start_time, end_time FROM src.period_time;
      INSERT INTO stanje(label, sort_order, color, confirmed, done) SELECT label, sort_order, color, confirmed, done FROM src.stanje;`);
    const skip = [...NEVER_COPIED, ...Object.entries(OPTIONAL_SETTINGS).flatMap(([group, keys]) => (want(group) ? [] : keys))];
    for (const key of skip) setSetting(conn, key, null);
    if (want('teachers')) conn.exec('INSERT INTO teacher(name, email) SELECT name, email FROM src.teacher');
    if (want('templates')) conn.exec('INSERT INTO email_template(kind, subject, body) SELECT kind, subject, body FROM src.email_template');
    if (opts.language) setSetting(conn, 'language', opts.language);
    if (opts.days) {
      insertDays(conn, [...new Set(opts.days)].sort());
      setPeriod(conn, opts.start || null, opts.end || null);
    } else conn.exec('INSERT INTO day(id, label, sort_order, date) SELECT id, label, sort_order, date FROM src.day');
    relabelDays(conn);
    if (opts.classes !== false) {
      const first = '(SELECT label FROM stanje ORDER BY sort_order, label LIMIT 1)';
      if (Array.isArray(opts.classes)) {
        // codes from the source keep their order; new ones (wizard's generator) come after them, in the given order
        const copy = conn.prepare(`INSERT INTO class(code, sort_order, stanje) SELECT code, sort_order, ${first} FROM src.class WHERE code = ?`);
        const add = conn.prepare(`INSERT OR IGNORE INTO class(code, sort_order, stanje) VALUES (?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM class), ${first})`);
        const fromSrc = opts.classes.filter(c => copy.run(c).changes);
        for (const c of opts.classes) if (!fromSrc.includes(c)) add.run(c);
      } else conn.exec(`INSERT INTO class(code, sort_order, stanje) SELECT code, sort_order, ${first} FROM src.class`);
    }
    if (opts.students) {
      // without teachers a razrednik would point to a missing teacher (foreign key): left empty, detect them again later
      conn.exec(want('teachers')
        ? 'INSERT INTO student(name, student_class, razrednik) SELECT name, student_class, razrednik FROM src.student'
        : 'INSERT INTO student(name, student_class) SELECT name, student_class FROM src.student');
      conn.exec('INSERT INTO student_default(student_name, subject, jaka, willing) SELECT student_name, subject, jaka, willing FROM src.student_default');
    }
    conn.exec('COMMIT');
    conn.exec('DETACH src');
  } catch (e) { conn.close(); removeDbFiles(file); throw e; }
  conn.close();
  rounds.push(round); save();
  open(round);
  return pub(round);
}

export function renameRound(id, name) {
  const r = find(id);
  checkName(name, r.id);
  r.name = name; save();
  setRoundInfo(conns.get(r.id), r.uid, r.name);
  return pub(r);
}

// The database of a deleted round is kept in data/backups/
export function deleteRound(id) {
  const r = find(id);
  if (rounds.length === 1) throw new HttpError(400, T('Zadnje runde ni mogoče izbrisati'));
  mkdirSync(BACKUP_DIR, { recursive: true });
  const backup = path.join(BACKUP_DIR, `runda-${slug(r.name)}-izbrisana-${stamp()}.db`);
  const conn = conns.get(r.id);
  snapshot(backup, conn);
  conn.close(); conns.delete(r.id);
  rounds = rounds.filter(x => x !== r); save();
  removeDbFiles(fileOf(r));
  return { backup: rel(backup) };
}

// The current round as a .db file: { buffer, filename }
export function exportCurrent() {
  const round = currentRound(), tmp = fileOf(round) + '.export-tmp';
  snapshot(tmp);
  try { return { buffer: readFileSync(tmp), filename: `predstavitve-${slug(round.name)}-${stamp()}.db` }; }
  finally { rmSync(tmp, { force: true }); }
}

// Replace the current round's database with an uploaded .db file. It is checked and migrated first; a file from
// another round (or an older one without that information) needs confirmed = true. The old database goes to data/backups/.
export function importCurrent(buffer, confirmed, what = 'pred-uvozom') {
  if (buffer.length < 100 || buffer.subarray(0, 16).toString('latin1') !== 'SQLite format 3\0') throw new HttpError(400, T('To ni SQLite baza (.db)'));
  const round = currentRound(), file = fileOf(round), tmp = file + '.import-tmp';
  removeDbFiles(tmp);
  writeFileSync(tmp, buffer);
  let result;
  try {
    result = prepareImport(tmp);
  } catch (e) {
    removeDbFiles(tmp);
    throw new HttpError(400, e.known ? e.message : T('Baze ni mogoče prebrati: ') + e.message);
  }
  if (result.from?.uid !== round.uid && !confirmed) {
    removeDbFiles(tmp);
    throw new HttpError(409, result.from
      ? T('Ta datoteka je iz runde "{from}", ti pa uvažaš v rundo "{round}".', { from: result.from.name, round: round.name })
      : T('Ni znano, iz katere runde je ta datoteka (starejša kopija). Uvažaš v rundo "{round}".', { round: round.name }), { confirm: true });
  }
  const backup = backupCurrent(what);
  conns.get(round.id).close();
  try {
    for (const f of [file + '-wal', file + '-shm']) rmSync(f, { force: true });
    renameSync(tmp, file);
  } finally { open(round); }   // reopen even if the swap failed, so the app keeps working; the file now belongs to this round
  return { counts: result.counts, backup };
}

// ---- backups (data/backups/): list, download, restore (admin only, see src/routes/setup.js) ----
const BACKUP_NAME = /^[A-Za-z0-9_-][A-Za-z0-9._-]*\.db$/;

// Every .db file in data/backups/, newest first: { name, size, mtime, round (name of the round whose file it copies, or
// null), current (copy of the current round's file), deleted (copy of a deleted round) }
export function listBackups() {
  if (!existsSync(BACKUP_DIR)) return [];
  const cur = currentRound();
  return readdirSync(BACKUP_DIR, { withFileTypes: true })
    .filter(d => d.isFile() && BACKUP_NAME.test(d.name))
    .map(d => {
      const st = lstatSync(path.join(BACKUP_DIR, d.name));
      const deleted = d.name.includes('-izbrisana-');
      const r = deleted ? null : rounds.find(x => d.name.startsWith(path.basename(x.file, '.db') + '-'));
      return { name: d.name, size: st.size, mtime: st.mtime.toISOString(), round: r?.name || null, current: r === cur, deleted };
    })
    .sort((a, b) => b.mtime.localeCompare(a.mtime) || b.name.localeCompare(a.name));
}

// Path of a backup by its file name; anything else (paths, "..", links, other files) is refused
export function backupFile(name) {
  name = String(name ?? '');
  if (!BACKUP_NAME.test(name) || path.basename(name) !== name) throw new HttpError(400, T('Neveljavno ime kopije'));
  const file = path.join(BACKUP_DIR, name);
  if (path.dirname(path.resolve(file)) !== path.resolve(BACKUP_DIR)) throw new HttpError(400, T('Neveljavno ime kopije'));
  let st;
  try { st = lstatSync(file); } catch { throw new HttpError(404, T('Kopija ne obstaja')); }
  if (!st.isFile()) throw new HttpError(404, T('Kopija ne obstaja'));
  return file;
}

// Put a backup back as the current round's database: the same checks, migration and swap as an import (a copy of another
// round, or an old one without round_info, needs confirmed); the current database is saved as …-pred-restorom-*.db first.
// The backup file itself is not changed.
export function restoreBackup(name, confirmed) {
  return { ...importCurrent(readFileSync(backupFile(name)), confirmed, 'pred-restorom'), restored: name };
}
