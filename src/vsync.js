// Import student timetables from the easistent-tt API behind v.sync.si
// (https://github.com/MaticBabnik/easistent-tt). GET /all?week=N returns every class's lessons for that week.
import { T } from './i18n.js';
const BASE = process.env.EATT_URL || 'https://182.eatt.sync.si';
const CACHE_MS = 5 * 60 * 1000;
const cache = new Map(); // key -> { at, data }

async function fetchWeek(week) {
  const key = week ?? 'current';
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.data;
  const url = new URL('/all', BASE);
  if (week != null) url.searchParams.set('week', String(week));
  let res;
  for (let attempt = 1; ; attempt++) {   // one retry: the API is sometimes slow or briefly unreachable
    try { res = await fetch(url, { headers: { 'User-Agent': 'predstavitve-timetable-import' }, signal: AbortSignal.timeout(20000) }); break; }
    catch (e) { if (attempt >= 2) throw new Error(T('v.sync.si trenutno ni dosegljiv — poskusi znova čez minuto')); }
  }
  if (!res.ok) throw new Error(T('v.sync.si API vrnil {status}', { status: res.status }));
  const data = await res.json();
  cache.set(key, { at: Date.now(), data });
  return data;
}

// API dates are local midnight sent as UTC ("2026-11-29T23:00:00Z" = 30. 11.) → "2026-11-30"
const isoDay = t => new Date(new Date(t).getTime() + 12 * 3600e3).toISOString().slice(0, 10);
const DAY_MS = 86400e3;

// Map our day rows ({ id, label, date }) → { dayId: { week, dayIndex } } using the API's week numbering.
async function resolveDays(days) {
  const cur = await fetchWeek(null);
  const monday0 = new Date(isoDay(cur.week.dates[0]) + 'T12:00:00Z');
  const out = {}, unknown = [];
  for (const d of days) {
    const iso = d.date;
    if (!iso) { unknown.push(d.label); continue; }
    const week = cur.currentWeek + Math.floor((new Date(iso + 'T12:00:00Z') - monday0) / (7 * DAY_MS));
    const data = await fetchWeek(week);
    const dayIndex = data.week.dates.map(isoDay).indexOf(iso);
    if (dayIndex < 0) { unknown.push(d.label); continue; }
    out[d.id] = { week, dayIndex };
  }
  return { map: out, unknown };
}

const norm = s => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[-.]/g, ' ').replace(/\s+/g, ' ').trim();

// API teacher "M. Markoja Šubara" → our "Manuela Markoja Šubara" (first initial + surname). null if not unique.
function matchTeacher(apiTeacher, ourNames) {
  const parts = norm(apiTeacher.fullName || apiTeacher.short).split(' ');
  const initial = parts[0][0], surname = parts.slice(1).join(' ');
  if (!surname || !/[a-z]/.test(initial)) return null;
  const find = s => ourNames.filter(n => { const x = norm(n); return x.startsWith(initial) && x.endsWith(' ' + s); });
  let hits = find(surname);
  // double surname in the API ("S. Zver Szücs") vs single in our list ("Sonja Zver")
  if (!hits.length && surname.includes(' ')) hits = find(surname.split(' ')[0]);
  return hits.length === 1 ? hits[0] : null;
}

// Bell times of the school: [{ period, start_time, end_time }] ("07:30"); API period 0 = our 1. ura
export async function periodTimes() {
  const hm = ms => { const m = Math.round(ms / 60000); return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
  return (await fetchWeek(null)).week.hourOffsets.map((h, i) => ({ period: i + 1, start_time: hm(h.startOffset), end_time: hm(h.endOffset) }));
}

/**
 * Lessons of one class on our days.
 * Returns { lessons: [{day_id, period, options:[{subject, teacher, apiTeacher, room}]}], unknownDays, className }
 * Cancelled lessons are dropped (that hour is free).
 */
export async function classLessons(className, days, ourTeachers) {
  const { map, unknown } = await resolveDays(days);
  const lessons = [];
  let classKey = null;
  for (const [dayId, { week, dayIndex }] of Object.entries(map)) {
    const data = await fetchWeek(week);
    const cls = data.classes.find(c => norm(c.display) === norm(className));
    if (!cls) throw new Error(T('Oddelka "{name}" ni na v.sync.si', { name: className }));
    classKey = cls.key;
    const teachers = new Map(data.teachers.map(t => [t.key, t]));
    const bySlot = new Map();
    for (const e of data.week.events) {
      if (e.classKey !== cls.key || e.dayIndex !== dayIndex || e.flags.includes('CANCELED')) continue;
      const t = teachers.get(e.teacherKey);
      const opt = { subject: e.title.short, apiTeacher: t ? t.short : e.teacherKey, teacher: t ? matchTeacher(t, ourTeachers) : null, room: e.classroomKey };
      const period = e.periodIndex + 1; // API period 0 = our 1. ura (7:30)
      if (!bySlot.has(period)) bySlot.set(period, []);
      bySlot.get(period).push(opt);
    }
    for (const [period, options] of bySlot) lessons.push({ day_id: Number(dayId), period, options });
  }
  return { lessons, unknownDays: unknown, classKey };
}

// Razredna ura: short name RUR (long "Razredna ura …")
const isClassHour = e => /^rur$/i.test(e.title.short.trim()) || /^razredna ura/i.test((e.title.long || '').trim());

/**
 * Razredne ure (RUR) of every class on our days (Termini → Vnesi razredne ure).
 * Returns { slots: [{ className, day_id, period, room, teacher, apiTeacher }], unknownDays }.
 * Cancelled ones are left out; a RUR split into groups is one slot (rooms joined, a teacher only if they all share one).
 */
export async function classHourSlots(days, ourTeachers) {
  const { map, unknown } = await resolveDays(days);
  const bySlot = new Map();
  for (const [dayId, { week, dayIndex }] of Object.entries(map)) {
    const data = await fetchWeek(week);
    const classes = new Map(data.classes.map(c => [c.key, c.display]));
    const teachers = new Map(data.teachers.map(t => [t.key, t]));
    for (const e of data.week.events) {
      if (e.dayIndex !== dayIndex || e.flags.includes('CANCELED') || !isClassHour(e)) continue;
      const className = classes.get(e.classKey) || e.classKey, period = e.periodIndex + 1;  // API period 0 = our 1. ura
      const key = `${className}|${dayId}|${period}`;
      if (!bySlot.has(key)) bySlot.set(key, { className, day_id: Number(dayId), period, rooms: [], teachers: [] });
      const s = bySlot.get(key), t = teachers.get(e.teacherKey);
      if (e.classroomKey) s.rooms.push(e.classroomKey);
      if (e.teacherKey) s.teachers.push({ apiTeacher: t ? t.short : e.teacherKey, teacher: t ? matchTeacher(t, ourTeachers) : null });
    }
  }
  const slots = [...bySlot.values()].map(({ rooms, teachers, ...s }) => {
    const uniq = [...new Map(teachers.map(t => [t.apiTeacher, t])).values()];
    return { ...s, room: [...new Set(rooms)].join(' / ') || null, ...(uniq.length === 1 ? uniq[0] : { teacher: null, apiTeacher: '' }) };
  });
  return { slots, unknownDays: unknown };
}

export const sameClass = (a, b) => norm(a) === norm(b);

/**
 * Every lesson of every class on our days (Termini → Vnesi razredne ure: other subjects as extra alternatives).
 * Returns { slots: [{ className, day_id, period, subject, subjects: [{ short, long }], rur, room, teacher, apiTeacher }], unknownDays }.
 * One slot per class / day / period: parallel groups give subject "A / B" (sorted), rooms joined and a teacher only if
 * they all share one. Cancelled lessons are left out; rur = one of the lessons is the razredna ura.
 */
export async function classSlots(days, ourTeachers) {
  const { map, unknown } = await resolveDays(days);
  const bySlot = new Map();
  for (const [dayId, { week, dayIndex }] of Object.entries(map)) {
    const data = await fetchWeek(week);
    const classes = new Map(data.classes.map(c => [c.key, c.display]));
    const teachers = new Map(data.teachers.map(t => [t.key, t]));
    for (const e of data.week.events) {
      if (e.dayIndex !== dayIndex || e.flags.includes('CANCELED')) continue;
      const className = classes.get(e.classKey) || e.classKey, period = e.periodIndex + 1;  // API period 0 = our 1. ura
      const key = `${className}|${dayId}|${period}`;
      if (!bySlot.has(key)) bySlot.set(key, { className, day_id: Number(dayId), period, rur: false, subjects: new Map(), rooms: [], teachers: [] });
      const s = bySlot.get(key), t = teachers.get(e.teacherKey), short = e.title.short.trim();
      if (isClassHour(e)) s.rur = true;
      if (short && !s.subjects.has(short)) s.subjects.set(short, (e.title.long || '').trim());
      if (e.classroomKey) s.rooms.push(e.classroomKey);
      if (e.teacherKey) s.teachers.push({ apiTeacher: t ? t.short : e.teacherKey, teacher: t ? matchTeacher(t, ourTeachers) : null });
    }
  }
  const slots = [...bySlot.values()].map(({ rooms, teachers, subjects, ...s }) => {
    const uniq = [...new Map(teachers.map(t => [t.apiTeacher, t])).values()];
    const subj = [...subjects].sort((a, b) => a[0].localeCompare(b[0])).map(([short, long]) => ({ short, long }));
    return { ...s, subject: subj.map(x => x.short).join(' / '), subjects: subj, room: [...new Set(rooms)].join(' / ') || null,
      ...(uniq.length === 1 ? uniq[0] : { teacher: null, apiTeacher: '' }) };
  });
  return { slots, unknownDays: unknown };
}

/**
 * Razredniki from v.sync.si: for every class, the teacher who holds its razredna ura (RUR) most often in the current
 * week, the weeks around it and the weeks of our days (a substitute in one week is outvoted; cancelled RUR don't count).
 * Returns [{ className, apiTeacher, teacher }] — teacher = our name for them (first initial + surname) or null.
 */
export async function rurTeachers(days, ourTeachers) {
  const cur = await fetchWeek(null);
  const weeks = new Set([cur.currentWeek, cur.currentWeek - 1, cur.currentWeek + 1]);
  try { for (const { week } of Object.values((await resolveDays(days)).map)) weeks.add(week); } catch { /* the current weeks are enough */ }
  const votes = new Map();   // classKey → Map(teacherKey → n)
  const classes = new Map(), teachers = new Map();
  for (const w of weeks) {
    let data;
    try { data = w === cur.currentWeek ? cur : await fetchWeek(w); } catch { continue; }   // a week outside the school year
    for (const c of data.classes) classes.set(c.key, c);
    for (const t of data.teachers) teachers.set(t.key, t);
    for (const e of data.week.events) {
      if (!e.teacherKey || e.flags?.includes('CANCELED') || !isClassHour(e)) continue;
      if (!votes.has(e.classKey)) votes.set(e.classKey, new Map());
      const v = votes.get(e.classKey);
      v.set(e.teacherKey, (v.get(e.teacherKey) || 0) + 1);
    }
  }
  const out = [];
  for (const [classKey, v] of votes) {
    const cls = classes.get(classKey);
    if (!cls) continue;
    const teacherKey = [...v].sort((a, b) => b[1] - a[1])[0][0];
    const t = teachers.get(teacherKey);
    out.push({ className: cls.display, apiTeacher: t ? t.short : teacherKey, teacher: t ? matchTeacher(t, ourTeachers) : null });
  }
  return out;
}

/**
 * The timetable of the given classes on one of our days, cancelled lessons included (the daily Discord check).
 * Returns null when the day has no date on v.sync.si, else
 * { classes: Map(ourName → Map(period → { lessons: [opt], cancelled: [opt] }) | null when the class isn't there) }
 * with opt = { subject, apiTeacher, teacher, room, substitution } like classLessons (substitution: flagged on v.sync.si).
 */
const SUBSTITUTION_RE = /subst|replac|nadom/i;   // the API's flag for a substitute teacher
export async function dayTimetable(day, classNames, ourTeachers) {
  const { map } = await resolveDays([day]);
  const at = map[day.id];
  if (!at) return null;
  const data = await fetchWeek(at.week);
  const teachers = new Map(data.teachers.map(t => [t.key, t]));
  const classes = new Map();
  for (const name of classNames) {
    const cls = data.classes.find(c => norm(c.display) === norm(name));
    if (!cls) { classes.set(name, null); continue; }
    const byPeriod = new Map();
    for (const e of data.week.events) {
      if (e.classKey !== cls.key || e.dayIndex !== at.dayIndex) continue;
      const t = teachers.get(e.teacherKey), period = e.periodIndex + 1;   // API period 0 = our 1. ura
      const opt = { subject: e.title.short, apiTeacher: t ? t.short : e.teacherKey, teacher: t ? matchTeacher(t, ourTeachers) : null, room: e.classroomKey,
        substitution: (e.flags || []).some(f => SUBSTITUTION_RE.test(f)) };
      if (!byPeriod.has(period)) byPeriod.set(period, { lessons: [], cancelled: [] });
      byPeriod.get(period)[e.flags?.includes('CANCELED') ? 'cancelled' : 'lessons'].push(opt);
    }
    classes.set(name, byPeriod);
  }
  return { classes };
}
