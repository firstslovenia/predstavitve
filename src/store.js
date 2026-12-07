// Queries on the current round's database, and the round's settings (Nastavitve → Omejitve)
import { currentDb } from './rounds.js';
import { contentLangOf, withLang } from './i18n.js';
import { getSetting, setSetting } from './settings.js';

// q(sql, params) → rows. Queries use $1, $2 … placeholders; booleans are stored as 1 / 0.
// Each $N becomes a plain ? with its value repeated in order: node:sqlite before Node 22.14 skips numbered ?N
// placeholders when binding positional values ("column index out of range"), so ?N can't be used.
const toSqlite = v => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v);
export function q(sql, params = []) {
  const values = [];
  const text = sql.replace(/\$(\d+)/g, (_, n) => { values.push(toSqlite(params[n - 1])); return '?'; });
  return currentDb().prepare(text).all(...values).map(r => ({ ...r }));
}
export const one = (sql, params) => q(sql, params)[0];

// Run fn inside a transaction (fn must be synchronous)
export function tx(fn) {
  const conn = currentDb();
  conn.exec('BEGIN');
  try { const r = fn(); conn.exec('COMMIT'); return r; }
  catch (e) { conn.exec('ROLLBACK'); throw e; }
}

// Run fn in the round's content language (setting.language): texts written for others (Discord, e-mails, day labels)
export const contentLang = () => contentLangOf(currentDb());
export const inContentLang = fn => withLang(contentLang(), fn);

// One setting of the current round (src/settings.js): text or null; putSetting(key, null | '') deletes it
export const setting = key => getSetting(currentDb(), key);
export const putSetting = (key, value) => setSetting(currentDb(), key, value);

// Omejitve (numbers, Nastavitve → Dnevi in ure)
export const SETTINGS = {
  max_periods:      { label: 'Največ ur na dan', min: 1, max: 20 },
  max_alternatives: { label: 'Največ alternativ', min: 0, max: 10 },
  max_presenters:   { label: 'Največ predavateljev', min: 1, max: 20 },
};
export function settings() {
  const out = {};
  for (const r of q('SELECT key, value FROM setting')) if (r.key in SETTINGS) out[r.key] = Number(r.value);
  return out;
}

// Teachers from v.sync.si missing from our list are added under the API's short name (renamed later in Nastavitve).
// Fills option.teacher; returns the names that were added.
export function addMissingTeachers(options) {
  const added = [];
  for (const o of options) {
    // A lesson without a teacher has apiTeacher null / undefined: /[a-z]/.test(null) tests the text "null" and used to
    // insert a teacher with name NULL (SQLite lets a TEXT PRIMARY KEY be NULL), one per such lesson.
    const name = typeof o.apiTeacher === 'string' ? o.apiTeacher.trim() : '';
    if (o.teacher || !/\p{L}/u.test(name)) continue;
    if (q('INSERT INTO teacher(name) VALUES ($1) ON CONFLICT DO NOTHING RETURNING name', [name]).length) added.push(name);
    o.teacher = one('SELECT name FROM teacher WHERE lower(trim(name)) = lower($1)', [name])?.name ?? name;
  }
  return added;
}
export const teacherNames = () => q('SELECT name FROM teacher ORDER BY name').map(r => r.name);
