// Rounds of presentations (runde). Every round is its own database file in DATA_DIR (the first is DB_PATH,
// new ones runda-N.db); rounds.json lists them. A request works on one round, chosen by the X-Round header.
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { BACKUP_DIR, DATA_DIR, DB_PATH, ROUNDS_FILE, rel, slug, sqlPath, stamp } from './config.js';
import { createEmpty, openDatabase, prepareImport, setRoundInfo } from './db.js';
import { HttpError } from './http.js';
import { T } from './i18n.js';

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

// New round: everything from Nastavitve of the current round (settings, period times, stanja, teachers, days, classes);
// class stanje starts at the first stanje, no slots or presenters. withStudents also copies the students (no timetables).
export function createRound(name, withStudents) {
  checkName(name);
  const id = Math.max(...rounds.map(r => r.id)) + 1;
  const round = { id, name, file: `runda-${id}.db`, created_at: new Date().toISOString(), uid: randomUUID() };
  const file = fileOf(round);
  removeDbFiles(file);
  const conn = createEmpty(file);
  try {
    conn.exec(`ATTACH ${sqlPath(fileOf(currentRound()))} AS src`);
    conn.exec('BEGIN');
    conn.exec(`
      DELETE FROM setting;     INSERT INTO setting(key, value) SELECT key, value FROM src.setting;
      DELETE FROM period_time; INSERT INTO period_time(period, start_time, end_time) SELECT period, start_time, end_time FROM src.period_time;
      INSERT INTO stanje(label, sort_order, color, confirmed, done) SELECT label, sort_order, color, confirmed, done FROM src.stanje;
      INSERT INTO teacher(name, email) SELECT name, email FROM src.teacher;
      INSERT INTO email_template(kind, subject, body) SELECT kind, subject, body FROM src.email_template;
      INSERT INTO day(id, label, sort_order, date) SELECT id, label, sort_order, date FROM src.day;
      INSERT INTO class(code, sort_order, stanje)
        SELECT code, sort_order, (SELECT label FROM stanje ORDER BY sort_order, label LIMIT 1) FROM src.class;`);
    if (withStudents) conn.exec('INSERT INTO student(name, student_class, razrednik) SELECT name, student_class, razrednik FROM src.student');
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
export function importCurrent(buffer, confirmed) {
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
  mkdirSync(BACKUP_DIR, { recursive: true });
  const backup = path.join(BACKUP_DIR, `${path.basename(file, '.db')}-pred-uvozom-${stamp()}.db`);
  snapshot(backup);
  conns.get(round.id).close();
  try {
    for (const f of [file + '-wal', file + '-shm']) rmSync(f, { force: true });
    renameSync(tmp, file);
  } finally { open(round); }   // reopen even if the swap failed, so the app keeps working; the file now belongs to this round
  return { counts: result.counts, backup: rel(backup) };
}
