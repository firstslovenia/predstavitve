// Students who present (Dijaki): class, razrednik and their own timetable — hours with subject, teacher,
// parallel groups, Jaka, Opravičilo and "manjkam" (pripravljen manjkati)
import { HttpError, bool, flag01, int, required, route, text, updateSql } from '../http.js';
import { addMissingTeachers, one, q, teacherNames, tx } from '../store.js';
import { addWilling, removeWilling } from '../presenters.js';
import { classLessons } from '../vsync.js';
import { applyRazredniki, classKey, detectRazredniki, localRazredniki, rurInTimetables } from '../razredniki.js';
import { T } from '../i18n.js';
import { currentUser } from '../auth.js';

// J (Jaka) and Opravičilo are set by admins only (ADMIN_USERS); "manjkam" by anyone (students too)
const needAdmin = () => { if (!currentUser().admin) throw new HttpError(403, T('J in opravičilo lahko spreminjajo samo admini')); };

// razrednik_rur: who teaches RUR in the imported timetables of the student's class — a hint on Dijaki when it differs
route('GET', '/api/students', () => {
  const rur = rurInTimetables();
  return q(`SELECT s.*,
       (SELECT count(*) FROM student_lesson l WHERE l.student_name = s.name AND (l.subject IS NOT NULL OR l.teacher IS NOT NULL)) AS n_lessons,
       (SELECT count(*) FROM student_lesson l WHERE l.student_name = s.name AND l.alternatives IS NOT NULL AND l.teacher IS NULL AND l.manual = 0) AS n_unpicked,
       (SELECT count(*) FROM presenter p WHERE p.student_name = s.name) AS n_presentations
     FROM student s ORDER BY s.student_class IS NULL, s.student_class, s.name`)
    .map(s => ({ ...s, razrednik_rur: rur.get(classKey(s.student_class)) ?? null }));
});

// The razredniki known for these classes: from our own data when it knows them all (no waiting on v.sync.si),
// else from v.sync.si too. local = localRazredniki() taken earlier (before a change), if given.
async function razredniki(classes, local = localRazredniki()) {
  if (classes.every(c => local.has(classKey(c)))) return local;
  return (await detectRazredniki()).found;
}
const studentRow = name => one('SELECT * FROM student WHERE name = $1', [name]);

// A new student with a class and no razrednik gets the class's razrednik
route('POST', '/api/students', async (_, body) => {
  const row = one('INSERT INTO student(name, student_class, razrednik) VALUES ($1, $2, $3) RETURNING *',
    [required('ime')(body.name), text(body.student_class), text(body.razrednik)]);
  if (!row.student_class || row.razrednik) return row;
  const found = await razredniki([row.student_class]);
  tx(() => applyRazredniki(found, { names: [row.name] }));
  return studentRow(row.name);
});
// A new class brings its razrednik when the student had none, or had the old class's razrednik (it belongs to the class)
route('PATCH', '/api/students/:name', async ({ name }, body) => {
  const before = studentRow(name);
  if (!before) throw new HttpError(404, T('Dijak ne obstaja'));
  const local = localRazredniki();
  const row = one(...updateSql('student', body, { name: required('ime'), student_class: text, razrednik: text }, 'name = $1', [name]));
  if (!('student_class' in body) || 'razrednik' in body || !row.student_class || classKey(row.student_class) === classKey(before.student_class)) return row;
  const found = await razredniki([row.student_class], local);
  const old = found.get(classKey(before.student_class));
  if (!found.has(classKey(row.student_class)) || (row.razrednik && row.razrednik !== old?.teacher)) return row;
  tx(() => applyRazredniki(found, { names: [row.name], overwrite: true }));
  return studentRow(row.name);
});

// Detect the razredniki of all students: fills the empty ones (overwrite = also replace different ones)
route('POST', '/api/students/razredniki', async (_, body) => {
  const { found, error } = await detectRazredniki();
  return { ...tx(() => applyRazredniki(found, { overwrite: bool(body.overwrite) })), error };
});
route('DELETE', '/api/students/:name', ({ name }) => { q('DELETE FROM student WHERE name = $1', [name]); return { ok: true }; });

// ---- timetable hours ----
const parseAlts = r => ({ ...r, alternatives: r.alternatives ? JSON.parse(r.alternatives) : null });
// An hour with parallel groups where none is picked yet lists every group (same subject twice is still two groups)
const unpicked = alts => ({ subject: alts.map(a => a.subject).join(' / '), teacher: null });

route('GET', '/api/students/:name/hours', ({ name }) =>
  q(`SELECT day_id, period, subject, teacher, alternatives, manual, jaka, opravicilo, willing
     FROM student_lesson WHERE student_name = $1`, [name]).map(parseAlts));

// Change one hour. Body may hold any of:
//   group: index of a parallel group | 'free' (in none of the groups: a free hour "/") | null (not picked) — for this hour only
//   subject + teacher: set by hand (any teacher from the list); kept on the next v.sync.si import
//   jaka (0 / 1 / null), opravicilo (bool) — admins only; willing (bool: "manjkam" — puts the student on / takes them off the presentations then)
route('PATCH', '/api/students/:name/hours/:day/:period', ({ name, day, period }, body) => tx(() => {
  if ('jaka' in body || 'opravicilo' in body) needAdmin();
  const key = [name, int(day), int(period)];
  const where = 'student_name = $1 AND day_id = $2 AND period = $3';
  const set = (sql, params = []) => q(`UPDATE student_lesson SET ${sql} WHERE ${where}`, [...key, ...params]);
  q('INSERT INTO student_lesson(student_name, day_id, period) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', key);
  const before = parseAlts(one(`SELECT * FROM student_lesson WHERE ${where}`, key));
  let result = {};

  if ('group' in body) {
    const alts = before.alternatives;
    if (!alts) throw new HttpError(400, T('Ta ura nima skupin'));
    const free = body.group === 'free', idx = free ? null : int(body.group);
    if (idx !== null && !alts[idx]) throw new HttpError(400, T('Ni takšne skupine'));
    const r = free ? { subject: '/', teacher: null } : idx === null ? unpicked(alts) : alts[idx];
    set('subject = $4, teacher = $5, manual = $6', [r.subject, r.teacher, free || idx !== null ? 1 : 0]);
  }
  if ('subject' in body || 'teacher' in body) {
    set('subject = $4, teacher = $5, manual = 1', ['subject' in body ? text(body.subject) : before.subject, 'teacher' in body ? text(body.teacher) : before.teacher]);
  }
  if ('jaka' in body) set('jaka = $4', [flag01(body.jaka)]);
  if ('opravicilo' in body) set('opravicilo = $4', [bool(body.opravicilo) ? 1 : null]);
  if ('willing' in body) {
    const willing = bool(body.willing);
    set('willing = $4', [willing ? 1 : 0]);
    if (willing && !before.willing) result = addWilling({ student: name, day: key[1], period: key[2] });
    if (!willing && before.willing) result = { removed: removeWilling(...key) };
  }
  // drop a row that holds nothing (a hand-cleared hour of an imported timetable stays: it means "free")
  q(`DELETE FROM student_lesson WHERE ${where}
     AND subject IS NULL AND teacher IS NULL AND alternatives IS NULL AND jaka IS NULL AND opravicilo IS NULL AND willing = 0
     AND (manual = 0 OR (SELECT imported_at FROM student WHERE name = $1) IS NULL)`, key);
  return { ok: true, ...result };
}));

// Opravičilo = 1 in the hours of all this student's presentations
route('POST', '/api/students/:name/excuse-presentations', ({ name }) => ({
  hours: q(`INSERT INTO student_lesson(student_name, day_id, period, opravicilo)
    SELECT p.student_name, v.day_id, v.period, 1 FROM presenter p JOIN v_class_slot v ON v.code = p.class_code
    WHERE p.student_name = $1 AND v.day_id IS NOT NULL AND v.period IS NOT NULL
    ON CONFLICT(student_name, day_id, period) DO UPDATE SET opravicilo = 1 RETURNING period`, [name]).length,
}), { admin: true });

// ---- default flags per subject (Privzete ure): every hour with that subject gets J = 1 and / or manjkam ----
const hourKey = h => `${h.day_id}|${h.period}|${String(h.subject ?? '').trim().toLowerCase()}`;
const hourKeys = name => new Set(q('SELECT day_id, period, subject FROM student_lesson WHERE student_name = $1', [name]).map(hourKey));

// Apply the student's defaults (one subject, or all) to the matching hours (only = keys of hours to touch; all when null):
// J = 1 where J is empty, manjkam where it is off (the student is put on the presentations then).
// Returns { jaka: hours, willing: hours, added: class codes, full: class codes }.
function applyDefaults(name, { subject = null, only = null, jaka = true, willing = true } = {}) {
  const defs = q(`SELECT subject, jaka, willing FROM student_default WHERE student_name = $1 ${subject !== null ? 'AND subject = $2' : ''}`,
    subject !== null ? [name, subject] : [name]);
  const res = { jaka: 0, willing: 0, added: [], full: [] };
  const hours = d => q(`SELECT day_id, period, subject, jaka, willing FROM student_lesson
    WHERE student_name = $1 AND trim(subject) = $2 COLLATE NOCASE`, [name, d.subject.trim()]).filter(h => !only || only.has(hourKey(h)));
  for (const d of defs) for (const h of hours(d)) {
    const key = [name, h.day_id, h.period];
    if (jaka && d.jaka && h.jaka === null) {
      q('UPDATE student_lesson SET jaka = 1 WHERE student_name = $1 AND day_id = $2 AND period = $3', key);
      res.jaka++;
    }
    if (willing && d.willing && !h.willing) {
      q('UPDATE student_lesson SET willing = 1 WHERE student_name = $1 AND day_id = $2 AND period = $3', key);
      res.willing++;
      const r = addWilling({ student: name, day: h.day_id, period: h.period });
      res.added.push(...r.added); res.full.push(...r.full);
    }
  }
  return res;
}

route('GET', '/api/students/:name/defaults', ({ name }) =>
  q('SELECT subject, jaka, willing FROM student_default WHERE student_name = $1 ORDER BY subject', [name]));

// Set a subject's defaults { subject, jaka, willing } (J only by admins). Turning one on applies it to the hours now;
// turning it off leaves the hours as they are.
route('PUT', '/api/students/:name/defaults', ({ name }, body) => tx(() => {
  if (!studentRow(name)) throw new HttpError(404, T('Dijak ne obstaja'));
  const subject = required('predmet')(body.subject);
  const before = one('SELECT * FROM student_default WHERE student_name = $1 AND subject = $2', [name, subject]);
  const jaka = 'jaka' in body ? (bool(body.jaka) ? 1 : 0) : before?.jaka ?? 0;
  const willing = 'willing' in body ? (bool(body.willing) ? 1 : 0) : before?.willing ?? 0;
  if (jaka !== (before?.jaka ?? 0)) needAdmin();
  const row = one(`INSERT INTO student_default(student_name, subject, jaka, willing) VALUES ($1, $2, $3, $4)
    ON CONFLICT (student_name, subject) DO UPDATE SET jaka = $3, willing = $4 RETURNING subject, jaka, willing`, [name, subject, jaka, willing]);
  const applied = applyDefaults(name, { subject: row.subject, jaka: jaka && !before?.jaka, willing: willing && !before?.willing });
  return { ...row, applied };
}));
route('DELETE', '/api/students/:name/defaults/:subject', ({ name, subject }) => {
  const row = one('SELECT * FROM student_default WHERE student_name = $1 AND subject = $2', [name, subject]);
  if (row?.jaka) needAdmin();
  q('DELETE FROM student_default WHERE student_name = $1 AND subject = $2', [name, subject]);
  return { ok: true };
});

// Jaka / Opravičilo / manjkam are the student's own — kept when the lessons are replaced (import, copy)
const saveFlags = name => q(`SELECT day_id, period, jaka, opravicilo, willing FROM student_lesson
  WHERE student_name = $1 AND (jaka IS NOT NULL OR opravicilo IS NOT NULL OR willing = 1)`, [name]);
function restoreFlags(name, flags) {
  for (const f of flags) q(`INSERT INTO student_lesson(student_name, day_id, period, jaka, opravicilo, willing) VALUES ($1, $2, $3, $4, $5, $6)
    ON CONFLICT (student_name, day_id, period) DO UPDATE SET jaka = $4, opravicilo = $5, willing = $6`,
    [name, f.day_id, f.period, f.jaka, f.opravicilo, f.willing]);
}

// Hours that were not there before (keys = hourKeys() taken earlier): a new hour or another subject — defaults apply there
const newHours = (name, keys) => new Set([...hourKeys(name)].filter(k => !keys.has(k)));

// Replace the timetable with a copy of another student's (same class = same timetable)
route('POST', '/api/students/:name/copy-hours', ({ name }, body) => {
  const from = required('dijak')(body.from);
  return tx(() => {
    const flags = saveFlags(name), keys = hourKeys(name);
    q('DELETE FROM student_lesson WHERE student_name = $1', [name]);
    q(`INSERT INTO student_lesson(student_name, day_id, period, subject, teacher, alternatives, manual)
       SELECT $1, day_id, period, subject, teacher, alternatives, manual FROM student_lesson
       WHERE student_name = $2 AND (subject IS NOT NULL OR teacher IS NOT NULL OR alternatives IS NOT NULL)`, [name, from]);
    restoreFlags(name, flags);
    return { ok: true, defaults: applyDefaults(name, { only: newHours(name, keys) }) };
  });
});

// ---- timetable import from v.sync.si ----
// The class's lessons on our days replace the imported hours; hours set by hand and the flags stay.
async function importStudent(name) {
  const st = one('SELECT * FROM student WHERE name = $1', [name]);
  if (!st) throw new HttpError(404, T('Dijak ne obstaja'));
  if (!st.student_class) throw new HttpError(400, T('Dijak {name} nima vpisanega oddelka', { name }));
  const days = q('SELECT id, label, date FROM day');
  let result;
  try { result = await classLessons(st.student_class, days, teacherNames()); } catch (e) { throw new HttpError(502, e.message); }
  return tx(() => {
    const addedTeachers = addMissingTeachers(result.lessons.flatMap(l => l.options));
    const importedDays = days.filter(d => !result.unknownDays.includes(d.label)).map(d => d.id);
    const flags = saveFlags(name), keys = hourKeys(name);
    const manual = q('SELECT day_id, period, subject, teacher FROM student_lesson WHERE student_name = $1 AND manual = 1', [name]);
    q('DELETE FROM student_lesson WHERE student_name = $1 AND day_id IN (SELECT value FROM json_each($2))', [name, JSON.stringify(importedDays)]);
    for (const l of result.lessons) {
      const alts = l.options.length > 1 ? l.options.map(o => ({ subject: o.subject, teacher: o.teacher, room: o.room })) : null;
      const r = alts ? unpicked(alts) : l.options[0];
      q('INSERT INTO student_lesson(student_name, day_id, period, subject, teacher, alternatives) VALUES ($1, $2, $3, $4, $5, $6)',
        [name, l.day_id, l.period, r.subject, r.teacher, alts && JSON.stringify(alts)]);
    }
    for (const m of manual) q(`INSERT INTO student_lesson(student_name, day_id, period, subject, teacher, manual) VALUES ($1, $2, $3, $4, $5, 1)
      ON CONFLICT (student_name, day_id, period) DO UPDATE SET subject = $4, teacher = $5, manual = 1`, [name, m.day_id, m.period, m.subject, m.teacher]);
    restoreFlags(name, flags);
    const defaults = applyDefaults(name, { only: newHours(name, keys) });
    q("UPDATE student SET imported_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE name = $1", [name]);
    const ambiguous = one('SELECT count(*) AS n FROM student_lesson WHERE student_name = $1 AND alternatives IS NOT NULL AND teacher IS NULL AND manual = 0', [name]).n;
    return { name, lessons: result.lessons.length, days: new Set(result.lessons.map(l => l.day_id)).size, ambiguous,
      addedTeachers, unknownDays: result.unknownDays, defaults };
  });
}
// After an import a student without a razrednik gets the detected one
route('POST', '/api/students/:name/import', async ({ name }) => {
  const result = await importStudent(name);
  const { found } = await detectRazredniki();
  const filled = tx(() => applyRazredniki(found, { names: [name] })).filled[0];
  return filled ? { ...result, razrednik: filled.razrednik } : result;
});
route('POST', '/api/students/import', async () => {
  const results = [];
  for (const { name } of q('SELECT name FROM student WHERE student_class IS NOT NULL ORDER BY name')) {
    try { results.push(await importStudent(name)); } catch (e) { results.push({ name, error: e.message }); }
  }
  const { found } = await detectRazredniki();
  const filled = tx(() => applyRazredniki(found)).filled;
  for (const r of results) { const f = filled.find(x => x.name === r.name); if (f) r.razrednik = f.razrednik; }
  return results;
});
