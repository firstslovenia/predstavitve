// Nastavitve: rounds, database file, limits, period times, teachers, days, stanja, Discord — and the page metadata
import { FileResponse, HttpError, bool, color, email, hhmm, int, required, route, updateSql } from '../http.js';
import { SETTINGS, one, q, settings, teacherNames, tx } from '../store.js';
import { createRound, currentRound, deleteRound, exportCurrent, importCurrent, listRounds, renameRound } from '../rounds.js';
import { periodTimes } from '../vsync.js';
import { passedSlots } from './reports.js';
import { alertList, checkWebhook, daysWithDates, discordConfig, previewCheck, saveDiscordConfig, sendAlertTest, sendDay, webhookUrl } from '../discord.js';
import { COMMIT, STAGING, localNow, simNow } from '../config.js';
import { currentUser } from '../auth.js';

// Everything the pages need for their dropdowns and headers
route('GET', '/api/meta', () => ({
  round: { id: currentRound().id, name: currentRound().name },
  rounds: listRounds(),
  settings: settings(),
  days: q('SELECT id, label FROM day ORDER BY sort_order, id'),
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
  ...currentUser(),       // user: the proxy's Basic auth login (or null), admin: in ADMIN_USERS (src/auth.js)
}));

// Who the server thinks you are: { user, admin }
route('GET', '/api/me', () => currentUser());

// ---- rounds ----
route('GET', '/api/rounds', () => listRounds());
route('POST', '/api/rounds', (_, body) => createRound(required('ime runde')(body.name), bool(body.students)));
route('PATCH', '/api/rounds/:id', ({ id }, body) => renameRound(id, required('ime runde')(body.name)));
route('DELETE', '/api/rounds/:id', ({ id }) => deleteRound(id));

// ---- the current round's database file ----
route('GET', '/api/db/export', () => { const f = exportCurrent(); return new FileResponse(f.buffer, f.filename); });
route('POST', '/api/db/import', (_, body, query) => importCurrent(body, query.get('confirm') === '1'), { raw: true });

// ---- limits: can't go below what is already in use ----
const IN_USE = {
  max_periods: v => {
    const r = one('SELECT class_code, period FROM slot_option WHERE period > $1 ORDER BY period DESC LIMIT 1', [v]);
    if (r) return `Oddelek ${r.class_code} ima termin v ${r.period}. uri — najprej ga spremeni`;
  },
  max_alternatives: v => {
    const r = one(`SELECT class_code AS code, option_no AS n FROM slot_option WHERE option_no > $1
                     AND (day_id IS NOT NULL OR period IS NOT NULL OR room IS NOT NULL OR subject IS NOT NULL OR teacher IS NOT NULL)
                   UNION ALL SELECT code, chosen_option FROM class WHERE chosen_option > $1 ORDER BY 2 DESC LIMIT 1`, [v]);
    if (r) return `Oddelek ${r.code} uporablja alternativo ${r.n} — najprej jo izprazni`;
    q('DELETE FROM slot_option WHERE option_no > $1', [v]);   // empty options above the new limit
  },
  max_presenters: v => {
    const r = one('SELECT class_code, count(*) AS n FROM presenter GROUP BY class_code HAVING count(*) > $1 ORDER BY n DESC LIMIT 1', [v]);
    if (r) return `Oddelek ${r.class_code} ima ${r.n} predavateljev — najprej jih odstrani`;
  },
};
route('PATCH', '/api/settings', (_, body) => tx(() => {
  for (const [key, raw] of Object.entries(body)) {
    const def = SETTINGS[key];
    if (!def) throw new HttpError(400, `Neznana nastavitev: ${key}`);
    const v = int(raw);
    if (v === null || v < def.min || v > def.max) throw new HttpError(400, `${def.label}: vrednost mora biti med ${def.min} in ${def.max}`);
    const used = IN_USE[key](v);
    if (used) throw new HttpError(400, used);
    q('INSERT INTO setting(key, value) VALUES ($1, $2) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, String(v)]);
  }
  return settings();
}));

// ---- period times ----
route('PUT', '/api/period-times/:period', ({ period }, body) => {
  const p = int(period), max = settings().max_periods;
  if (p === null || p < 0 || p > max) throw new HttpError(400, `Ura mora biti med 0 in ${max}`);
  const start = hhmm('Začetek')(body.start_time), end = hhmm('Konec')(body.end_time);
  if (start && end && end <= start) throw new HttpError(400, 'Konec mora biti po začetku');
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
  if (!row) throw new HttpError(404, `Ni profesorja ${name}`);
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

// ---- presentation days (header of sheet Urnik) ----
route('POST', '/api/days', (_, body) =>
  one('INSERT INTO day(label, sort_order) VALUES ($1, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM day)) RETURNING *', [required('dan')(body.label)]));
route('PATCH', '/api/days/:id', ({ id }, body) =>
  one(...updateSql('day', body, { label: required('dan'), sort_order: int }, 'id = $1', [int(id)])));
route('DELETE', '/api/days/:id', ({ id }) => { q('DELETE FROM day WHERE id = $1', [int(id)]); return { ok: true }; });

// ---- stanja: label, colour, potrjeno, opravljeno ----
route('POST', '/api/stanja', (_, body) =>
  one('INSERT INTO stanje(label, sort_order) VALUES ($1, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM stanje)) RETURNING *', [required('stanje')(body.label)]));
route('PATCH', '/api/stanja/:label', ({ label }, body) => {
  const row = one(...updateSql('stanje', body, { color, confirmed: bool, done: bool }, 'label = $1', [label]));
  if (!row) throw new HttpError(404, 'Stanje ne obstaja');
  return row;
});
route('DELETE', '/api/stanja/:label', ({ label }) => { q('DELETE FROM stanje WHERE label = $1', [label]); return { ok: true }; });

// ---- Discord (daily message with the day's presentations, src/discord.js) ----
route('GET', '/api/discord', () => ({ ...discordConfig(), days: daysWithDates() }));
route('PUT', '/api/discord', (_, body) => saveDiscordConfig(body));
// Test: post a day's presentations now (day_id, default today; a day without presentations says so). The URL in the
// body, if given, is tried without saving it.
// The day's slots compared with v.sync.si (what the daily message will say), nothing is posted; ?day_id=, default today
route('GET', '/api/discord/check', (_, __, query) => {
  const days = daysWithDates(), today = localNow().slice(0, 10), id = int(query.get('day_id'));
  const day = id ? days.find(d => d.id === id) : days.find(d => d.iso === today);
  if (!day) throw new HttpError(404, id ? 'Dan ne obstaja' : 'Danes ni dneva predstavitev');
  return previewCheck(day);
});
route('POST', '/api/discord/test', async (_, body) => {
  const days = daysWithDates(), today = localNow().slice(0, 10);
  const day = body.day_id ? days.find(d => d.id === int(body.day_id)) : days.find(d => d.iso === today);
  if (body.day_id && !day) throw new HttpError(404, 'Dan ne obstaja');
  const url = (!STAGING && checkWebhook(body.url)) || webhookUrl();   // staging: only the environment's webhook
  return sendDay(day || { id: -1, label: `danes (${today.slice(8, 10).replace(/^0/, '')}. ${today.slice(5, 7).replace(/^0/, '')}.)` }, { test: true, url });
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
  if (body.key && !list.length) throw new HttpError(404, 'Tega opozorila ni več (komentar ali termin se je spremenil)');
  const url = (!STAGING && checkWebhook(body.url)) || webhookUrl();
  for (const a of list) await sendAlertTest(a, url);
  return { now: localNow(), sent: list.map(alertRow) };
});
