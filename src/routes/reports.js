// Read-only views of the spreadsheet's formula sheets, and Minili termini
import { route } from '../http.js';
import { q } from '../store.js';
import { localNow } from '../config.js';
import { labelToIso } from '../vsync.js';

// Sheet "Urnik": which class presents when
route('GET', '/api/schedule', () =>
  q(`SELECT code, day_id, period, room, subject, teacher, stanje, comment, status, n_presenters
     FROM v_class WHERE day_id IS NOT NULL AND period IS NOT NULL ORDER BY sort_order`));

// Urnik, clicked hour: the presenters of every scheduled presentation, with their own lesson at that hour
route('GET', '/api/schedule-presenters', () =>
  q(`SELECT class_code, name, student_class, subject_at_hour, profesor, jaka, opravicilo
     FROM v_presenter WHERE name IS NOT NULL AND day_id IS NOT NULL AND period IS NOT NULL
     ORDER BY class_code, position`));

// Pregled "manjkam": every hour a student is willing to miss (pripravljen manjkati), with what they have then and the
// presentations they already present at that hour. An empty hour of an imported timetable is free ('/').
route('GET', '/api/willing', () =>
  q(`SELECT l.student_name AS name, st.student_class, l.day_id, l.period,
            COALESCE(l.subject, CASE WHEN st.imported_at IS NOT NULL THEN '/' END) AS subject, l.teacher, l.jaka, l.opravicilo,
            (SELECT group_concat(p.class_code, ', ') FROM presenter p JOIN v_class_slot v ON v.code = p.class_code
             WHERE p.student_name = l.student_name AND v.day_id = l.day_id AND v.period = l.period) AS presenting
     FROM student_lesson l JOIN student st ON st.name = l.student_name
     WHERE l.willing = 1
     ORDER BY st.student_class IS NULL, st.student_class, l.student_name`));

// Kdo lahko manjka, admin view (admins only, ADMIN_USERS): every student and what they have at one hour (lesson, flags, presentations).
// subject '/' = free (empty hour of an imported timetable); alternatives = unchosen parallel groups (JSON); no row and
// never imported = unknown (subject null).
route('GET', '/api/students-at', (_, __, query) => {
  const day = Number(query.get('day_id')), period = Number(query.get('period'));
  return q(`SELECT st.name, st.student_class, st.imported_at IS NOT NULL AS imported,
                   COALESCE(l.subject, CASE WHEN st.imported_at IS NOT NULL AND l.alternatives IS NULL THEN '/' END) AS subject,
                   l.teacher, l.alternatives, l.jaka, l.opravicilo, COALESCE(l.willing, 0) AS willing,
                   (SELECT group_concat(p.class_code, ', ') FROM presenter p JOIN v_class_slot v ON v.code = p.class_code
                    WHERE p.student_name = st.name AND v.day_id = $1 AND v.period = $2) AS presenting
              FROM student st LEFT JOIN student_lesson l ON l.student_name = st.name AND l.day_id = $1 AND l.period = $2
             ORDER BY st.student_class IS NULL, st.student_class, st.name`, [day, period]);
}, { admin: true });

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

// Sheet "ProfesorjiZaTepst" (Manjkajoča opravičila): students with Jaka = 1 but no excuse yet, grouped by the teacher
// they have a lesson with at that hour (by = profesor) or by their razrednik (by = razrednik)
export function missingExcuses(by = 'profesor') {
  const byRazrednik = by === 'razrednik';
  const col = byRazrednik ? 'razrednik' : 'profesor';
  // By razrednik each student also says which lesson they miss and with whom
  const lesson = byRazrednik
    ? `|| COALESCE(', ' || subject_at_hour, '') || COALESCE(' pri ' || profesor, '')` : '';
  return q(`SELECT ${col} AS teacher, count(*) AS n,
                   group_concat(name || ' (' || class_code || ', ' || COALESCE(day_label, '?') || ' '
                     || COALESCE(CAST(period AS TEXT), '?') || '. ura' ${lesson} || ')', char(10) ORDER BY day_sort, period, name) AS students
            FROM v_presenter
            WHERE jaka = 1 AND opravicilo IS NOT 1 AND ${col} IS NOT NULL
            GROUP BY ${col} ORDER BY ${col}`);
}
route('GET', '/api/missing-excuses', (_, __, query) => missingExcuses(query.get('by') || 'profesor'));

// Classes with a chosen slot whose day label has a date, with the period's times (server's local time)
function datedSlots() {
  const now = localNow(), today = now.slice(0, 10);
  const times = new Map(q('SELECT period, start_time, end_time FROM period_time').map(t => [t.period, t]));
  const rows = q(`SELECT v.code, v.sort_order, v.day_label, v.day_sort, v.period, v.room, v.subject, v.teacher, v.comment, v.stanje,
      v.n_presenters, v.status, COALESCE(s.done, 0) AS done,
      (SELECT group_concat(p.student_name, ', ') FROM presenter p WHERE p.class_code = v.code AND p.student_name IS NOT NULL) AS presenters
    FROM v_class v LEFT JOIN stanje s ON s.label = v.stanje
    WHERE v.day_id IS NOT NULL AND v.period IS NOT NULL`);
  const out = [];
  for (const r of rows) {
    const date = labelToIso(r.day_label, today);
    if (!date) continue;   // a day label without a date
    const t = times.get(r.period) || {};
    out.push({ ...r, date, start_time: t.start_time || null, end_time: t.end_time || null });
  }
  return { now, rows: out.sort((a, b) => (a.date + (a.start_time || '')).localeCompare(b.date + (b.start_time || '')) || a.sort_order - b.sort_order) };
}

// Minili termini: classes whose chosen slot has ended (day label's date + the period's end time)
export function passedSlots() {
  const { now, rows } = datedSlots();
  return rows.filter(r => `${r.date}T${r.end_time || '23:59'}` <= now);
}
route('GET', '/api/passed', () => passedSlots());

// Trenutni termin (Minili termini): classes whose slot is running now or starts within SHOW_BEFORE minutes
// (start − 10 min ≤ now < end; needs both period times). Upcoming ones carry starts_in (minutes to the start).
const SHOW_BEFORE = 10;
// "YYYY-MM-DDTHH:MM" ↔ minutes since the epoch (computed as UTC, so no time-zone or DST shifts)
const toMin = s => Date.parse(s + ':00Z') / 60000;
export function currentSlots() {
  const { now, rows } = datedSlots();
  const n = toMin(now);
  return rows.flatMap(r => {
    if (!r.start_time || !r.end_time) return [];
    const start = toMin(`${r.date}T${r.start_time}`), end = toMin(`${r.date}T${r.end_time}`);
    if (!(start - SHOW_BEFORE <= n && n < end)) return [];
    return [{ ...r, starts_in: n < start ? start - n : 0 }];
  });
}
route('GET', '/api/current', () => currentSlots());
