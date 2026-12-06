// Razredniki: who is the razrednik of a student's class (oddelek), detected automatically.
// Sources, best first: the teacher of the class's razredna ura (RUR) on v.sync.si (over several weeks); the razrednik
// already entered for other students of the same class (when they all agree); RUR in the timetables we imported.
// Adding a student or changing their class uses our own data first, so it doesn't wait on v.sync.si.
// A razrednik entered by hand is never overwritten unless asked (overwrite); differences are reported.
import { addMissingTeachers, q, teacherNames } from './store.js';
import { rurTeachers } from './vsync.js';

export const classKey = c => String(c ?? '').normalize('NFC').replace(/\s+/g, '').toUpperCase();

// The most common value per class: rows [{ cls, teacher, n }] → Map(classKey → teacher)
function mostCommon(rows) {
  const votes = new Map();
  for (const r of rows) {
    const k = classKey(r.cls);
    if (!votes.has(k)) votes.set(k, new Map());
    votes.get(k).set(r.teacher, (votes.get(k).get(r.teacher) || 0) + r.n);
  }
  return new Map([...votes].map(([k, v]) => [k, [...v].sort((a, b) => b[1] - a[1])[0][0]]));
}

// From our own data only (no network): Map(classKey → { teacher, source }).
// Classmates first (when every student of the class with a razrednik has the same one), then RUR in the imported
// timetables — those cover only our days, so one RUR there may be a substitute.
export function localRazredniki() {
  const found = new Map();
  const set = q(`SELECT student_class AS cls, razrednik AS teacher, count(*) AS n FROM student
    WHERE student_class IS NOT NULL AND razrednik IS NOT NULL GROUP BY 1, 2`);
  const distinct = new Map();
  for (const r of set) { const k = classKey(r.cls); distinct.set(k, (distinct.get(k) || 0) + 1); }
  for (const r of set) if (distinct.get(classKey(r.cls)) === 1) found.set(classKey(r.cls), { teacher: r.teacher, source: 'sošolci' });
  for (const [k, teacher] of rurInTimetables()) if (!found.has(k)) found.set(k, { teacher, source: 'RUR v urniku' });
  return found;
}

// Who teaches RUR in the imported timetables of each class: Map(classKey → teacher)
export const rurInTimetables = () => mostCommon(q(`SELECT s.student_class AS cls, l.teacher, count(*) AS n
  FROM student_lesson l JOIN student s ON s.name = l.student_name
  WHERE upper(trim(l.subject)) LIKE 'RUR%' AND l.teacher IS NOT NULL AND s.student_class IS NOT NULL
  GROUP BY 1, 2`));

// Everything we can find: v.sync.si first (unless online = false), then our own data.
// Returns { found: Map(classKey → { teacher, apiTeacher?, source }), error } — error = v.sync.si was not reachable.
export async function detectRazredniki({ online = true } = {}) {
  const local = localRazredniki();
  const found = new Map();
  let error = null;
  if (online) {
    try {
      for (const r of await rurTeachers(q('SELECT id, label, date FROM day'), teacherNames())) {
        found.set(classKey(r.className), { teacher: r.teacher, apiTeacher: r.apiTeacher, source: 'RUR na v.sync.si' });
      }
    } catch (e) { error = e.message; }
  }
  for (const [k, v] of local) if (!found.has(k)) found.set(k, v);
  return { found, error };
}

/**
 * Write the detected razredniki to the students (call inside tx()). Only students with an empty razrednik get one,
 * unless overwrite; names limits it to those students. A teacher from v.sync.si we don't have yet is added
 * under the API's short name (as on timetable import).
 * Returns { filled: [{ name, razrednik, source }], changed: [{ name, from, razrednik }], differs: [{ name, razrednik, detected }],
 *           unknownClasses: [...], addedTeachers: [...] }
 */
export function applyRazredniki(found, { overwrite = false, names = null } = {}) {
  const out = { filled: [], changed: [], differs: [], unknownClasses: [], addedTeachers: [] };
  const unknown = new Set();
  for (const s of q('SELECT name, student_class, razrednik FROM student WHERE student_class IS NOT NULL ORDER BY student_class, name')) {
    if (names && !names.includes(s.name)) continue;
    const d = found.get(classKey(s.student_class));
    if (!d) { unknown.add(s.student_class); continue; }
    const detected = d.teacher || d.apiTeacher;
    if (s.razrednik === detected) continue;
    if (s.razrednik && !overwrite) {
      out.differs.push({ name: s.name, razrednik: s.razrednik, detected });
      continue;
    }
    if (!d.teacher) out.addedTeachers.push(...addMissingTeachers([d]));   // sets d.teacher
    q('UPDATE student SET razrednik = $1 WHERE name = $2', [d.teacher, s.name]);
    if (s.razrednik) out.changed.push({ name: s.name, from: s.razrednik, razrednik: d.teacher });
    else out.filled.push({ name: s.name, razrednik: d.teacher, source: d.source });
  }
  out.unknownClasses = [...unknown];
  return out;
}
