// Presenters of a class, and "pripravljen manjkati" (willing students are put on the presentations held in that hour)
import { HttpError } from './http.js';
import { one, q, settings, tx } from './store.js';
import { T } from './i18n.js';

const count = code => one('SELECT count(*) AS n FROM presenter WHERE class_code = $1', [code]).n;
const insert = (code, student) => one(`INSERT INTO presenter(class_code, position, student_name)
  VALUES ($1, (SELECT COALESCE(MAX(position), 0) + 1 FROM presenter WHERE class_code = $1), $2) RETURNING *`, [code, student]);

// A new presenter row (student may be null = empty row to fill in), at most max_presenters per class
export function addPresenter(code, student) {
  const max = settings().max_presenters;
  if (count(code) >= max) throw new HttpError(400, T('Oddelek ima že največ predavateljev ({max}) — mejo spremeniš v Nastavitvah', { max }));
  return insert(code, student);
}

// Put willing students on the presentations of their hour (the class's chosen slot): for one student's hour
// ({ student, day, period }) or for one class whose slot changed ({ classCode }) — never more, so a presenter
// removed by hand is not put back by unrelated changes. Fills an empty presenter row first.
// Returns { added: class codes (or student names for a class), full: classes that already have max_presenters }.
export function addWilling({ student, day, period, classCode }) {
  const where = classCode ? 'v.code = $1' : 'l.student_name = $1 AND l.day_id = $2 AND l.period = $3';
  const candidates = q(`SELECT v.code, l.student_name FROM student_lesson l
    JOIN v_class_slot v ON v.day_id = l.day_id AND v.period = l.period
    WHERE l.willing = 1 AND ${where}
      AND NOT EXISTS (SELECT 1 FROM presenter p WHERE p.class_code = v.code AND p.student_name = l.student_name)
    ORDER BY v.sort_order, l.student_name`, classCode ? [classCode] : [student, day, period]);
  const max = settings().max_presenters, added = [], full = [];
  for (const c of candidates) {
    const emptyRow = one('SELECT id FROM presenter WHERE class_code = $1 AND student_name IS NULL ORDER BY position, id LIMIT 1', [c.code]);
    if (emptyRow) q('UPDATE presenter SET student_name = $2 WHERE id = $1', [emptyRow.id, c.student_name]);
    else if (count(c.code) >= max) { full.push(c.code); continue; }
    else insert(c.code, c.student_name);
    added.push(classCode ? c.student_name : c.code);
  }
  return { added, full };
}

// A class's slot may change (chosen option, or the day / hour of an option): update() makes the change and returns the
// class row. When the hour really changed, all presenters of the class are taken off and the students willing to miss
// the new hour ("manjkam") are put on. Returns { row, willing: { added, full, removed } } — added / removed are the net
// change (a student willing at both hours is in neither).
const slotOf = code => one('SELECT day_id, period FROM v_class_slot WHERE code = $1', [code]);
export function moveClassSlot(code, update) {
  return tx(() => {
    const before = slotOf(code);
    const row = update();
    if (!row) return { row };
    const cls = row.code ?? row.class_code, after = slotOf(cls);
    const moved = before && after && after.day_id !== null && after.period !== null
      && (before.day_id !== after.day_id || before.period !== after.period);
    if (!moved) return { row, willing: { ...addWilling({ classCode: cls }), removed: [] } };
    const old = q('DELETE FROM presenter WHERE class_code = $1 RETURNING student_name', [cls]).map(r => r.student_name).filter(Boolean);
    const { added, full } = addWilling({ classCode: cls });
    return { row, willing: { added: added.filter(n => !old.includes(n)), full, removed: old.filter(n => !added.includes(n)) } };
  });
}

// No longer willing to miss that hour → off the presentations held then. Returns the class codes.
export const removeWilling = (student, day, period) =>
  q(`DELETE FROM presenter WHERE student_name = $1 AND class_code IN
     (SELECT code FROM v_class_slot WHERE day_id = $2 AND period = $3) RETURNING class_code`, [student, day, period]).map(r => r.class_code);
