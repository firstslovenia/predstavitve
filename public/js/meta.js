// Shared page data (round, days, teachers, stanja, …) and the colours / grids several pages use
import { el, toast } from './dom.js';
import { clearSimNonAdmin, clearSimTime, get, setPref, simNonAdmin, simTime } from './api.js';
import { LOCALE, T } from './i18n.js';

export let meta = { settings: { max_periods: 14, max_alternatives: 3, max_presenters: 4 }, days: [], teachers: [], students: [], stanja: [], period_times: [], rounds: [] };

// Reload /api/meta and the header (round switcher, teacher list, Minili termini badge)
export async function loadMeta() {
  meta = await get('/api/meta');
  setPref('round', meta.round.id);
  document.title = T('{0}Predstavitve — {name}', { 0: meta.staging ? '[STAGING] ' : '', name: meta.round.name });
  document.getElementById('teachers').replaceChildren(...meta.teachers.map(t => el('option', { value: t })));
  document.getElementById('round').replaceChildren(...meta.rounds.map(r => el('option', { value: r.id, selected: r.id === meta.round.id }, r.name)));
  const badge = document.getElementById('staging');
  badge.hidden = !meta.staging;
  badge.replaceChildren('STAGING', meta.commit ? el('a', { class: 'commit', href: `https://github.com/firstslovenia/predstavitve/commit/${meta.commit}`,
    target: '_blank', rel: 'noopener', title: `Commit ${meta.commit}` }, meta.commit.slice(0, 7)) : '');
  simBanner();
  adminBanner();
  // SQL only for admins (ADMIN_USERS; the server refuses everyone else too)
  document.querySelector('nav a[href="#sql"]').hidden = !meta.admin;
  document.querySelector('nav a[href="#minili"]')?.replaceChildren(T('Minili termini'), meta.n_passed ? el('span', { class: 'badge' }, meta.n_passed) : '');
}

// Staging: a strip under the header while ?time= simulates a date / time, with a link back to the real time
function simBanner() {
  const bar = document.getElementById('sim'), t = simTime();
  const back = text => el('a', { href: '#', onclick: e => { e.preventDefault(); clearSimTime(); } }, text);
  if (meta.simulated) {
    const d = new Date(meta.now);
    bar.replaceChildren(T('⏱ Simuliran čas: {0} ob {1} — ', { 0: d.toLocaleDateString(LOCALE, { weekday: 'long', day: 'numeric', month: 'numeric', year: 'numeric' }), 1: meta.now.slice(11) }),
      T('Minili termini, »danes« in ostalo delujejo, kot da je zdaj ta čas (samo v tem zavihku; Discord ob uri pošilja po pravem času). '),
      back(T('Nazaj na pravi čas')));
  } else if (t && meta.staging) {
    bar.replaceChildren(T('⚠ Neveljaven time={t} — uporabi obliko 2026-12-03T14:52. Velja pravi čas. ', { t }), back(T('Odstrani')));
  }
  bar.hidden = !meta.simulated && !(t && meta.staging);
}

// Staging: a strip while ?admin=false makes this tab act as a non-admin, with a link back
function adminBanner() {
  const bar = document.getElementById('simadmin');
  const on = !!meta.admin_simulated || (meta.staging && simNonAdmin());
  if (on) bar.replaceChildren(T('👤 Simuliran ne-admin: strani in strežnik se obnašajo, kot da nisi admin (samo v tem zavihku). '),
    el('a', { href: '#', onclick: e => { e.preventDefault(); clearSimNonAdmin(); } }, T('Nazaj na admina')));
  bar.hidden = !on;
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
export const optionName = n => (n === 0 ? T('Primarna opcija') : T('Alternativa {n}', { n }));
export const optionLabels = () => [...Array.from({ length: meta.settings.max_alternatives + 1 }, (_, n) => [String(n), optionName(n)]), ['', T('Rabimo najdit alternativo')]];
export const optionLabel = n => (n === null || n === undefined ? T('Rabimo najdit alternativo') : optionName(Number(n)));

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
// With onPick(dayId, period, td) every cell can be clicked (or Enter / Space) and is marked .focus when picked.
export function grid(cellFn, onPick) {
  const pickable = td => {
    if (!onPick) return td;
    const pick = () => { td.closest('table').querySelectorAll('td.focus').forEach(x => x.classList.remove('focus')); td.classList.add('focus'); onPick(td); };
    td.classList.add('pick-cell');
    td.tabIndex = 0;
    td.addEventListener('click', pick);
    td.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
    return td;
  };
  return el('table', { class: 'grid' + (onPick ? ' pick-grid' : '') },
    el('thead', {}, el('tr', {}, el('th', {}, T('Ura')), meta.days.map(d => el('th', {}, d.label)))),
    el('tbody', {}, periods().map(p => el('tr', {}, periodCell(p, 'th'), meta.days.map(d => {
      const items = [].concat(cellFn(d.id, p) || []);
      const td = items.length > 1
        ? el('td', { class: 'clash', title: T('{n} hkrati', { n: items.length }) }, el('small', { class: 'clash-label' }, T('⚠ {n} hkrati', { n: items.length })), items)
        : el('td', {}, items);
      td.dataset.cell = `${d.id}-${p}`;
      return pickable(td);
    })))));
}
export const CLASH_LEGEND = ['clash', T('Več predstavitev ob isti uri')];

// A class moved to another hour: its presenters were taken off and the students "pripravljen manjkati" then put on
export function willingText(code, w) {
  if (!w) return '';
  const parts = [];
  if (w.removed?.length) parts.push(T('odstranjeni predavatelji (ob novi uri nimajo "manjkam"): {0}', { 0: w.removed.join(', ') }));
  if (w.added.length) parts.push(T('dodani predavatelji (pripravljeni manjkati): {0}', { 0: w.added.join(', ') }));
  if (w.full.length) parts.push(T('ni prostora za vse dijake, ki so pripravljeni manjkati (največ predavateljev)'));
  return parts.length ? `${code}: ${parts.join('; ')}` : '';
}
export function willingToast(code, w) { const t = willingText(code, w); if (t) toast(t); }
