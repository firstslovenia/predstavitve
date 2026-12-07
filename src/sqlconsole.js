// SQL konzola (admins only, ADMIN_USERS): any SQL on the current round's database.
// A single statement is first run read-only: on its own connection opened read-only with query_only on, in a worker
// thread that is killed after TIMEOUT_MS (a runaway query can't block the server), at most MAX_ROWS rows returned.
// When SQLite refuses it because it would write (or the text holds several statements), it changes the database: that
// needs confirmed = true (else 409 + confirm), the round's database is copied to data/backups/…-pred-sql-*.db first, and
// it runs on the round's own connection (several statements in one transaction unless they BEGIN / COMMIT themselves).
import { Worker } from 'node:worker_threads';
import { HttpError } from './http.js';
import { backupCurrent, currentDb } from './rounds.js';
import { T } from './i18n.js';

export const MAX_ROWS = 1000;
const TIMEOUT_MS = 5000;
const MAX_SQL = 20000;

// The statement without comments and with string / identifier literals blanked, for the checks below
function code(sql) {
  let out = '', i = 0;
  while (i < sql.length) {
    const c = sql[i], two = sql.slice(i, i + 2);
    if (two === '--') { const e = sql.indexOf('\n', i); i = e < 0 ? sql.length : e; out += ' '; }
    else if (two === '/*') { const e = sql.indexOf('*/', i + 2); i = e < 0 ? sql.length : e + 2; out += ' '; }
    else if (c === "'" || c === '"' || c === '`' || c === '[') {
      const close = c === '[' ? ']' : c;
      let j = i + 1;
      for (;;) {
        const e = sql.indexOf(close, j);
        if (e < 0) { j = sql.length; break; }
        if (close !== ']' && sql[e + 1] === close) { j = e + 2; continue; }   // '' inside a string
        j = e + 1; break;
      }
      out += ' x '; i = j;
    } else { out += c; i++; }
  }
  return out;
}

// The trimmed statement(s) and whether there is more than one
function clean(sql) {
  const s = String(sql ?? '');
  if (s.length > MAX_SQL) throw new HttpError(400, T('Poizvedba je predolga'));
  const c = code(s).trim().replace(/;\s*$/, '');
  if (!c) throw new HttpError(400, T('Vpiši poizvedbo'));
  return { sql: s.trim().replace(/;\s*$/, ''), multi: c.includes(';'), txControl: /\b(begin|commit|end|rollback|savepoint|release)\b/i.test(c) };
}

// Runs in the worker: open read-only, run, send back { columns, rows, truncated }
const WORKER = `
const { parentPort, workerData: { file, sql, max } } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');
const val = v => v instanceof Uint8Array ? '[BLOB ' + v.length + ' B]' : typeof v === 'bigint' ? (Number.isSafeInteger(Number(v)) ? Number(v) : String(v)) : v;
let db;
try {
  db = new DatabaseSync(file, { readOnly: true });
  db.exec('PRAGMA query_only = 1');
  const st = db.prepare(sql);
  st.setReadBigInts(true);
  let columns = typeof st.columns === 'function' ? st.columns().map(c => c.name) : null;
  const arrays = typeof st.setReturnArrays === 'function';
  if (arrays) st.setReturnArrays(true);
  const rows = []; let truncated = false;
  for (const r of st.iterate()) {
    if (rows.length === max) { truncated = true; break; }
    if (!columns) columns = Object.keys(r);
    rows.push((arrays ? r : columns.map(k => r[k])).map(val));
  }
  parentPort.postMessage({ columns: columns || [], rows, truncated });
} catch (e) {
  parentPort.postMessage({ error: String(e.message || e) });
} finally { try { db && db.close(); } catch {} }
`;

const isWrite = m => /readonly|query_only|read-only/i.test(m);
const val = v => v instanceof Uint8Array ? `[BLOB ${v.length} B]` : typeof v === 'bigint' ? (Number.isSafeInteger(Number(v)) ? Number(v) : String(v)) : v;

function runReadOnly(file, sql) {
  return new Promise((resolve, reject) => {
    const w = new Worker(WORKER, { eval: true, workerData: { file, sql, max: MAX_ROWS }, stdout: true, stderr: true });
    w.stdout.resume(); w.stderr.resume();   // drop the worker's console output (e.g. node:sqlite's ExperimentalWarning)
    let done = false;
    const finish = (fn, v) => { if (done) return; done = true; clearTimeout(timer); w.terminate(); fn(v); };
    const timer = setTimeout(() => finish(reject, new HttpError(400, T('Poizvedba je trajala več kot {s} s in je bila prekinjena', { s: TIMEOUT_MS / 1000 }))), TIMEOUT_MS);
    w.on('message', m => (m.error ? finish(reject, Object.assign(new HttpError(400, m.error), { write: isWrite(m.error) })) : finish(resolve, m)));
    w.on('error', e => finish(reject, new HttpError(400, String(e.message || e))));
    w.on('exit', () => finish(reject, new HttpError(500, T('Poizvedba se je nepričakovano ustavila'))));
  });
}

// A change on the round's own connection (after the backup)
function runWrite({ sql, multi, txControl }) {
  const db = currentDb();
  if (multi) {
    const wrap = !txControl;
    if (wrap) db.exec('BEGIN');
    try { db.exec(sql); if (wrap) db.exec('COMMIT'); }
    catch (e) { if (wrap) try { db.exec('ROLLBACK'); } catch {} throw new HttpError(400, String(e.message || e) + (wrap ? T(' (nič ni bilo spremenjeno)') : '')); }
    return { columns: [], rows: [], truncated: false, changes: null };
  }
  try {
    const st = db.prepare(sql);
    st.setReadBigInts(true);
    const rows = st.all();   // rows only for e.g. UPDATE … RETURNING
    const changes = Number(db.prepare('SELECT changes() AS n').get().n);
    const columns = typeof st.columns === 'function' ? st.columns().map(c => c.name) : Object.keys(rows[0] || {});
    return { columns, rows: rows.slice(0, MAX_ROWS).map(r => columns.map(k => val(r[k]))), truncated: rows.length > MAX_ROWS, changes };
  } catch (e) { throw new HttpError(400, String(e.message || e)); }
}

export async function runSql(file, sql, confirmed) {
  const c = clean(sql);
  const started = Date.now();
  if (!c.multi) {
    try { return { ...await runReadOnly(file, c.sql), ms: Date.now() - started, max: MAX_ROWS, write: false }; }
    catch (e) { if (!e.write) throw e; }
  }
  if (!confirmed) {
    throw new HttpError(409, c.multi ? T('Več stavkov naenkrat se izvede kot sprememba baze.') : T('Ta stavek spreminja bazo.'), { confirm: true });
  }
  const backup = backupCurrent('pred-sql');
  const t = Date.now();
  return { ...runWrite(c), ms: Date.now() - t, max: MAX_ROWS, write: true, backup };
}
