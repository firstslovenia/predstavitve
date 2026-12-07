// HTTP plumbing: routes, request bodies, input validation, errors
import { currentUser } from './auth.js';
import { LANGS, T } from './i18n.js';
import { periodProblem, validDate } from './days.js';

export class HttpError extends Error {
  constructor(status, message, extra = {}) { super(message); this.status = status; Object.assign(this, extra); }
}
// A handler returns this to send a file download instead of JSON
export class FileResponse { constructor(buffer, filename) { this.buffer = buffer; this.filename = filename; } }

// ---- routes: route('GET', '/api/x/:id', (params, body, query) => result, { raw, admin }) ----
// admin: only users in ADMIN_USERS (src/auth.js), everyone else gets 403
const routes = [];
export function route(method, pattern, handler, opts = {}) {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, handler, raw: !!opts.raw, admin: !!opts.admin });
}

async function readRaw(req, limit) {
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > limit) throw new HttpError(413, T('Datoteka je prevelika')); chunks.push(c); }
  return Buffer.concat(chunks);
}
async function readJson(req) {
  const buf = await readRaw(req, 5 * 1024 * 1024);
  if (!buf.length) return {};
  try { return JSON.parse(buf.toString('utf8')); } catch { throw new HttpError(400, T('Neveljaven JSON')); }
}

// SQLite constraint errors → readable messages
function dbError(e) {
  const m = String(e.message || '');
  if (/UNIQUE constraint failed/.test(m)) return T('Ta vrednost že obstaja');
  if (/FOREIGN KEY constraint failed/.test(m)) return T('Neznana vrednost (npr. profesor ni na seznamu Profesorji)');
  if (/CHECK constraint failed|NOT NULL constraint failed/.test(m)) return T('Neveljavna vrednost');
  return null;
}

const json = (res, status, data) => res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(data));

// Answer an /api/ request
export async function dispatch(req, res, url) {
  try {
    const r = routes.find(r => r.method === req.method && r.re.test(url.pathname));
    if (!r) throw new HttpError(404, T('Ni takšne poti'));
    if (r.admin && !currentUser().admin) throw new HttpError(403, T('Samo za admine'));
    const m = url.pathname.match(r.re);
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    const body = r.raw ? await readRaw(req, 200 * 1024 * 1024) : ['POST', 'PUT', 'PATCH'].includes(req.method) ? await readJson(req) : {};
    const result = await r.handler(params, body, url.searchParams);
    if (result instanceof FileResponse) {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': result.buffer.length,
        'Content-Disposition': `attachment; filename="${result.filename}"` }).end(result.buffer);
    } else json(res, 200, result);
  } catch (e) {
    const known = !e.status && dbError(e);
    const status = e.status || (known ? 400 : 500);
    if (status === 500) console.error(e);
    json(res, status, { error: e.status ? e.message : known || T('Napaka na strežniku'), confirm: e.confirm });
  }
}

// ---- input converters: value from the request → value for the database (or HttpError 400) ----
export const text = v => (v === undefined || v === null || String(v).trim() === '' ? null : String(v).trim());
export const required = label => v => { const s = text(v); if (!s) throw new HttpError(400, T('Manjka {label}', { label: T(label) })); return s; };
export const int = v => {
  const s = text(v);
  if (s === null) return null;
  const n = Number(s);
  if (!Number.isInteger(n)) throw new HttpError(400, T('Ni celo število: {s}', { s }));
  return n;
};
export const bool = v => v === true || v === 1 || v === '1' || v === 'true';
export const flag01 = v => { const s = text(v); if (s === null) return null; if (s === '0' || s === '1') return Number(s); throw new HttpError(400, T('Vrednost mora biti 0, 1 ali prazno')); };
export const hhmm = label => v => { const s = text(v); if (s && !/^([01]\d|2[0-3]):[0-5]\d$/.test(s)) throw new HttpError(400, T('{label}: vpiši čas kot HH:MM', { label: T(label) })); return s; };
export const email = v => { const s = text(v); if (s && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(s)) throw new HttpError(400, T('Neveljaven email: {s}', { s })); return s; };
export const isoDate = label => v => {   // "YYYY-MM-DD"
  const s = String(v ?? '').trim();
  if (!validDate(s)) throw new HttpError(400, T('{label}: izberi datum', { label: T(label) }));
  return s;
};
export const language = v => { if (!LANGS.includes(v)) throw new HttpError(400, T('Neznan jezik: {language}', { language: v })); return v; };
// A round's period from body.start / body.end: { start, end } (end on or after start, at most MAX_SPAN_DAYS)
export function period(body) {
  const start = isoDate('Začetek')(body.start), end = isoDate('Konec')(body.end);
  const problem = periodProblem(start, end);
  if (problem) throw new HttpError(400, problem);
  return { start, end };
}
export const color = v => { const c = text(v); if (c && !/^#[0-9a-f]{6}$/i.test(c)) throw new HttpError(400, T('Barva mora biti #rrggbb')); return c; };

// "UPDATE t SET a = $2, b = $3 WHERE <where> RETURNING *" from the fields of body that are in `fields` ({ name: converter })
export function updateSql(table, body, fields, where, whereParams) {
  const sets = [], params = [...whereParams];
  for (const [key, conv] of Object.entries(fields)) {
    if (key in body) { params.push(conv(body[key])); sets.push(`${key} = $${params.length}`); }
  }
  if (!sets.length) throw new HttpError(400, T('Ni polj za posodobitev'));
  return [`UPDATE ${table} SET ${sets.join(', ')} WHERE ${where} RETURNING *`, params];
}
