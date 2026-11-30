// Classes (sheet "Profesorji(editstanje)"): slots, chosen option, stanje — and their presenters (sheet "Predstavitve(editdijaki)")
import { HttpError, int, required, route, text, updateSql } from '../http.js';
import { addMissingTeachers, one, q, settings, teacherNames, tx } from '../store.js';
import { addPresenter, addWilling } from '../presenters.js';
import { classLessons } from '../vsync.js';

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
// Rename, stanje, chosen option. A new chosen option puts willing students of that hour on the class.
route('PATCH', '/api/classes/:code', ({ code }, body) => {
  const row = one(...updateSql('class', body, { code: required('oddelek'), stanje: text, chosen_option: option }, 'code = $1', [code]));
  if (!row) throw new HttpError(404, 'Oddelek ne obstaja');
  return { ...row, willing: 'chosen_option' in body ? addWilling({ classCode: row.code }) : undefined };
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
  const row = one(`INSERT INTO slot_option(class_code, option_no, day_id, period, room, subject, teacher)
    VALUES ($1, $2, $3, $4, $5, $6, $7)
    ON CONFLICT (class_code, option_no) DO UPDATE SET day_id = $3, period = $4, room = $5, subject = $6, teacher = $7
    RETURNING *`, [code, no, int(body.day_id), period, text(body.room), text(body.subject), text(body.teacher)]);
  return { ...row, willing: addWilling({ classCode: code }) };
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

// ---- presenters (their class, razrednik, subject, teacher, Jaka and Opravičilo come from the student — v_presenter) ----
route('POST', '/api/presenters', (_, body) => addPresenter(required('oddelek')(body.class_code), text(body.student_name)));
route('PATCH', '/api/presenters/:id', ({ id }, body) => {
  const row = one(...updateSql('presenter', body, { student_name: text, position: int }, 'id = $1', [int(id)]));
  if (!row) throw new HttpError(404, 'Predavatelj ne obstaja');
  return row;
});
route('DELETE', '/api/presenters/:id', ({ id }) => { q('DELETE FROM presenter WHERE id = $1', [int(id)]); return { ok: true }; });
