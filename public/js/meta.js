// Shared page data (round, days, teachers, stanja, …) and the colours / grids several pages use
import { el, toast } from './dom.js';
import { get, setPref, simTime } from './api.js';

export let meta = { settings: { max_periods: 14, max_alternatives: 3, max_presenters: 4 }, days: [], teachers: [], students: [], stanja: [], period_times: [], rounds: [] };

// Reload /api/meta and the header (round switcher, teacher list, Minili termini badge)
export async function loadMeta() {
  meta = await get('/api/meta');
  setPref('round', meta.round.id);
  document.title = `Predstavitve — ${meta.round.name}`;
  document.getElementById('teachers').replaceChildren(...meta.teachers.map(t => el('option', { value: t })));
  document.getElementById('round').replaceChildren(...meta.rounds.map(r => el('option', { value: r.id, selected: r.id === meta.round.id }, r.name)));
  simBanner();
  document.querySelector('nav a[href="#minili"]')?.replaceChildren('Minili termini', meta.n_passed ? el('span', { class: 'badge' }, meta.n_passed) : '');
}

// Staging: a strip under the header while ?time= simulates a date / time, with a link back to the real time
function simBanner() {
  const bar = document.getElementById('sim');
  const real = location.pathname + location.hash;
  if (meta.simulated) {
    const d = new Date(meta.now);
    bar.replaceChildren(`⏱ Simuliran čas: ${d.toLocaleDateString('sl-SI', { weekday: 'long', day: 'numeric', month: 'numeric', year: 'numeric' })} ob ${meta.now.slice(11)} — `,
      'Minili termini, »danes« in ostalo delujejo, kot da je zdaj ta čas (samo na tej povezavi; Discord ob uri pošilja po pravem času). ',
      el('a', { href: real }, 'Nazaj na pravi čas'));
  } else if (simTime && meta.staging) {
    bar.replaceChildren(`⚠ Neveljaven ?time=${simTime} — uporabi obliko 2026-12-03T14:52. Velja pravi čas. `, el('a', { href: real }, 'Odstrani'));
  }
  bar.hidden = !meta.simulated && !(simTime && meta.staging);
}

export const periods = () => Array.from({ length: meta.settings.max_periods }, (_, i) => i + 1);
// A period's time from Nastavitve → Časi ur, e.g. "07:30–08:15" ('' when not set)
export function periodTime(p) {
  const t = meta.period_times.find(x => x.period === p);
  return t && (t.start_time || t.end_time) ? `${t.start_time || '?'}–${t.end_time || '?'}` : '';
}
// The period number with its time below, as a timetable row header (th) or a table cell (td); copied as "3. (07:30–08:15)"
export const periodCell = (p, tag = 'td') => el(tag, { class: 'period', 'data-copy': p == null ? '' : `${p}.${periodTime(p) ? ` (${periodTime(p)})` : ''}` },
  String(p ?? ''), p != null && periodTime(p) && el('small', { class: 'time' }, periodTime(p)));
export const stanjeLabels = () => meta.stanja.map(s => s.label);
export const stanjeInfo = label => meta.stanja.find(s => s.label === label);

// Primarna opcija + the alternatives set in Nastavitve
export const optionName = n => (n === 0 ? 'Primarna opcija' : `Alternativa ${n}`);
export const optionLabels = () => [...Array.from({ length: meta.settings.max_alternatives + 1 }, (_, n) => [String(n), optionName(n)]), ['', 'Rabimo najdit alternativo']];
export const optionLabel = n => (n === null || n === undefined ? 'Rabimo najdit alternativo' : optionName(Number(n)));

// A stanje's own colour on a cell, with readable text in both themes
export function paintColor(td, color) {
  td.style.background = color || '';
  if (!color) { td.style.color = ''; return; }
  const [r, g, b] = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16));
  td.style.color = 0.299 * r + 0.587 * g + 0.114 * b < 140 ? '#fff' : '#111';
}

// Status colours (sheet Predstavitve, column AK)
export function statusClass(s) {
  if (!s) return '';
  if (s === 'Ni problemov') return 'c-green';
  if (s.startsWith('Samo en')) return 'c-orange';
  if (s.startsWith('Noben predavatelj')) return 'c-rose';
  return 'c-red';
}
// Number of presenters (sheet Urnik)
export const countClass = n => (n >= 2 ? 'c-green' : n === 1 ? 'c-orange' : 'c-red');

// Day × period grid; cellFn(dayId, period) → nodes. A cell with 2+ entries (several at the same hour) gets the clash colour.
export function grid(cellFn) {
  return el('table', { class: 'grid' },
    el('thead', {}, el('tr', {}, el('th', {}, 'Ura'), meta.days.map(d => el('th', {}, d.label)))),
    el('tbody', {}, periods().map(p => el('tr', {}, periodCell(p, 'th'), meta.days.map(d => {
      const items = [].concat(cellFn(d.id, p) || []);
      return items.length > 1
        ? el('td', { class: 'clash', title: `${items.length} hkrati` }, el('small', { class: 'clash-label' }, `⚠ ${items.length} hkrati`), items)
        : el('td', {}, items);
    })))));
}
export const CLASH_LEGEND = ['clash', 'Več predstavitev ob isti uri'];

// A class moved to another hour: its presenters were taken off and the students "pripravljen manjkati" then put on
export function willingText(code, w) {
  if (!w) return '';
  const parts = [];
  if (w.removed?.length) parts.push(`odstranjeni predavatelji (ob novi uri nimajo "manjkam"): ${w.removed.join(', ')}`);
  if (w.added.length) parts.push(`dodani predavatelji (pripravljeni manjkati): ${w.added.join(', ')}`);
  if (w.full.length) parts.push('ni prostora za vse dijake, ki so pripravljeni manjkati (največ predavateljev)');
  return parts.length ? `${code}: ${parts.join('; ')}` : '';
}
export function willingToast(code, w) { const t = willingText(code, w); if (t) toast(t); }
