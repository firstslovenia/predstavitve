// Presentation days (Nastavitve → Dnevi). Every day has a date (day.date, "YYYY-MM-DD"); its label is generated from it:
// just the weekday ("SREDA") when the round's period (setting start_date / end_date) lies within one week, the weekday and
// the date ("SREDA 2. 12.") when it spans more than one week. Functions take a connection, so migrations can use them too.
// The labels follow the round's content language (setting.language): English "WEDNESDAY" / "WEDNESDAY 2 Dec".
import { T, contentLangOf } from './i18n.js';
import { getSetting, setSetting } from './settings.js';

const WEEKDAYS = {
  sl: ['NEDELJA', 'PONEDELJEK', 'TOREK', 'SREDA', 'ČETRTEK', 'PETEK', 'SOBOTA'],
  en: ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'],
};
const MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const ISO_DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const DAY_MS = 86400e3;
export const MAX_SPAN_DAYS = 120;   // longest period of a round (Začetek … Konec)

const utc = iso => new Date(iso + 'T12:00:00Z');
const isoOf = d => d.toISOString().slice(0, 10);
export const validDate = s => ISO_DATE.test(s || '') && isoOf(utc(s)) === s;   // rejects 2026-02-30
export const weekday = iso => utc(iso).getUTCDay();                               // 0 = Sunday
export const shortDate = (iso, lang = 'sl') => (lang === 'en'   // "2. 12." / "2 Dec"
  ? `${Number(iso.slice(8, 10))} ${MONTHS_EN[Number(iso.slice(5, 7)) - 1]}`
  : `${Number(iso.slice(8, 10))}. ${Number(iso.slice(5, 7))}.`);
export const mondayOf = iso => isoOf(new Date(utc(iso) - ((weekday(iso) + 6) % 7) * DAY_MS));
export const addDays = (iso, n) => isoOf(new Date(utc(iso).getTime() + n * DAY_MS));
export const dayLabel = (iso, withDate, lang = 'sl') => (WEEKDAYS[lang] || WEEKDAYS.sl)[weekday(iso)] + (withDate ? ` ${shortDate(iso, lang)}` : '');

// Monday–Friday from start to end (inclusive)
export function schoolDays(start, end) {
  const out = [];
  for (let d = start; d <= end; d = addDays(d, 1)) if (weekday(d) % 6 !== 0) out.push(d);
  return out;
}

// "SREDA 2. 12." → "2026-12-02" (year chosen closest to the reference date); null without a date. Only for old labels.
export function labelToIso(label, refIso) {
  const m = String(label).match(/(\d{1,2})\.\s*(\d{1,2})/);
  if (!m) return null;
  const ref = utc(refIso);
  let best = null;
  for (const y of [ref.getUTCFullYear() - 1, ref.getUTCFullYear(), ref.getUTCFullYear() + 1]) {
    const d = new Date(Date.UTC(y, Number(m[2]) - 1, Number(m[1]), 12));
    if (!best || Math.abs(d - ref) < Math.abs(best - ref)) best = d;
  }
  return isoOf(best);
}

// The round's period: { start, end, multi_week } (start / end null when not set; then the days' own dates count)
export function dayRange(conn) {
  const start = getSetting(conn, 'start_date'), end = getSetting(conn, 'end_date');
  let multi;
  if (start && end) multi = mondayOf(start) !== mondayOf(end);
  else multi = new Set(conn.prepare('SELECT date FROM day WHERE date IS NOT NULL').all().map(d => mondayOf(d.date))).size > 1;
  return { start, end, multi_week: multi };
}

// Why start…end can't be a round's period (a message for the user), or null when it can
export function periodProblem(start, end) {
  if (end < start) return T('Konec mora biti na ali po začetku');
  if ((utc(end) - utc(start)) / DAY_MS > MAX_SPAN_DAYS) return T('Obdobje je lahko dolgo največ {n} dni', { n: MAX_SPAN_DAYS });
  return null;
}

// Set the round's period (setting start_date / end_date; null clears it)
export function setPeriod(conn, start, end) {
  setSetting(conn, 'start_date', start);
  setSetting(conn, 'end_date', end);
}

// Add a day for each date (label = the date until relabelDays)
export function insertDays(conn, dates) {
  const ins = conn.prepare('INSERT INTO day(label, date) VALUES (?, ?)');
  for (const d of dates) ins.run(d, d);
}

// Labels and order of all days from their dates (days without a date — very old data — keep their label, after the rest)
export function relabelDays(conn) {
  const { multi_week } = dayRange(conn), lang = contentLangOf(conn);
  const days = conn.prepare('SELECT id, date, label FROM day ORDER BY date IS NULL, date, sort_order, id').all();
  const kept = new Set(days.filter(d => !d.date).map(d => d.label));
  const up = conn.prepare('UPDATE day SET label = ?, sort_order = ? WHERE id = ?');
  days.forEach((d, i) => up.run(`#${d.id}`, i + 1, d.id));   // free every label first (label is UNIQUE)
  days.forEach((d, i) => {
    let label = d.label;
    if (d.date) { label = dayLabel(d.date, multi_week, lang); if (kept.has(label)) label = dayLabel(d.date, true, lang); }
    up.run(label, i + 1, d.id);
  });
}

// Dates for days that only have them in the label ("SREDA 2. 12."), the period from them, and generated labels.
// Used by the v10 migration and for a database made from seed.sql.
export function fillDayDates(conn, refIso) {
  const taken = new Set(conn.prepare('SELECT date FROM day WHERE date IS NOT NULL').all().map(d => d.date));
  const up = conn.prepare('UPDATE day SET date = ? WHERE id = ?');
  for (const d of conn.prepare('SELECT id, label FROM day WHERE date IS NULL ORDER BY sort_order, id').all()) {
    const iso = labelToIso(d.label, refIso);
    if (!iso || taken.has(iso)) continue;
    taken.add(iso); up.run(iso, d.id);
  }
  if (!getSetting(conn, 'start_date') && taken.size) {
    const dates = [...taken].sort();
    setPeriod(conn, dates[0], dates.at(-1));
  }
  relabelDays(conn);
}
