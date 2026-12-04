// Pregled "manjkam": how many students are willing to miss each hour (pripravljen manjkati, set per hour on Dijaki),
// as a day × period grid. Clicking an hour lists the students (class, lesson then, presentations they already have)
// and the unconfirmed classes with their lesson at that hour (v.sync.si); "Dodeli to uro" makes it the class's slot.
import { el, legend, toast, txt } from '../dom.js';
import { api, get, hashParams, pref, setPref } from '../api.js';
import { meta, periodCell, periodTime, periods, willingText } from '../meta.js';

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
  // Unconfirmed classes (stanje not potrjeno / opravljeno) and what they have at that hour, with "Dodeli to uro"
  let hourReq = 0;

  // ?admin=true (undocumented): every student and what they have at the clicked hour
  const admin = [hashParams(), new URLSearchParams(location.search)].some(x => x.get('admin') === 'true');
  let allReq = 0;
  async function allStudentsSection(day, p, box, open) {
    const req = ++allReq;
    let rows;
    try { rows = await get(`/api/students-at?day_id=${day.id}&period=${p}`); } catch { return; }
    if (req !== allReq) return;
    const lesson = r => r.subject === '/' ? 'prosto'
      : r.subject ? txt(r.subject)
      : r.alternatives ? JSON.parse(r.alternatives).map(a => a.subject).join(' / ') + ' (ni izbrano)'
      : el('span', { class: 'check-hint' }, r.imported ? '' : 'ni urnika');
    const flag = v => v === 1 ? '1' : v === 0 ? '0' : '';
    box.replaceChildren(
      el('h4', {}, `Vsi dijaki ob tej uri (${rows.length})`),
      el('table', { class: 'willing-list' },
        el('thead', {}, el('tr', {}, ['Ime Priimek', 'Oddelek', 'Predmet', 'Profesor', 'J', 'opr.', 'manjkam', 'Predstavlja'].map(h => el('th', {}, h)))),
        el('tbody', {}, rows.map(r => el('tr', { class: r.opravicilo === 1 || r.subject === '/' ? 'c-green' : r.jaka === 1 ? 'c-yellow' : r.jaka === 0 ? 'c-lav' : '' },
          el('td', {}, el('a', { href: '#dijaki', title: 'Odpri urnik dijaka pri tej uri', onclick: e => { e.preventDefault(); open(r); } }, r.name)),
          el('td', {}, txt(r.student_class)),
          el('td', {}, lesson(r)),
          el('td', {}, txt(r.teacher)),
          el('td', {}, flag(r.jaka)),
          el('td', {}, flag(r.opravicilo)),
          el('td', {}, r.willing ? '✓' : ''),
          el('td', {}, r.presenting ? el('span', { class: 'pres' }, r.presenting.split(', ').map(c => el('b', {}, '▶ ' + c))) : ''))))));
  }
  async function unconfirmedSection(day, p, box) {
    const req = ++hourReq;
    box.replaceChildren(el('h4', {}, 'Nepotrjeni oddelki ob tej uri'), el('p', { class: 'check-hint' }, 'Berem urnike z v.sync.si …'));
    let data;
    try { data = await get(`/api/unconfirmed-at?day_id=${day.id}&period=${p}`); } catch { return; }
    if (req !== hourReq) return;   // another hour was clicked meanwhile
    const when = `${day.label}, ${p}. ura`;
    const lessonCells = c => {
      if (c.lesson === null) return [el('td', { colspan: 3, class: 'check-hint' }, 'ni na v.sync.si')];
      if (!c.lesson) return [el('td', { colspan: 3, class: 'check-hint' }, '?')];
      if (c.lesson.free) return [el('td', { colspan: 3 }, 'prosto')];
      return [el('td', {}, txt(c.lesson.subject) + (c.lesson.groups ? ` (${c.lesson.groups} skupine)` : '')),
        el('td', {}, txt(c.lesson.room)), el('td', {}, txt(c.lesson.teacher || c.lesson.apiTeacher))];
    };
    const current = c => c.day_id !== null && c.period !== null ? `${c.day_label}, ${c.period}. ura` : null;
    async function assign(c) {
      const cur = current(c);
      const msg = `Dodelim oddelku ${c.code} termin ${when}?\n\n`
        + (cur ? `Zdaj ima izbran termin: ${cur}. Ta ostane med opcijami, izbran pa bo novi.\n` : 'Zdaj nima izbranega termina.\n')
        + (c.option_here !== null ? `Ta ura je že v opciji ${c.option_here === 0 ? 'primarna' : `alternativa ${c.option_here}`} — izberem jo.\n`
          : 'Uro vpišem v prvo prazno opcijo (učilnica, predmet in učitelj z v.sync.si).\n')
        + 'Predavatelji, ki ob novi uri nimajo "manjkam", se odstranijo; dodajo se dijaki, ki so takrat pripravljeni manjkati.\n'
        + 'Stanje se ne spremeni.';
      if (!confirm(msg)) return;
      let r;
      try { r = await api('POST', `/api/classes/${encodeURIComponent(c.code)}/assign`, { day_id: day.id, period: p }, { quiet: true }); } catch { return; }
      const label = r.option_no === 0 ? 'primarna' : `alternativa ${r.option_no}`;
      toast([`${c.code}: izbran termin ${when} (${label}${r.created ? ', nova opcija' : ''}).`,
        willingText(c.code, r.willing), r.warning, r.addedTeachers?.length && `Dodani profesorji: ${r.addedTeachers.join(', ')}`].filter(Boolean).join('\n'));
      await pageManjkam(root);   // counts, presentation codes and this hour again
    }
    const rows = data.classes;
    box.replaceChildren(
      el('h4', {}, 'Nepotrjeni oddelki ob tej uri'),
      el('p', { class: 'check-hint' }, 'Oddelki, katerih stanje še ni potrjeno, in kaj imajo ob tej uri po urniku na v.sync.si. '
        + '"Dodeli to uro" nastavi to uro kot izbrani termin oddelka (kot izbira opcije na strani Termini).'),
      data.error ? el('p', { class: 'check-hint' }, `⚠ ${data.error}`) : '',
      rows.length
        ? el('table', { class: 'willing-list unconfirmed-list' },
          el('thead', {}, el('tr', {}, ['Oddelek', 'Stanje', 'Predmet', 'Učilnica', 'Profesor', 'Izbrani termin', ''].map(h => el('th', {}, h)))),
          el('tbody', {}, rows.map(c => {
            const here = c.day_id === day.id && c.period === p;
            return el('tr', { class: here ? 'c-green' : '' },
              el('td', { class: 'nowrap' }, el('b', {}, c.code)),
              el('td', {}, txt(c.stanje)),
              lessonCells(c),
              el('td', {}, current(c) || el('span', { class: 'check-hint' }, 'ni izbran')),
              el('td', {}, here ? 'že izbrano'
                : el('button', { disabled: c.option_here === null && !c.has_empty,
                  title: c.option_here === null && !c.has_empty ? 'Ni prazne opcije — sprosti eno na Termini ali povečaj Največ alternativ' : `Izberi ${when} kot termin za ${c.code}`,
                  onclick: () => assign(c) }, 'Dodeli to uro')));
          })))
        : el('p', {}, 'Vsi oddelki imajo potrjen termin.'));
  }

  function showHour(key) {
    selected = key;
    setPref('manjkam.cell', key);
    cells.forEach((td, k) => td.classList.toggle('focus', k === key));
    const [d, p] = key.split('-').map(Number);
    const day = meta.days.find(x => x.id === d);
    if (!day) { panel.replaceChildren(el('p', { class: 'check-hint' }, 'Klikni uro v urniku, da vidiš dijake.')); return; }
    const rows = at(willing, d, p), pres = at(schedule, d, p);
    const box = el('div', { class: 'unconfirmed' });
    const allBox = el('div', { class: 'unconfirmed' });
    const open = r => { setPref('dijaki.sel', r.name); setPref('dijaki.focus', key); location.hash = '#dijaki'; };
    panel.replaceChildren(...[   // replaceChildren would print false as text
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
          el('td', {}, r.presenting ? el('span', { class: 'pres' }, r.presenting.split(', ').map(c => el('b', {}, '▶ ' + c))) : ''))))),
      admin && allBox,
      box].filter(Boolean));
    if (admin) allStudentsSection(day, p, allBox, open);
    unconfirmedSection(day, p, box);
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
