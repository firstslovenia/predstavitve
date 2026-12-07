// Classes (sheet "Profesorji(editstanje)"): slots, chosen option, stanje — and their presenters (sheet "Predstavitve(editdijaki)")
import { HttpError, int, required, route, text, updateSql } from '../http.js';
import { addMissingTeachers, one, q, SETTINGS, settings, teacherNames, tx } from '../store.js';
import { addPresenter, addWilling, moveClassSlot } from '../presenters.js';
import { backupCurrent } from '../rounds.js';
import { applyPlan, makePlan } from '../planner.js';
import { classHourSlots, classLessons, classSlots, dayTimetable, sameClass } from '../vsync.js';
import { T } from '../i18n.js';

// Each class with its status (v_class), all its options and its presenters (v_presenter)
route('GET', '/api/classes', () => {
  const classes = q('SELECT * FROM v_class ORDER BY sort_order, code');
  const options = q('SELECT * FROM slot_option ORDER BY class_code, option_no');
  const presenters = q('SELECT * FROM v_presenter ORDER BY class_code, position, id');
  const n = settings().max_alternatives + 1;
  for (const c of classes) {
    c.options = Array.from({ length: n }, (_, i) => options.find(o => o.class_code === c.code && o.option_no === i) || { option_no: i });
    c.presenters = presenters.filter(p => p.class_code === c.code);
  }
  return classes;
});

// A new class starts with the first stanje
const insertClass = `INSERT INTO class(code, sort_order, stanje)
  VALUES ($1, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM class), (SELECT label FROM stanje ORDER BY sort_order, label LIMIT 1))`;
route('POST', '/api/classes', (_, body) => one(insertClass + ' RETURNING *', [required('oddelek')(body.code)]));
// Many at once (generator in Nastavitve → Oddelki); existing codes are skipped
route('POST', '/api/classes/bulk', (_, body) => {
  const codes = [...new Set((Array.isArray(body.codes) ? body.codes : []).map(text).filter(Boolean))];
  if (!codes.length) throw new HttpError(400, T('Ni oddelkov za dodajanje'));
  if (codes.length > 1000) throw new HttpError(400, T('Preveč oddelkov naenkrat (največ 1000)'));
  const created = [], existing = [];
  tx(() => { for (const code of codes) (q(insertClass + ' ON CONFLICT DO NOTHING RETURNING code', [code]).length ? created : existing).push(code); });
  return { created, existing };
});

const option = v => {
  const n = int(v), max = settings().max_alternatives;
  if (n !== null && (n < 0 || n > max)) throw new HttpError(400, T('Opcija mora biti med 0 in {max}', { max }));
  return n;
};
// Rename, stanje, chosen option. A new chosen option moves the class to another hour: all presenters are taken off and
// the students willing to miss the new hour ("manjkam") put on.
route('PATCH', '/api/classes/:code', ({ code }, body) => {
  const update = () => one(...updateSql('class', body, { code: required('oddelek'), stanje: text, chosen_option: option }, 'code = $1', [code]));
  const { row, willing } = 'chosen_option' in body ? moveClassSlot(code, update) : { row: update() };
  if (!row) throw new HttpError(404, T('Oddelek ne obstaja'));
  return { ...row, willing };
});
route('DELETE', '/api/classes/:code', ({ code }) => { q('DELETE FROM class WHERE code = $1', [code]); return { ok: true }; });

// "Opravljeno" (Minili termini): the class gets the first stanje marked opravljeno
route('POST', '/api/classes/:code/done', ({ code }) => {
  const st = one('SELECT label FROM stanje WHERE done = 1 ORDER BY sort_order, label LIMIT 1');
  if (!st) throw new HttpError(400, T('Nobeno stanje ni označeno kot opravljeno — označi ga v Nastavitvah → Stanja'));
  const row = one('UPDATE class SET stanje = $2 WHERE code = $1 RETURNING code, stanje', [code, st.label]);
  if (!row) throw new HttpError(404, T('Oddelek ne obstaja'));
  return row;
});

// ---- slot options (primarna opcija + alternative) ----
const commentText = v => {
  const s = text(v);
  if (s && s.length > 1000) throw new HttpError(400, T('Komentar je predolg (največ 1000 znakov)'));
  return s;
};
route('PUT', '/api/classes/:code/options/:n', ({ code, n }, body) => {
  const no = int(n), { max_alternatives, max_periods } = settings();
  if (no === null || no < 0 || no > max_alternatives) throw new HttpError(400, T('Opcija mora biti med 0 in {max}', { max: max_alternatives }));
  const period = int(body.period);
  if (period !== null && (period < 0 || period > max_periods)) throw new HttpError(400, T('Ura mora biti med 0 in {max}', { max: max_periods }));
  // comment: only changed when the body has it ('!…' = Discord alert 10 minutes before the presentation)
  const comment = 'comment' in body ? commentText(body.comment) : undefined;
  const { row, willing } = moveClassSlot(code, () => one(`INSERT INTO slot_option(class_code, option_no, day_id, period, room, subject, teacher, comment)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    ON CONFLICT (class_code, option_no) DO UPDATE SET day_id = $3, period = $4, room = $5, subject = $6, teacher = $7,
      comment = CASE WHEN $9 THEN $8 ELSE comment END
    RETURNING *`, [code, no, int(body.day_id), period, text(body.room), text(body.subject), text(body.teacher), comment ?? null, comment !== undefined ? 1 : 0]));
  return { ...row, willing };
});

// Room / subject / teacher of a slot from the class's own timetable on v.sync.si (day + period must be set).
// Parallel groups give "A / B" and no teacher; a free hour gives "/".
route('POST', '/api/classes/:code/options/:n/fill', async ({ code, n }) => {
  const o = one('SELECT * FROM slot_option WHERE class_code = $1 AND option_no = $2', [code, int(n)]);
  if (!o || o.day_id === null || o.period === null) throw new HttpError(400, T('Najprej izberi dan in uro'));
  const day = q('SELECT id, label, date FROM day WHERE id = $1', [o.day_id]);
  let result;
  try { result = await classLessons(code, day, teacherNames()); } catch (e) { throw new HttpError(502, e.message); }
  if (result.unknownDays.length) throw new HttpError(400, T('Dan "{day}" nima datuma, ki bi ga našel na v.sync.si', { day: day[0].label }));
  const opts = result.lessons.find(l => l.period === o.period)?.options || [];
  const addedTeachers = addMissingTeachers(opts);
  const uniq = a => [...new Set(a.filter(Boolean))];
  const teachers = uniq(opts.map(x => x.teacher));
  const fill = opts.length
    ? { room: uniq(opts.map(x => x.room)).join(' / ') || null, subject: uniq(opts.map(x => x.subject)).join(' / '), teacher: teachers.length === 1 ? teachers[0] : null }
    : { room: null, subject: '/', teacher: null };
  const row = one('UPDATE slot_option SET room = $3, subject = $4, teacher = $5 WHERE class_code = $1 AND option_no = $2 RETURNING *',
    [code, o.option_no, fill.room, fill.subject, fill.teacher]);
  return { ...row, groups: opts.length > 1 ? opts.length : 0, free: !opts.length, addedTeachers };
});

// Razredne ure (RUR) of all classes from v.sync.si: every RUR on our days goes into the class's first empty option
// (primarna, then alternative 1, 2 …). Optionally the lessons of chosen other subjects (where a presentation is possible
// too) follow as extra alternatives, after the RURs, in time order. Filled options are never changed; a slot already in an
// option is skipped.
const subjectList = v => [...new Set((Array.isArray(v) ? v : []).map(text).filter(Boolean))];
// v.sync.si slots of our days: RURs and (when wanted) every lesson; null = not read
async function rurSource(withLessons) {
  const days = q('SELECT id, label, date, sort_order FROM day ORDER BY date IS NULL, date, sort_order, id');
  if (!days.length) throw new HttpError(400, T('Najprej dodaj dneve predstavitev v Nastavitvah'));
  let r, all = null;
  try {
    r = await classHourSlots(days, teacherNames());
    if (withLessons) all = await classSlots(days, teacherNames());
  } catch (e) { throw new HttpError(502, e.message); }
  if (r.unknownDays.length === days.length) throw new HttpError(400, T('Nobenega dneva ni bilo mogoče najti na v.sync.si ({days})', { days: r.unknownDays.join(', ') }));
  const dayOrder = new Map(days.map((d, i) => [d.id, i]));
  const byTime = (a, b) => dayOrder.get(a.day_id) - dayOrder.get(b.day_id) || a.period - b.period;
  r.slots.sort(byTime);
  all?.slots.sort(byTime);
  return { days, rur: r.slots, lessons: all?.slots.filter(s => !s.rur && s.subject) || [], unknownDays: r.unknownDays };
}

// GET /api/classes/rur-subjects — the subjects taught in our classes on our days (RUR left out), for the menu where
// the ones a presentation can also go to are ticked: [{ subject, long, classes, slots }]
route('GET', '/api/classes/rur-subjects', async () => {
  const { lessons, unknownDays } = await rurSource(true);
  const codes = q('SELECT code FROM class ORDER BY sort_order, code').map(c => c.code);
  const subjects = new Map();
  for (const s of lessons) {
    const code = codes.find(c => sameClass(s.className, c));
    if (!code) continue;
    if (!subjects.has(s.subject)) subjects.set(s.subject, { subject: s.subject, long: s.subjects.map(x => x.long).filter(Boolean).join(' / '), classes: new Set(), slots: 0 });
    const x = subjects.get(s.subject);
    x.classes.add(code); x.slots++;
  }
  return {
    subjects: [...subjects.values()].map(x => ({ ...x, classes: x.classes.size })).sort((a, b) => a.subject.localeCompare(b.subject)),
    unknownDays, max_alternatives: settings().max_alternatives,
  };
});

// POST /api/classes/import-rur { subjects: ['MAT', …], preview, raise }
// preview: nothing is written, the answer lists what would be added. raise: Največ alternativ goes up to what is needed
// (at most 10). The database is saved to data/backups/ first.
route('POST', '/api/classes/import-rur', async (_, body) => {
  const subjects = new Set(subjectList(body.subjects));
  const preview = !!body.preview;
  const { days, rur, lessons, unknownDays } = await rurSource(subjects.size > 0);
  const extra = lessons.filter(s => subjects.has(s.subject));
  const { max_periods } = settings();
  const limit = SETTINGS.max_alternatives.max;
  const dayLabel = id => days.find(d => d.id === id).label;

  const run = () => {
    const classes = q('SELECT code FROM class ORDER BY sort_order, code').map(c => c.code);
    let maxAlt = settings().max_alternatives;
    // res.need = the alternatives needed so that everything fits
    const plan = (cap) => {
      const res = { added: [], existing: 0, full: [], tooLate: [], noRur: [], unknownClasses: [], need: 0 };
      const used = new Set();
      for (const code of classes) {
        const mine = rur.filter(s => sameClass(s.className, code)), more = extra.filter(s => sameClass(s.className, code));
        mine.forEach(s => used.add(s)); more.forEach(s => used.add(s));
        if (!mine.length) res.noRur.push(code);
        if (!mine.length && !more.length) continue;
        const options = q('SELECT * FROM slot_option WHERE class_code = $1', [code]);
        const taken = new Set(options.filter(o => [o.day_id, o.period, o.room, o.subject, o.teacher, o.comment].some(v => v !== null)).map(o => o.option_no));
        const slots = options.filter(o => o.day_id !== null && o.period !== null).map(o => `${o.day_id}|${o.period}`);
        for (const s of [...mine.map(x => ({ ...x, subject: 'RUR' })), ...more]) {
          if (slots.includes(`${s.day_id}|${s.period}`)) { res.existing++; continue; }
          const label = `${code} ${dayLabel(s.day_id)} ${s.period}. ura ${s.subject}`;
          if (s.period > max_periods) { res.tooLate.push(label); continue; }
          let n = 0;
          while (taken.has(n)) n++;
          res.need = Math.max(res.need, n);
          taken.add(n); slots.push(`${s.day_id}|${s.period}`);   // also when it doesn't fit, so `need` keeps counting
          if (n > cap) { res.full.push(label); continue; }
          res.added.push({ code, option_no: n, day_id: s.day_id, day: dayLabel(s.day_id), period: s.period, subject: s.subject,
            room: s.room, teacher: s.teacher, apiTeacher: s.apiTeacher, rur: s.subject === 'RUR' });
        }
      }
      res.unknownClasses = [...new Set([...rur, ...extra].filter(s => !used.has(s)).map(s => s.className))].sort();
      return res;
    };
    let res = plan(maxAlt);
    const need = Math.min(res.need, limit);
    const raised = body.raise && need > maxAlt ? need : null;
    if (raised) { res = plan(raised); maxAlt = raised; }
    const out = { ...res, need: res.need, max_alternatives: maxAlt, raised, addedTeachers: [], willing: [] };
    if (preview) return out;
    if (raised) q("INSERT INTO setting(key, value) VALUES ('max_alternatives', $1) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [String(raised)]);
    for (const a of res.added) {
      const t = { teacher: a.teacher, apiTeacher: a.apiTeacher };
      out.addedTeachers.push(...addMissingTeachers([t]));
      a.teacher = t.teacher;
      one(`INSERT INTO slot_option(class_code, option_no, day_id, period, room, subject, teacher)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (class_code, option_no) DO UPDATE SET day_id = $3, period = $4, room = $5, subject = $6, teacher = $7`,
        [a.code, a.option_no, a.day_id, a.period, a.room, a.subject, a.teacher]);
    }
    for (const code of new Set(res.added.map(a => a.code)))
      out.willing.push(...addWilling({ classCode: code }).added.map(name => `${code}: ${name}`));
    return out;
  };
  if (preview) return { ...run(), unknownDays };
  const backup = backupCurrent('pred-uvozom-rur');
  return { ...tx(run), unknownDays, backup };
});

// ---- Kdo lahko manjka: unconfirmed classes at one hour ----
// Classes whose stanje is not potrjeno / opravljeno (or has none) count as "unconfirmed".
const unconfirmedSql = `SELECT v.code, v.stanje, v.chosen_option, v.day_id, v.day_label, v.period, v.room, v.subject, v.teacher
  FROM v_class_slot v LEFT JOIN stanje s ON s.label = v.stanje
  WHERE COALESCE(s.confirmed, 0) = 0 AND COALESCE(s.done, 0) = 0`;
const uniq = a => [...new Set(a.filter(Boolean))];
// One hour of a class on v.sync.si → { room, subject, teacher, apiTeacher, groups, free }
function lessonAt(byPeriod, period) {
  const opts = byPeriod?.get(period)?.lessons || [];
  if (!opts.length) return { room: null, subject: '/', teacher: null, apiTeacher: null, groups: 0, free: true, opts };
  const teachers = uniq(opts.map(x => x.teacher || x.apiTeacher));
  const one1 = opts.length === 1 || teachers.length === 1;
  return { room: uniq(opts.map(x => x.room)).join(' / ') || null, subject: uniq(opts.map(x => x.subject)).join(' / '),
    teacher: one1 ? opts[0].teacher : null, apiTeacher: one1 ? opts[0].apiTeacher : null,
    groups: opts.length > 1 ? opts.length : 0, free: false, opts };
}
async function hourTimetable(dayId, period, codes) {
  const day = one('SELECT id, label, date FROM day WHERE id = $1', [dayId]);
  if (!day) throw new HttpError(404, T('Dan ne obstaja'));
  try {
    const tt = await dayTimetable(day, codes, teacherNames());
    if (!tt) return { day, error: T('Dan "{day}" nima datuma, ki bi ga našel na v.sync.si', { day: day.label }) };
    return { day, lesson: code => tt.classes.get(code) === null ? null : lessonAt(tt.classes.get(code), period) };
  } catch (e) { return { day, error: e.message }; }
}

// GET /api/unconfirmed-at?day_id=&period= — every unconfirmed class with what it has at that hour on v.sync.si
// (lesson: null = class not on v.sync.si), its current chosen slot and the option already set to this hour (if any)
route('GET', '/api/unconfirmed-at', async (_, __, query) => {
  const dayId = int(query.get('day_id')), period = int(query.get('period'));
  if (dayId === null || period === null) throw new HttpError(400, T('Manjka dan ali ura'));
  const classes = q(unconfirmedSql + ' ORDER BY v.sort_order, v.code');
  const options = q('SELECT class_code, option_no FROM slot_option WHERE day_id = $1 AND period = $2', [dayId, period]);
  const filled = q(`SELECT c.code, count(o.option_no) AS used FROM class c
    LEFT JOIN slot_option o ON o.class_code = c.code AND o.option_no < $1
      AND NOT (o.day_id IS NULL AND o.period IS NULL AND o.room IS NULL AND o.subject IS NULL AND o.teacher IS NULL AND o.comment IS NULL)
    GROUP BY c.code`, [settings().max_alternatives + 1]);
  const n = settings().max_alternatives + 1;
  const tt = classes.length ? await hourTimetable(dayId, period, classes.map(c => c.code)) : {};
  return {
    error: tt.error || null,
    classes: classes.map(c => {
      const l = tt.lesson ? tt.lesson(c.code) : undefined;
      if (l) delete l.opts;
      return { ...c, lesson: l,   // undefined: v.sync.si not read (see error), null: class not on v.sync.si
        option_here: options.find(o => o.class_code === c.code)?.option_no ?? null,
        has_empty: (filled.find(f => f.code === c.code)?.used ?? 0) < n };
    }),
  };
});

// POST /api/classes/:code/assign { day_id, period } — make that hour the class's chosen slot: an option already at
// that hour is chosen, otherwise the first empty option gets the hour (room / subject / teacher from v.sync.si) and is
// chosen. Presenters follow as on Termini (moved hour: presenters off, students willing then put on).
route('POST', '/api/classes/:code/assign', async ({ code }, body) => {
  const dayId = int(body.day_id), period = int(body.period), { max_alternatives, max_periods } = settings();
  if (dayId === null || period === null) throw new HttpError(400, T('Manjka dan ali ura'));
  if (period < 0 || period > max_periods) throw new HttpError(400, T('Ura mora biti med 0 in {max}', { max: max_periods }));
  if (!one('SELECT code FROM class WHERE code = $1', [code])) throw new HttpError(404, T('Oddelek ne obstaja'));
  let opt = one('SELECT option_no FROM slot_option WHERE class_code = $1 AND day_id = $2 AND period = $3 ORDER BY option_no LIMIT 1', [code, dayId, period]);
  let fill = null, warning = null;
  if (!opt) {
    const tt = await hourTimetable(dayId, period, [code]);
    const l = tt.lesson?.(code);
    if (tt.error) warning = T('Učilnice, predmeta in učitelja ni bilo mogoče prebrati z v.sync.si ({error}).', { error: tt.error });
    else if (l === null) warning = T('Oddelka {code} ni na v.sync.si — učilnico, predmet in učitelja vpiši na Termini.', { code });
    fill = l || { room: null, subject: null, teacher: null, opts: [] };
  }
  // One transaction (moveClassSlot's): the new option, the chosen option and the presenters
  let addedTeachers = [], created = false;
  const { row, willing } = moveClassSlot(code, () => {
    if (!opt) {
      const used = q('SELECT * FROM slot_option WHERE class_code = $1', [code]);
      const isEmpty = i => { const o = used.find(x => x.option_no === i); return !o || [o.day_id, o.period, o.room, o.subject, o.teacher, o.comment].every(v => v === null); };
      const no = Array.from({ length: max_alternatives + 1 }, (_, i) => i).find(isEmpty);
      if (no === undefined) throw new HttpError(400, T('{code} nima nobene prazne opcije — sprosti eno na Termini ali povečaj "Največ alternativ" v Nastavitvah', { code }));
      addedTeachers = addMissingTeachers(fill.opts || []);
      const teachers = uniq((fill.opts || []).map(x => x.teacher));
      q(`INSERT INTO slot_option(class_code, option_no, day_id, period, room, subject, teacher) VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (class_code, option_no) DO UPDATE SET day_id = $3, period = $4, room = $5, subject = $6, teacher = $7`,
        [code, no, dayId, period, fill.room, fill.subject, teachers.length === 1 ? teachers[0] : null]);
      opt = { option_no: no };
      created = true;
    }
    return one('UPDATE class SET chosen_option = $2 WHERE code = $1 RETURNING *', [code, opt.option_no]);
  });
  const out = { ...row, option_no: opt.option_no, created, addedTeachers, willing };
  return { ...out, warning };
});

// ---- presenters (their class, razrednik, subject, teacher, Jaka and Opravičilo come from the student — v_presenter) ----
route('POST', '/api/presenters', (_, body) => addPresenter(required('oddelek')(body.class_code), text(body.student_name)));
route('PATCH', '/api/presenters/:id', ({ id }, body) => {
  const row = one(...updateSql('presenter', body, { student_name: text, position: int }, 'id = $1', [int(id)]));
  if (!row) throw new HttpError(404, T('Predavatelj ne obstaja'));
  return row;
});
route('DELETE', '/api/presenters/:id', ({ id }) => { q('DELETE FROM presenter WHERE id = $1', [int(id)]); return { ok: true }; });

// ---- Predlagaj razpored (Termini): slots + presenters from the students' timetables (src/planner.js) ----
// POST /api/plan { presenters, moveConfirmed } — a preview, nothing is saved
route('POST', '/api/plan', (_, body) => makePlan({ presenters: int(body.presenters), moveConfirmed: !!body.moveConfirmed }));
// POST /api/plan/apply { fingerprint, presenters, moveConfirmed, withPresenters, classes: [{ code, option_no, presenters }] }
// — the previewed plan, admin only, backup first
route('POST', '/api/plan/apply', (_, body) => {
  if (!text(body.fingerprint)) throw new HttpError(400, T('Najprej ustvari predlog'));
  return applyPlan({ fingerprint: text(body.fingerprint), presenters: int(body.presenters), moveConfirmed: !!body.moveConfirmed,
    withPresenters: body.withPresenters !== false, classes: body.classes });
}, { admin: true });
