// Nastavitve: rounds, database file, limits, period times, teachers, days, stanja, Discord — and the page metadata
import { FileResponse, HttpError, bool, color, email, hhmm, int, required, route, updateSql } from '../http.js';
import { SETTINGS, contentLang, inContentLang, one, q, settings, teacherNames, tx } from '../store.js';
import { LANGS, T } from '../i18n.js';
import { backupCurrent, backupFile, createRound, roundSummary, currentDb, currentRound, deleteRound, exportCurrent, importCurrent, listBackups, listRounds, renameRound, restoreBackup } from '../rounds.js';
import { dayRange, relabelDays, schoolDays, setSetting, shortDate, validDate } from '../days.js';
import { periodTimes } from '../vsync.js';
import { passedSlots } from './reports.js';
import { alertList, checkWebhook, daysWithDates, discordConfig, previewCheck, saveDiscordConfig, sendAlertTest, sendDay, webhookInfo, webhookUrl } from '../discord.js';
import { COMMIT, STAGING, localNow, simNow } from '../config.js';
import { currentUser } from '../auth.js';
import { readFileSync } from 'node:fs';

// Everything the pages need for their dropdowns and headers
route('GET', '/api/meta', () => ({
  round: { id: currentRound().id, name: currentRound().name },
  rounds: listRounds(),
  settings: settings(),
  language: contentLang(),   // the round's content language (Discord, day labels, default e-mails): sl / en
  days: q('SELECT id, label, date FROM day ORDER BY sort_order, id'),
  day_range: dayRange(currentDb()),   // { start, end, multi_week }: Nastavitve → Dnevi
  teachers: teacherNames(),
  teacher_emails: Object.fromEntries(q('SELECT name, email FROM teacher WHERE email IS NOT NULL').map(r => [r.name, r.email])),
  students: q('SELECT name FROM student ORDER BY name').map(r => r.name),
  stanja: q('SELECT label, color, confirmed, done FROM stanje ORDER BY sort_order, label'),
  period_times: q('SELECT period, start_time, end_time FROM period_time ORDER BY period'),
  n_passed: passedSlots().filter(c => !c.done).length,
  now: localNow(),        // the time the server worked with ("YYYY-MM-DDTHH:MM")
  staging: STAGING,
  commit: COMMIT,          // git commit the server runs from (null when unknown)
  simulated: !!simNow(),  // staging only: this page simulates a time (?time= → X-Sim-Now)
  ...currentUser(),       // user: the proxy's Basic auth login (or null), admin: in ADMIN_USERS (src/auth.js),
                          // admin_simulated: staging page with ?admin=false (X-Sim-Admin) acts as a non-admin
}));

// The round's content language (Nastavitve → Runde in baza): Discord messages, day labels, default e-mail templates and
// the e-mails' tables are written in it (the pages' own language is each browser's choice, X-Lang). Changing it relabels the days.
route('PUT', '/api/language', (_, body) => {
  const language = String(body.language ?? '');
  if (!LANGS.includes(language)) throw new HttpError(400, T('Neznan jezik: {language}', { language }));
  return tx(() => {
    setSetting(currentDb(), 'language', language);
    relabelDays(currentDb());
    return { language };
  });
});

// Who the server thinks you are: { user, admin }
route('GET', '/api/me', () => currentUser());

// ---- rounds ----
route('GET', '/api/rounds', () => listRounds());
route('GET', '/api/rounds/:id/summary', ({ id }) => roundSummary(id));
// New round (wizard): { name, source, language, start, end, days: [dates], teachers, templates, signature, sender, discord, classes: true | [codes], students }.
// Only { name, students } = the old form: everything from the current round, its days included.
route('POST', '/api/rounds', (_, body) => {
  const name = required('ime runde')(body.name), opts = { students: bool(body.students) };
  if (body.source !== undefined) opts.source = int(body.source);
  if (body.language !== undefined) {
    if (!LANGS.includes(body.language)) throw new HttpError(400, T('Neznan jezik: {language}', { language: body.language }));
    opts.language = body.language;
  }
  for (const k of ['teachers', 'templates', 'signature', 'sender', 'discord']) if (body[k] !== undefined) opts[k] = bool(body[k]);
  if (body.classes !== undefined) opts.classes = Array.isArray(body.classes) ? [...new Set(body.classes.map(c => String(c).trim()).filter(Boolean))] : bool(body.classes);
  if (Array.isArray(opts.classes) && opts.classes.length > 1000) throw new HttpError(400, T('Preveč oddelkov naenkrat (največ 1000)'));
  if (body.days !== undefined) {
    const start = isoDate('Začetek')(body.start), end = isoDate('Konec')(body.end);
    if (end < start) throw new HttpError(400, T('Konec mora biti na ali po začetku'));
    if ((Date.parse(end) - Date.parse(start)) / 86400e3 > MAX_SPAN_DAYS) throw new HttpError(400, T('Obdobje je lahko dolgo največ {n} dni', { n: MAX_SPAN_DAYS }));
    if (!Array.isArray(body.days)) throw new HttpError(400, T('Dnevi: seznam datumov'));
    opts.days = body.days.map(d => isoDate('Dan')(d));
    if (opts.days.some(d => d < start || d > end)) throw new HttpError(400, T('Vsi dnevi morajo biti med začetkom in koncem'));
    Object.assign(opts, { start, end });
  }
  return createRound(name, opts);
});
route('PATCH', '/api/rounds/:id', ({ id }, body) => renameRound(id, required('ime runde')(body.name)));
route('DELETE', '/api/rounds/:id', ({ id }) => deleteRound(id));

// ---- the current round's database file ----
route('GET', '/api/db/export', () => { const f = exportCurrent(); return new FileResponse(f.buffer, f.filename); });
route('POST', '/api/db/import', (_, body, query) => importCurrent(body, query.get('confirm') === '1'), { raw: true });

// ---- backups in data/backups/ (admins only): list, download, restore into the current round ----
route('GET', '/api/backups', () => listBackups(), { admin: true });
route('GET', '/api/backups/:name', ({ name }) => new FileResponse(readFileSync(backupFile(name)), name), { admin: true });
// { confirmed }: needed for a copy of another round (else 409 { confirm }); the current database is backed up first
route('POST', '/api/backups/:name/restore', ({ name }, body) => restoreBackup(name, bool(body.confirmed)), { admin: true });

// ---- limits: can't go below what is already in use ----
const IN_USE = {
  max_periods: v => {
    const r = one('SELECT class_code, period FROM slot_option WHERE period > $1 ORDER BY period DESC LIMIT 1', [v]);
    if (r) return T('Oddelek {code} ima termin v {period}. uri — najprej ga spremeni', { code: r.class_code, period: r.period });
  },
  max_alternatives: v => {
    const r = one(`SELECT class_code AS code, option_no AS n FROM slot_option WHERE option_no > $1
                     AND (day_id IS NOT NULL OR period IS NOT NULL OR room IS NOT NULL OR subject IS NOT NULL OR teacher IS NOT NULL)
                   UNION ALL SELECT code, chosen_option FROM class WHERE chosen_option > $1 ORDER BY 2 DESC LIMIT 1`, [v]);
    if (r) return T('Oddelek {code} uporablja alternativo {n} — najprej jo izprazni', { code: r.code, n: r.n });
    q('DELETE FROM slot_option WHERE option_no > $1', [v]);   // empty options above the new limit
  },
  max_presenters: v => {
    const r = one('SELECT class_code, count(*) AS n FROM presenter GROUP BY class_code HAVING count(*) > $1 ORDER BY n DESC LIMIT 1', [v]);
    if (r) return T('Oddelek {code} ima {n} predavateljev — najprej jih odstrani', { code: r.class_code, n: r.n });
  },
};
route('PATCH', '/api/settings', (_, body) => tx(() => {
  for (const [key, raw] of Object.entries(body)) {
    const def = SETTINGS[key];
    if (!def) throw new HttpError(400, T('Neznana nastavitev: {key}', { key }));
    const v = int(raw);
    if (v === null || v < def.min || v > def.max) throw new HttpError(400, T('{label}: vrednost mora biti med {min} in {max}', { label: T(def.label), min: def.min, max: def.max }));
    const used = IN_USE[key](v);
    if (used) throw new HttpError(400, used);
    q('INSERT INTO setting(key, value) VALUES ($1, $2) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, String(v)]);
  }
  return settings();
}));

// ---- period times ----
route('PUT', '/api/period-times/:period', ({ period }, body) => {
  const p = int(period), max = settings().max_periods;
  if (p === null || p < 0 || p > max) throw new HttpError(400, T('Ura mora biti med 0 in {max}', { max }));
  const start = hhmm('Začetek')(body.start_time), end = hhmm('Konec')(body.end_time);
  if (start && end && end <= start) throw new HttpError(400, T('Konec mora biti po začetku'));
  return one(`INSERT INTO period_time(period, start_time, end_time) VALUES ($1, $2, $3)
    ON CONFLICT (period) DO UPDATE SET start_time = $2, end_time = $3 RETURNING *`, [p, start, end]);
});
// The school's bell times from v.sync.si
route('POST', '/api/period-times/import', async () => {
  let times;
  try { times = await periodTimes(); } catch (e) { throw new HttpError(502, e.message); }
  tx(() => { for (const t of times) q(`INSERT INTO period_time(period, start_time, end_time) VALUES ($1, $2, $3)
    ON CONFLICT (period) DO UPDATE SET start_time = $2, end_time = $3`, [t.period, t.start_time, t.end_time]); });
  return { periods: times.length };
});

// ---- teachers (sheet Profesorji; a rename carries over everywhere) ----
route('POST', '/api/teachers', (_, body) => one('INSERT INTO teacher(name) VALUES ($1) RETURNING *', [required('ime')(body.name)]));
route('PATCH', '/api/teachers/:name', ({ name }, body) => {
  const row = one(...updateSql('teacher', body, { name: required('ime'), email }, 'name = $1', [name]));
  if (!row) throw new HttpError(404, T('Ni profesorja {name}', { name }));
  return row;
});
// E-mails of many teachers at once: one per line, "Ime Priimek <naslov>", "Ime Priimek; naslov", a pasted sheet row …
// The name may also be "Priimek Ime" (word order and letter case / šumniki don't matter). Returns what matched and what not.
route('POST', '/api/teachers/emails', (_, body) => {
  const key = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).sort().join(' ');
  const byKey = new Map(teacherNames().map(n => [key(n), n]));
  const out = { set: [], unknown: [], invalid: [] };
  tx(() => {
    for (const line of String(body.text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean)) {
      const m = line.match(/[^\s<>;,"'()\[\]]+@[^\s<>;,"'()\[\]]+/);
      if (!m) { out.invalid.push(line); continue; }
      const name = byKey.get(key(line.replace(m[0], ' ')));
      if (!name) { out.unknown.push(line); continue; }
      q('UPDATE teacher SET email = $2 WHERE name = $1', [name, email(m[0])]);
      out.set.push(name);
    }
  });
  return out;
});
route('DELETE', '/api/teachers/:name', ({ name }) => { q('DELETE FROM teacher WHERE name = $1', [name]); return { ok: true }; });

// ---- presentation days (header of sheet Urnik): a date each, labels generated from the dates (src/days.js) ----
const isoDate = label => v => {
  const s = String(v ?? '').trim();
  if (!validDate(s)) throw new HttpError(400, T('{label}: izberi datum', { label: T(label) }));
  return s;
};
const MAX_SPAN_DAYS = 120;
const dayUse = id => one(`SELECT (SELECT count(*) FROM slot_option WHERE day_id = $1) AS options,
  (SELECT count(*) FROM student_lesson WHERE day_id = $1) AS lessons`, [id]);
const dayDesc = d => `${d.label} (${[d.options && T('termini: {options}', { options: d.options }), d.lessons && T('ure v urnikih dijakov: {lessons}', { lessons: d.lessons })].filter(Boolean).join(', ')})`;

// The round's period: Monday–Friday days are added for dates the old period didn't cover (a day deleted inside the
// period stays deleted), days outside it are removed. Removing days that hold slots or timetable hours needs
// confirmed = true (else the answer is { confirm, message } and nothing changes) and saves the database to data/backups/ first.
route('PUT', '/api/day-range', (_, body) => {
  const start = isoDate('Začetek')(body.start), end = isoDate('Konec')(body.end);
  if (end < start) throw new HttpError(400, T('Konec mora biti na ali po začetku'));
  if ((Date.parse(end) - Date.parse(start)) / 86400e3 > MAX_SPAN_DAYS) throw new HttpError(400, T('Obdobje je lahko dolgo največ {n} dni', { n: MAX_SPAN_DAYS }));
  const old = dayRange(currentDb());
  const remove = q('SELECT id, label, date FROM day WHERE date IS NULL OR date < $1 OR date > $2 ORDER BY sort_order', [start, end])
    .map(d => ({ ...d, ...dayUse(d.id) }));
  const used = remove.filter(d => d.options || d.lessons);
  if (used.length && !body.confirmed)   // nothing saved: the page asks and sends it again (200, so no console error)
    return { confirm: true, message: T('Ti dnevi so izven obdobja in imajo podatke, ki bodo izbrisani: {days}.', { days: used.map(dayDesc).join('; ') }) };
  const backup = used.length ? backupCurrent('pred-spremembo-dni') : null;
  const have = new Set(q('SELECT date FROM day WHERE date IS NOT NULL').map(d => d.date));
  const covered = d => old.start && old.end && d >= old.start && d <= old.end;
  const add = schoolDays(start, end).filter(d => !have.has(d) && !covered(d));
  return tx(() => {
    for (const d of remove) q('DELETE FROM day WHERE id = $1', [d.id]);
    for (const d of add) q('INSERT INTO day(label, date) VALUES ($1, $1)', [d]);
    setSetting(currentDb(), 'start_date', start);
    setSetting(currentDb(), 'end_date', end);
    relabelDays(currentDb());
    return { ...dayRange(currentDb()), added: add, removed: remove.map(d => d.label), backup };
  });
});

const inRange = date => {
  const { start, end } = dayRange(currentDb());
  if (start && end && (date < start || date > end)) throw new HttpError(400, T('Dan mora biti znotraj obdobja predstavitev (najprej razširi obdobje)'));
  if (one('SELECT 1 AS x FROM day WHERE date = $1', [date])) throw new HttpError(400, T('Ta dan že obstaja'));
  return date;
};
// One day (e.g. one deleted earlier, or a Saturday); the date of a day can be changed, its slots and hours move with it
route('POST', '/api/days', (_, body) => tx(() => {
  const date = inRange(isoDate('Dan')(body.date));
  const row = one('INSERT INTO day(label, date) VALUES ($1, $1) RETURNING id', [date]);
  relabelDays(currentDb());
  return one('SELECT id, label, date FROM day WHERE id = $1', [row.id]);
}));
route('PATCH', '/api/days/:id', ({ id }, body) => tx(() => {
  const date = inRange(isoDate('Dan')(body.date));
  if (!one('UPDATE day SET date = $2 WHERE id = $1 RETURNING id', [int(id), date])) throw new HttpError(404, T('Dan ne obstaja'));
  relabelDays(currentDb());
  return one('SELECT id, label, date FROM day WHERE id = $1', [int(id)]);
}));
route('GET', '/api/days/:id/use', ({ id }) => dayUse(int(id)));
route('DELETE', '/api/days/:id', ({ id }) => tx(() => {
  q('DELETE FROM day WHERE id = $1', [int(id)]);
  relabelDays(currentDb());
  return { ok: true };
}));

// ---- stanja: label, colour, potrjeno, opravljeno ----
route('POST', '/api/stanja', (_, body) =>
  one('INSERT INTO stanje(label, sort_order) VALUES ($1, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM stanje)) RETURNING *', [required('stanje')(body.label)]));
route('PATCH', '/api/stanja/:label', ({ label }, body) => {
  const row = one(...updateSql('stanje', body, { color, confirmed: bool, done: bool }, 'label = $1', [label]));
  if (!row) throw new HttpError(404, T('Stanje ne obstaja'));
  return row;
});
route('DELETE', '/api/stanja/:label', ({ label }) => { q('DELETE FROM stanje WHERE label = $1', [label]); return { ok: true }; });

// ---- Discord (daily message with the day's presentations, src/discord.js) ----
route('GET', '/api/discord', () => ({ ...discordConfig(), days: daysWithDates() }));
route('PUT', '/api/discord', (_, body) => saveDiscordConfig(body));
// Where the webhook in use posts (webhook name, server, channel; src/discord.js webhookInfo), loaded separately so the
// page doesn't wait for Discord
route('GET', '/api/discord/webhook', () => webhookInfo());
// Test: post a day's presentations now (day_id, default today; a day without presentations says so). The URL in the
// body, if given, is tried without saving it.
// The day's slots compared with v.sync.si (what the daily message will say), nothing is posted; ?day_id=, default today
route('GET', '/api/discord/check', (_, __, query) => {
  const days = daysWithDates(), today = localNow().slice(0, 10), id = int(query.get('day_id'));
  const day = id ? days.find(d => d.id === id) : days.find(d => d.iso === today);
  if (!day) throw new HttpError(404, id ? T('Dan ne obstaja') : T('Danes ni dneva predstavitev'));
  return previewCheck(day);
});
route('POST', '/api/discord/test', async (_, body) => {
  const days = daysWithDates(), today = localNow().slice(0, 10);
  const day = body.day_id ? days.find(d => d.id === int(body.day_id)) : days.find(d => d.iso === today);
  if (body.day_id && !day) throw new HttpError(404, T('Dan ne obstaja'));
  const url = (!STAGING && checkWebhook(body.url)) || webhookUrl();   // staging: only the environment's webhook
  return sendDay(day || { id: -1, label: inContentLang(() => T('danes ({date})', { date: shortDate(today, contentLang()) })) }, { test: true, url });
});

// '!' comments (Discord alert 10 minutes before the presentation): when each goes out, whether it is due now and when it
// was sent. "Now" is the simulated time on a staging page (?time=), so the list shows what the scheduler would do then.
const alertRow = a => ({ key: a.key, code: a.code, day_label: a.day_label, date: a.date, period: a.period,
  start_time: a.time.start_time, end_time: a.time.end_time, comment: a.comment, at: a.at, due: a.due, sent_at: a.sent_at });
route('GET', '/api/discord/alerts', () => ({ now: localNow(), alerts: alertList().map(alertRow) }));
// Test: post alerts now, marked as tests and not recorded (the real one still goes out on time). { key } = that alert,
// otherwise every alert due at "now" (the simulated time on staging). The URL in the body is tried without saving it.
route('POST', '/api/discord/alerts/test', async (_, body) => {
  const all = alertList();
  const list = body.key ? all.filter(a => a.key === body.key) : all.filter(a => a.due);
  if (body.key && !list.length) throw new HttpError(404, T('Tega opozorila ni več (komentar ali termin se je spremenil)'));
  const url = (!STAGING && checkWebhook(body.url)) || webhookUrl();
  for (const a of list) await sendAlertTest(a, url);
  return { now: localNow(), sent: list.map(alertRow) };
});
