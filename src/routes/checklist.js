// Checklist profesorjev: three lists of teachers to write to, each with a tick per teacher (kept in teacher_check)
import { HttpError, bool, route } from '../http.js';
import { q } from '../store.js';

// Only presentations with a chosen slot (day + period) count. Razredniki and lesson teachers follow Opravičevanje
// (vsi = Da): a presenter with a free hour ('/') needs no excuse, and a lesson that is the presentation itself is skipped,
// so a teacher's link opens a non-empty Opravičevanje / Urnik profesorja.
const CATEGORIES = {
  // teachers whose lesson the presentation is held in (Urnik profesorja)
  predstavitve: `SELECT teacher, code AS class_code, day_label, period, subject, NULL AS student, NULL AS student_class
    FROM v_class WHERE teacher IS NOT NULL AND day_id IS NOT NULL AND period IS NOT NULL ORDER BY day_sort, period, sort_order`,
  // razredniki of the presenters (Opravičevanje, Razrednik)
  razredniki: `SELECT razrednik AS teacher, class_code, day_label, period, subject_at_hour AS subject, name AS student, student_class
    FROM v_presenter WHERE razrednik IS NOT NULL AND day_id IS NOT NULL AND period IS NOT NULL
      AND subject_at_hour IS NOT '/' AND profesor IS NOT class_teacher ORDER BY day_sort, period, name`,
  // teachers the presenters have a lesson with at the presentation's hour (Opravičevanje, Profesor)
  ure: `SELECT profesor AS teacher, class_code, day_label, period, subject_at_hour AS subject, name AS student, student_class
    FROM v_presenter WHERE profesor IS NOT NULL AND day_id IS NOT NULL AND period IS NOT NULL
      AND subject_at_hour IS NOT '/' AND profesor IS NOT class_teacher ORDER BY day_sort, period, name`,
};
const category = c => { if (!(c in CATEGORIES)) throw new HttpError(400, T('Neznana kategorija: {c}', { c })); return c; };

// { predstavitve: [{ teacher, checked, items: [{ class_code, day_label, period, subject, student, student_class }] }], razredniki, ure }
route('GET', '/api/checklist', () => {
  const out = {};
  for (const [cat, sql] of Object.entries(CATEGORIES)) {
    const checked = new Set(q('SELECT teacher FROM teacher_check WHERE category = $1', [cat]).map(r => r.teacher));
    const byTeacher = new Map();
    for (const { teacher, ...item } of q(sql)) {
      if (!byTeacher.has(teacher)) byTeacher.set(teacher, { teacher, checked: checked.has(teacher), items: [] });
      byTeacher.get(teacher).items.push(item);
    }
    out[cat] = [...byTeacher.values()].sort((a, b) => a.teacher.localeCompare(b.teacher, 'sl'));
  }
  return out;
});

route('PUT', '/api/checklist/:category/:teacher', ({ category: c, teacher }, body) => {
  if (bool(body.checked)) q('INSERT INTO teacher_check(category, teacher) VALUES ($1, $2) ON CONFLICT DO NOTHING', [category(c), teacher]);
  else q('DELETE FROM teacher_check WHERE category = $1 AND teacher = $2', [category(c), teacher]);
  return { category: c, teacher, checked: bool(body.checked) };
});

// Ponastavi: untick every teacher of a category
route('DELETE', '/api/checklist/:category', ({ category: c }) => ({ removed: q('DELETE FROM teacher_check WHERE category = $1 RETURNING teacher', [category(c)]).length }));
