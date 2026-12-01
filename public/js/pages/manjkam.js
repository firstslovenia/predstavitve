// Pregled "manjkam": how many students are willing to miss each hour (pripravljen manjkati, set per hour on Dijaki),
// as a day × period grid. Clicking an hour lists the students (class, lesson then, presentations they already have).
import { el, legend, txt } from '../dom.js';
import { get, pref, setPref } from '../api.js';
import { meta, periodCell, periodTime, periods } from '../meta.js';

const dijakov = n => `${n} ${n % 100 === 1 ? 'dijak' : n % 100 === 2 ? 'dijaka' : [3, 4].includes(n % 100) ? 'dijaki' : 'dijakov'}`;

export default async function pageManjkam(root) {
  const [willing, schedule] = await Promise.all([get('/api/willing'), get('/api/schedule')]);
  const at = (list, d, p) => list.filter(r => r.day_id === d && r.period === p);
  const counts = meta.days.flatMap(d => periods().map(p => at(willing, d.id, p).length));
  const max = Math.max(1, ...counts);
  const nStudents = new Set(willing.map(r => r.name)).size;

  let selected = pref('manjkam.cell', '');
  const panel = el('div', { class: 'willing-panel' });
  const cells = new Map();

  // The students of one hour: name (opens their timetable on Dijaki at that hour), class, lesson then, flags
  function showHour(key) {
    selected = key;
    setPref('manjkam.cell', key);
    cells.forEach((td, k) => td.classList.toggle('focus', k === key));
    const [d, p] = key.split('-').map(Number);
    const day = meta.days.find(x => x.id === d);
    if (!day) { panel.replaceChildren(el('p', { class: 'check-hint' }, 'Klikni uro v urniku, da vidiš dijake.')); return; }
    const rows = at(willing, d, p), pres = at(schedule, d, p);
    const open = r => { setPref('dijaki.sel', r.name); setPref('dijaki.focus', key); location.hash = '#dijaki'; };
    panel.replaceChildren(
      el('h3', {}, `${day.label}, ${p}. ura${periodTime(p) ? ` (${periodTime(p)})` : ''}`),
      el('p', {}, rows.length ? `Pripravljenih manjkati: ${dijakov(rows.length)}.` : 'Ob tej uri ni nihče pripravljen manjkati.'),
      pres.length > 0 && el('p', {}, 'Predstavitve ob tej uri: ',
        el('span', { class: 'pres' }, pres.map(c => el('span', { title: `${c.n_presenters} predavateljev — ${c.status}` }, `${c.code} (${c.n_presenters})`)))),
      rows.length > 0 && el('table', { class: 'willing-list' },
        el('thead', {}, el('tr', {}, ['Ime Priimek', 'Oddelek', 'Predmet', 'Profesor', 'Predstavlja'].map(h => el('th', {}, h)))),
        el('tbody', {}, rows.map(r => el('tr', { class: r.opravicilo === 1 || r.subject === '/' ? 'c-green' : r.jaka === 1 ? 'c-yellow' : r.jaka === 0 ? 'c-lav' : '' },
          el('td', {}, el('a', { href: '#dijaki', title: 'Odpri urnik dijaka pri tej uri', onclick: e => { e.preventDefault(); open(r); } }, r.name)),
          el('td', {}, txt(r.student_class)),
          el('td', {}, r.subject === '/' ? 'prosto' : txt(r.subject)),
          el('td', {}, txt(r.teacher)),
          el('td', {}, r.presenting ? el('span', { class: 'pres' }, r.presenting.split(', ').map(c => el('b', {}, '▶ ' + c))) : ''))))));
  }

  const cell = (d, p) => {
    const key = `${d}-${p}`, rows = at(willing, d, p), pres = at(schedule, d, p);
    const n = rows.length;
    const td = el('td', {
      class: 'willing-cell', tabindex: 0, 'data-cell': key,
      title: n ? rows.map(r => `${r.name}${r.student_class ? ` (${r.student_class})` : ''}`).join('\n') : 'Nihče ni pripravljen manjkati',
      onclick: () => showHour(key),
      onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); showHour(key); } },
    },
    n ? el('span', { class: 'willing-count' }, n) : pres.length ? el('span', { class: 'willing-count none' }, '0') : '',
    pres.length > 0 && el('span', { class: 'pres' }, pres.map(c => el('span', { title: `predstavitev ${c.code}` }, c.code))));
    // heat: the more students, the stronger the colour (the busiest hour = full strength)
    if (n) td.style.setProperty('--heat', `${Math.round(8 + 54 * n / max)}%`);
    cells.set(key, td);
    return td;
  };

  root.replaceChildren(
    el('h2', {}, 'Kdo lahko manjka'),
    el('p', {}, `Koliko dijakov je pripravljenih manjkati ob posamezni uri (kljukica "manjkam" pri urniku dijaka na strani Dijaki). `
      + `Skupaj ${dijakov(nStudents)} z vsaj eno tako uro. Oznaka pod številom (npr. E1A) je predstavitev ob tej uri. Klikni uro, da vidiš imena.`),
    meta.days.length
      ? el('div', { class: 'willing-layout' },
        el('table', { class: 'grid willing-grid' },
          el('thead', {}, el('tr', {}, el('th', {}, 'Ura'), meta.days.map(d => el('th', {}, d.label)))),
          el('tbody', {}, periods().map(p => el('tr', {}, periodCell(p, 'th'), meta.days.map(d => cell(d.id, p)))))),
        panel)
      : el('p', {}, 'Ni še nobenega dneva — dodaj jih v Nastavitvah.'),
    legend([['willing-heat', 'Število dijakov, ki so pripravljeni manjkati (močnejša barva = več)'],
      ['c-green', 'Seznam: opravičen ali prosta ura'], ['c-yellow', 'Seznam: Jaka = 1'], ['c-lav', 'Seznam: Jaka = 0']]));
  showHour(selected);
}
