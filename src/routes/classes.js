// Classes (sheet "Profesorji(editstanje)"): slots, chosen option, stanje — and their presenters (sheet "Predstavitve(editdijaki)")
import { HttpError, int, required, route, text, updateSql } from '../http.js';
import { addMissingTeachers, one, q, settings, teacherNames, tx } from '../store.js';
import { addPresenter, addWilling, moveClassSlot } from '../presenters.js';
import { backupCurrent } from '../rounds.js';
import { classHourSlots, classLessons, sameClass } from '../vsync.js';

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
  if (!codes.length) throw new HttpError(400, 'Ni oddelkov za dodajanje');
  if (codes.length > 1000) throw new HttpError(400, 'Preveč oddelkov naenkrat (največ 1000)');
  const created = [], existing = [];
  tx(() => { for (const code of codes) (q(insertClass + ' ON CONFLICT DO NOTHING RETURNING code', [code]).length ? created : existing).push(code); });
  return { created, existing };
});

const option = v => {
  const n = int(v), max = settings().max_alternatives;
  if (n !== null && (n < 0 || n > max)) throw new HttpError(400, `Opcija mora biti med 0 in ${max}`);
  return n;
};
// Rename, stanje, chosen option. A new chosen option moves the class to another hour: all presenters are taken off and
// the students willing to miss the new hour ("manjkam") put on.
route('PATCH', '/api/classes/:code', ({ code }, body) => {
  const update = () => one(...updateSql('class', body, { code: required('oddelek'), stanje: text, chosen_option: option }, 'code = $1', [code]));
  const { row, willing } = 'chosen_option' in body ? moveClassSlot(code, update) : { row: update() };
  if (!row) throw new HttpError(404, 'Oddelek ne obstaja');
  return { ...row, willing };
});
route('DELETE', '/api/classes/:code', ({ code }) => { q('DELETE FROM class WHERE code = $1', [code]); return { ok: true }; });

// "Opravljeno" (Minili termini): the class gets the first stanje marked opravljeno
route('POST', '/api/classes/:code/done', ({ code }) => {
  const st = one('SELECT label FROM stanje WHERE done = 1 ORDER BY sort_order, label LIMIT 1');
  if (!st) throw new HttpError(400, 'Nobeno stanje ni označeno kot opravljeno — označi ga v Nastavitvah → Stanja');
  const row = one('UPDATE class SET stanje = $2 WHERE code = $1 RETURNING code, stanje', [code, st.label]);
  if (!row) throw new HttpError(404, 'Oddelek ne obstaja');
  return row;
});

// ---- slot options (primarna opcija + alternative) ----
route('PUT', '/api/classes/:code/options/:n', ({ code, n }, body) => {
  const no = int(n), { max_alternatives, max_periods } = settings();
  if (no === null || no < 0 || no > max_alternatives) throw new HttpError(400, `Opcija mora biti med 0 in ${max_alternatives}`);
  const period = int(body.period);
  if (period !== null && (period < 0 || period > max_periods)) throw new HttpError(400, `Ura mora biti med 0 in ${max_periods}`);
  const { row, willing } = moveClassSlot(code, () => one(`INSERT INTO slot_option(class_code, option_no, day_id, period, room, subject, teacher)
    VALUES ($1, $2, $3, $4, $5, $6, $7)
    ON CONFLICT (class_code, option_no) DO UPDATE SET day_id = $3, period = $4, room = $5, subject = $6, teacher = $7
    RETURNING *`, [code, no, int(body.day_id), period, text(body.room), text(body.subject), text(body.teacher)]));
  return { ...row, willing };
});

// Room / subject / teacher of a slot from the class's own timetable on v.sync.si (day + period must be set).
// Parallel groups give "A / B" and no teacher; a free hour gives "/".
route('POST', '/api/classes/:code/options/:n/fill', async ({ code, n }) => {
  const o = one('SELECT * FROM slot_option WHERE class_code = $1 AND option_no = $2', [code, int(n)]);
  if (!o || o.day_id === null || o.period === null) throw new HttpError(400, 'Najprej izberi dan in uro');
  const day = q('SELECT id, label FROM day WHERE id = $1', [o.day_id]);
  let result;
  try { result = await classLessons(code, day, teacherNames()); } catch (e) { throw new HttpError(502, e.message); }
  if (result.unknownDays.length) throw new HttpError(400, `Dan "${day[0].label}" nima datuma, ki bi ga našel na v.sync.si`);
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
// (primarna, then alternative 1, 2 …). Filled options are never changed; a RUR already in an option is skipped.
// The database is saved to data/backups/ first.
route('POST', '/api/classes/import-rur', async () => {
  const days = q('SELECT id, label, sort_order FROM day ORDER BY sort_order, id');
  if (!days.length) throw new HttpError(400, 'Najprej dodaj dneve predstavitev v Nastavitvah');
  let r;
  try { r = await classHourSlots(days, teacherNames()); } catch (e) { throw new HttpError(502, e.message); }
  if (r.unknownDays.length === days.length) throw new HttpError(400, `Nobenega dneva ni bilo mogoče najti na v.sync.si (${r.unknownDays.join(', ')})`);
  const { max_alternatives, max_periods } = settings();
  const dayOrder = new Map(days.map((d, i) => [d.id, i]));
  r.slots.sort((a, b) => dayOrder.get(a.day_id) - dayOrder.get(b.day_id) || a.period - b.period);
  const backup = backupCurrent('pred-uvozom-rur');
  const out = tx(() => {
    const classes = q('SELECT code FROM class ORDER BY sort_order, code').map(c => c.code);
    const res = { added: [], existing: 0, full: [], tooLate: [], noRur: [], unknownClasses: [], addedTeachers: [], willing: [] };
    const used = new Set();
    for (const code of classes) {
      const mine = r.slots.filter(s => sameClass(s.className, code));
      mine.forEach(s => used.add(s));
      if (!mine.length) { res.noRur.push(code); continue; }
      const options = q('SELECT * FROM slot_option WHERE class_code = $1', [code]);
      const isEmpty = n => { const o = options.find(x => x.option_no === n);
        return !o || [o.day_id, o.period, o.room, o.subject, o.teacher].every(v => v === null); };
      let changed = false;
      for (const s of mine) {
        if (options.some(o => o.day_id === s.day_id && o.period === s.period)) { res.existing++; continue; }
        const label = `${code} ${days.find(d => d.id === s.day_id).label} ${s.period}. ura`;
        if (s.period > max_periods) { res.tooLate.push(label); continue; }
        const n = Array.from({ length: max_alternatives + 1 }, (_, i) => i).find(isEmpty);
        if (n === undefined) { res.full.push(label); continue; }
        res.addedTeachers.push(...addMissingTeachers([s]));
        const row = one(`INSERT INTO slot_option(class_code, option_no, day_id, period, room, subject, teacher)
          VALUES ($1, $2, $3, $4, $5, 'RUR', $6)
          ON CONFLICT (class_code, option_no) DO UPDATE SET day_id = $3, period = $4, room = $5, subject = 'RUR', teacher = $6
          RETURNING *`, [code, n, s.day_id, s.period, s.room, s.teacher]);
        const i = options.findIndex(o => o.option_no === n);
        if (i >= 0) options[i] = row; else options.push(row);
        res.added.push({ code, option_no: n, day: days.find(d => d.id === s.day_id).label, period: s.period, room: s.room, teacher: s.teacher });
        changed = true;
      }
      if (changed) res.willing.push(...addWilling({ classCode: code }).added.map(name => `${code}: ${name}`));
    }
    res.unknownClasses = [...new Set(r.slots.filter(s => !used.has(s)).map(s => s.className))].sort();
    return res;
  });
  return { ...out, unknownDays: r.unknownDays, backup };
});

// ---- presenters (their class, razrednik, subject, teacher, Jaka and Opravičilo come from the student — v_presenter) ----
route('POST', '/api/presenters', (_, body) => addPresenter(required('oddelek')(body.class_code), text(body.student_name)));
route('PATCH', '/api/presenters/:id', ({ id }, body) => {
  const row = one(...updateSql('presenter', body, { student_name: text, position: int }, 'id = $1', [int(id)]));
  if (!row) throw new HttpError(404, 'Predavatelj ne obstaja');
  return row;
});
route('DELETE', '/api/presenters/:id', ({ id }) => { q('DELETE FROM presenter WHERE id = $1', [int(id)]); return { ok: true }; });
