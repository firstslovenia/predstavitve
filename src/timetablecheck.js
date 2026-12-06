// The daily Discord message checks the day's planned presentations against v.sync.si: is the lesson still there
// (not cancelled), in the same room, with the same subject and teacher (else: nadomeščanje), and are the bell times the same as in
// Nastavitve. The planned room / subject / teacher are the slot's (Termini, usually filled from v.sync.si: groups
// "A / B", a free hour "/"). Only reports: nothing in the database is changed. A failure to reach v.sync.si never stops the message: it says so instead.
import { q, teacherNames } from './store.js';
import { T } from './i18n.js';
import { dayTimetable, periodTimes } from './vsync.js';

const uniq = a => [...new Set(a.filter(Boolean))];
const parts = s => uniq(String(s ?? '').split('/').map(x => x.trim().toLowerCase())).sort().join('|');
const join = a => uniq(a).join(' / ');
const same = (a, b) => parts(a) === parts(b);

// What is wrong with one presentation c ({ code, period, room, subject, teacher }) → [text], [] when it matches
function slotIssues(c, byPeriod) {
  if (byPeriod === null) return [T('oddelka {code} ni na v.sync.si', { code: c.code })];
  const at = byPeriod.get(c.period) || { lessons: [], cancelled: [] };
  const now = at.lessons;
  const plannedFree = String(c.subject ?? '').trim() === '/';
  if (plannedFree) return now.length ? [T('ura ni več prosta: zdaj {subject}', { subject: join(now.map(o => o.subject)) }) + (now.length === 1 && now[0].room ? T(' v {room}', { room: now[0].room }) : '')] : [];
  if (!now.length) {
    const out = [at.cancelled.length ? T('ura je odpadla ({subject})', { subject: join(at.cancelled.map(o => o.subject)) }) : T('ob tej uri oddelek nima pouka')];
    // where the planned subject is that day now
    const moved = c.subject && [...byPeriod].filter(([p, s]) => p !== c.period && s.lessons.some(o => same(o.subject, c.subject))).map(([p]) => p).sort((a, b) => a - b);
    if (moved?.length) out.push(T('{subject} je ta dan {periods}. uro', { subject: c.subject, periods: moved.join('., ') }));
    return out;
  }
  const out = [];
  const subj = join(now.map(o => o.subject)), room = join(now.map(o => o.room));
  if (c.subject && !same(c.subject, subj)) out.push(T('predmet: {a} → {b}', { a: c.subject, b: subj }));
  if (c.room && room && !same(c.room, room)) out.push(T('učilnica: {a} → {b}', { a: c.room, b: room }));
  // nadomeščanje: another teacher than planned, or v.sync.si marks the lesson as a substitution
  const other = c.teacher && !now.some(o => o.teacher === c.teacher);
  if (other || now.some(o => o.substitution)) {
    const who = join(now.filter(o => other || o.substitution).map(o => o.teacher || o.apiTeacher));
    const inRoom = room ? T(' v {room}', { room }) : '';
    out.push(other ? T('🔄 nadomeščanje{room}: namesto {teacher} uči {who}', { room: inRoom, teacher: c.teacher, who })
      : T('🔄 na v.sync.si označeno kot nadomeščanje{room} (uči {who})', { room: inRoom, who }));
  }
  return out;
}

/**
 * Compare a day's presentations (presentationsOn) with v.sync.si.
 * Returns { error } when v.sync.si can't be read, else { issues: Map(code → [text]), times: [text], checked }.
 */
export async function checkDay(day, list) {
  if (!list.length) return { issues: new Map(), times: [], checked: 0 };
  try {
    const tt = await dayTimetable(day, uniq(list.map(c => c.code)), teacherNames());
    if (!tt) return { error: T('dan "{day}" nima datuma, ki bi ga našel na v.sync.si', { day: day.label }) };
    const issues = new Map();
    for (const c of list) {
      const found = slotIssues(c, tt.classes.get(c.code));
      if (found.length) issues.set(c.code, found);
    }
    // bell times of the periods used today
    const times = [];
    try {
      const api = new Map((await periodTimes()).map(t => [t.period, t]));
      const ours = new Map(q('SELECT period, start_time, end_time FROM period_time').map(t => [t.period, t]));
      for (const p of uniq(list.map(c => c.period)).sort((a, b) => a - b)) {
        const a = api.get(p), o = ours.get(p);
        if (a && o?.start_time && (a.start_time !== o.start_time || a.end_time !== o.end_time))
          times.push(T('{p}. ura', { p }) + `: ${o.start_time}–${o.end_time} → ${a.start_time}–${a.end_time}`);
      }
    } catch { /* bell times are a bonus */ }
    return { issues, times, checked: list.length };
  } catch (e) {
    return { error: e.name === 'TimeoutError' ? T('v.sync.si se ni odzval') : e.message };
  }
}
