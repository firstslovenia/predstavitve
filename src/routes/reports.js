// Read-only views of the spreadsheet's formula sheets, and Minili termini
import { route } from '../http.js';
import { q } from '../store.js';
import { localNow } from '../config.js';
import { labelToIso } from '../vsync.js';

// Sheet "Urnik": which class presents when
route('GET', '/api/schedule', () =>
  q(`SELECT code, day_id, period, room, teacher, status, n_presenters
     FROM v_class WHERE day_id IS NOT NULL AND period IS NOT NULL ORDER BY sort_order`));

// Sheet "UrnikDijaka": one student's presentations (vsi = 'Ne': only hours with Jaka = 1)
route('GET', '/api/student-schedule', (_, __, query) =>
  q(`SELECT class_code, day_id, period, room, profesor, jaka, n_presenters, status
     FROM v_presenter
     WHERE name = $1 AND day_id IS NOT NULL AND period IS NOT NULL AND ($2 = 'Da' OR jaka = 1)
     ORDER BY day_sort, period`, [query.get('name') || '', query.get('vsi') || 'Da']));

// Sheet "UrnikOpravičevanje": students a teacher (who = Profesor) or razrednik (who = Razrednik) must excuse
export function excuses(who, teacher, vsi = 'Da') {
  const asProf = who === 'Profesor';
  const col = asProf ? 'profesor' : 'razrednik', other = asProf ? 'razrednik' : 'profesor';
  return q(`SELECT name, student_class, day_label, period, subject_at_hour, ${other} AS other_teacher,
                   CASE WHEN n_presenters > 2 THEN 1 WHEN n_presenters = 2 THEN 2 ELSE 3 END AS priority,
                   class_code, n_presenters, status
            FROM v_presenter
            WHERE ${col} = $1 AND subject_at_hour IS NOT '/' AND ($2 = 'Da' OR jaka = 1) AND profesor IS NOT class_teacher
            ORDER BY day_sort, period, name`, [teacher || '', vsi]);
}
route('GET', '/api/excuses', (_, __, query) =>
  excuses(query.get('who') || 'Profesor', query.get('teacher'), query.get('vsi') || 'Da'));

// Sheet "UrnikProfesorja": presentations held in a teacher's lessons
export const teacherSchedule = teacher =>
  q(`SELECT code, day_label, period, room, subject, stanje, status
     FROM v_class WHERE teacher = $1 ORDER BY day_sort, period`, [teacher || '']);
route('GET', '/api/teacher-schedule', (_, __, query) => teacherSchedule(query.get('teacher')));

// Sheet "ProfesorjiZaTepst" (Manjkajoča opravičila): teachers of students with Jaka = 1 but no excuse yet
route('GET', '/api/missing-excuses', () =>
  q(`SELECT profesor, group_concat(name || ' (' || class_code || ', ' || COALESCE(day_label, '?') || ' '
              || COALESCE(CAST(period AS TEXT), '?') || '. ura)', '; ' ORDER BY day_sort, period) AS students
     FROM v_presenter
     WHERE jaka = 1 AND opravicilo IS NOT 1 AND profesor IS NOT NULL
     GROUP BY profesor ORDER BY profesor`));

// Minili termini: classes whose chosen slot has ended (day label's date + the period's end time, server's local time)
export function passedSlots() {
  const now = localNow(), today = now.slice(0, 10);
  const times = new Map(q('SELECT period, start_time, end_time FROM period_time').map(t => [t.period, t]));
  const rows = q(`SELECT v.code, v.sort_order, v.day_label, v.day_sort, v.period, v.room, v.subject, v.teacher, v.stanje,
      v.n_presenters, v.status, COALESCE(s.done, 0) AS done,
      (SELECT group_concat(p.student_name, ', ') FROM presenter p WHERE p.class_code = v.code AND p.student_name IS NOT NULL) AS presenters
    FROM v_class v LEFT JOIN stanje s ON s.label = v.stanje
    WHERE v.day_id IS NOT NULL AND v.period IS NOT NULL`);
  const out = [];
  for (const r of rows) {
    const date = labelToIso(r.day_label, today);
    if (!date) continue;   // a day label without a date
    const t = times.get(r.period) || {};
    if (`${date}T${t.end_time || '23:59'}` > now) continue;
    out.push({ ...r, date, start_time: t.start_time || null, end_time: t.end_time || null });
  }
  return out.sort((a, b) => (a.date + (a.start_time || '')).localeCompare(b.date + (b.start_time || '')) || a.sort_order - b.sort_order);
}
route('GET', '/api/passed', () => passedSlots());
