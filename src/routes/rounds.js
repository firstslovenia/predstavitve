// Nastavitve → Runde in baza: rounds (list, Nova runda wizard, rename, delete), the round's content language, the current
// round's database file (export / import) and backups (admins only). The logic is in src/rounds.js.
import { readFileSync } from 'node:fs';
import { FileResponse, HttpError, bool, int, isoDate, language as checkLang, period, required, route } from '../http.js';
import { putSetting, tx } from '../store.js';
import { T } from '../i18n.js';
import { relabelDays } from '../days.js';
import { backupFile, createRound, currentDb, deleteRound, exportCurrent, importCurrent, listBackups, listRounds, renameRound, restoreBackup, roundSummary } from '../rounds.js';

// The round's content language (Nastavitve → Runde in baza): Discord messages, day labels, default e-mail templates and
// the e-mails' tables are written in it (the pages' own language is each browser's choice, X-Lang). Changing it relabels the days.
route('PUT', '/api/language', (_, body) => {
  const language = checkLang(String(body.language ?? ''));
  return tx(() => {
    putSetting('language', language);
    relabelDays(currentDb());
    return { language };
  });
});

// ---- rounds ----
route('GET', '/api/rounds', () => listRounds());
route('GET', '/api/rounds/:id/summary', ({ id }) => roundSummary(id));
// New round (wizard): { name, source, language, start, end, days: [dates], teachers, templates, signature, sender, discord, classes: true | [codes], students }.
// Only { name, students } = the old form: everything from the current round, its days included.
// roundOptions checks the body and turns it into createRound's options (src/rounds.js).
function roundOptions(body) {
  const opts = { students: bool(body.students) };
  if (body.source !== undefined) opts.source = int(body.source);
  if (body.language !== undefined) opts.language = checkLang(body.language);
  for (const k of ['teachers', 'templates', 'signature', 'sender', 'discord']) if (body[k] !== undefined) opts[k] = bool(body[k]);
  if (body.classes !== undefined) opts.classes = Array.isArray(body.classes) ? [...new Set(body.classes.map(c => String(c).trim()).filter(Boolean))] : bool(body.classes);
  if (Array.isArray(opts.classes) && opts.classes.length > 1000) throw new HttpError(400, T('Preveč oddelkov naenkrat (največ 1000)'));
  if (body.days !== undefined) {
    const { start, end } = period(body);
    if (!Array.isArray(body.days)) throw new HttpError(400, T('Dnevi: seznam datumov'));
    opts.days = body.days.map(d => isoDate('Dan')(d));
    if (opts.days.some(d => d < start || d > end)) throw new HttpError(400, T('Vsi dnevi morajo biti med začetkom in koncem'));
    Object.assign(opts, { start, end });
  }
  return opts;
}
route('POST', '/api/rounds', (_, body) => createRound(required('ime runde')(body.name), roundOptions(body)));
route('PATCH', '/api/rounds/:id', ({ id }, body) => renameRound(id, required('ime runde')(body.name)));
route('DELETE', '/api/rounds/:id', ({ id }) => deleteRound(id));

// ---- the current round's database file ----
route('GET', '/api/db/export', () => { const f = exportCurrent(); return new FileResponse(f.buffer, f.filename); });
// replaces the whole round's data: admins only (checked before the upload is read)
route('POST', '/api/db/import', (_, body, query) => importCurrent(body, query.get('confirm') === '1'), { raw: true, admin: true });

// ---- backups in data/backups/ (admins only): list, download, restore into the current round ----
route('GET', '/api/backups', () => listBackups(), { admin: true });
route('GET', '/api/backups/:name', ({ name }) => new FileResponse(readFileSync(backupFile(name)), name), { admin: true });
// { confirmed }: needed for a copy of another round (else 409 { confirm }); the current database is backed up first
route('POST', '/api/backups/:name/restore', ({ name }, body) => restoreBackup(name, bool(body.confirmed)), { admin: true });
