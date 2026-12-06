// SQL konzola: read-only SELECT queries on the current round's database.
// Enforced three ways: the text must be one SELECT / WITH statement (checked here), it runs on its own connection opened
// read-only with query_only on (so even "WITH … DELETE" fails), in a worker thread that is killed after TIMEOUT_MS
// (a runaway query can't block the server). At most MAX_ROWS rows are returned.
import { Worker } from 'node:worker_threads';
import { HttpError } from './http.js';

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

export function checkSelect(sql) {
  const s = String(sql ?? '');
  if (s.length > MAX_SQL) throw new HttpError(400, 'Poizvedba je predolga');
  const c = code(s).trim().replace(/;\s*$/, '');
  if (!c) throw new HttpError(400, 'Vpiši poizvedbo');
  if (c.includes(';')) throw new HttpError(400, 'Dovoljena je samo ena poizvedba (brez ; vmes)');
  if (!/^(select|with)\b/i.test(c)) throw new HttpError(400, 'Zaenkrat je dovoljen samo SELECT (ali WITH … SELECT)');
  return s.trim().replace(/;\s*$/, '');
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

const readable = m => (/readonly|query_only|read-only/i.test(m) ? 'Zaenkrat je dovoljen samo SELECT (poizvedba bi spreminjala bazo)' : m);

export function runSelect(file, sql) {
  const clean = checkSelect(sql);
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const w = new Worker(WORKER, { eval: true, workerData: { file, sql: clean, max: MAX_ROWS }, stdout: true, stderr: true });
    w.stdout.resume(); w.stderr.resume();   // drop the worker's console output (e.g. node:sqlite's ExperimentalWarning)
    let done = false;
    const finish = (fn, v) => { if (done) return; done = true; clearTimeout(timer); w.terminate(); fn(v); };
    const timer = setTimeout(() => finish(reject, new HttpError(400, `Poizvedba je trajala več kot ${TIMEOUT_MS / 1000} s in je bila prekinjena`)), TIMEOUT_MS);
    w.on('message', m => (m.error ? finish(reject, new HttpError(400, readable(m.error)))
      : finish(resolve, { ...m, ms: Date.now() - started, max: MAX_ROWS })));
    w.on('error', e => finish(reject, new HttpError(400, readable(String(e.message || e)))));
    w.on('exit', () => finish(reject, new HttpError(500, 'Poizvedba se je nepričakovano ustavila')));
  });
}
