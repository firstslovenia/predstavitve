// Pregled "manjkam": how many students are willing to miss each hour (pripravljen manjkati, set per hour on Dijaki),
// as a day × period grid. Clicking an hour lists the students (class, lesson then, presentations they already have)
// and the unconfirmed classes with their lesson at that hour (v.sync.si); "Dodeli to uro" makes it the class's slot.
import { el, legend, toast, txt } from '../dom.js';
import { api, get, pref, setPref } from '../api.js';
import { meta, periodCell, periodTime, periods, willingText } from '../meta.js';
import { P, T } from '../i18n.js';

const dijakov = n => P(n, '{n} dijak|{n} dijaka|{n} dijaki|{n} dijakov');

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

  // Admins (ADMIN_USERS, from the proxy's Basic auth login): every student and what they have at the clicked hour
  const admin = meta.admin;
  let allReq = 0;
  async function allStudentsSection(day, p, box, open) {
    const req = ++allReq;
    let rows;
    try { rows = await get(`/api/students-at?day_id=${day.id}&period=${p}`); } catch { return; }
    if (req !== allReq) return;
    const lesson = r => r.subject === '/' ? T('prosto')
      : r.subject ? txt(r.subject)
      : r.alternatives ? JSON.parse(r.alternatives).map(a => a.subject).join(' / ') + T(' (ni izbrano)')
      : el('span', { class: 'check-hint' }, r.imported ? '' : T('ni urnika'));
    const flag = v => v === 1 ? '1' : v === 0 ? '0' : '';
    box.replaceChildren(
      el('h4', {}, T('Vsi dijaki ob tej uri ({n})', { n: rows.length })),
      el('table', { class: 'willing-list' },
        el('thead', {}, el('tr', {}, [T('Ime Priimek'), T('Oddelek'), T('Predmet'), T('Profesor'), 'J', T('opr.'), T('manjkam'), T('Predstavlja')].map(h => el('th', {}, h)))),
        el('tbody', {}, rows.map(r => el('tr', { class: r.opravicilo === 1 || r.subject === '/' ? 'c-green' : r.jaka === 1 ? 'c-yellow' : r.jaka === 0 ? 'c-lav' : '' },
          el('td', {}, el('a', { href: '#dijaki', title: T('Odpri urnik dijaka pri tej uri'), onclick: e => { e.preventDefault(); open(r); } }, r.name)),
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
    box.replaceChildren(el('h4', {}, T('Nepotrjeni oddelki ob tej uri')), el('p', { class: 'check-hint' }, T('Berem urnike z v.sync.si …')));
    let data;
    try { data = await get(`/api/unconfirmed-at?day_id=${day.id}&period=${p}`); } catch { return; }
    if (req !== hourReq) return;   // another hour was clicked meanwhile
    const when = T('{label}, {p}. ura', { label: day.label, p });
    const lessonCells = c => {
      if (c.lesson === null) return [el('td', { colspan: 3, class: 'check-hint' }, T('ni na v.sync.si'))];
      if (!c.lesson) return [el('td', { colspan: 3, class: 'check-hint' }, '?')];
      if (c.lesson.free) return [el('td', { colspan: 3 }, T('prosto'))];
      return [el('td', {}, txt(c.lesson.subject) + (c.lesson.groups ? T(' ({groups} skupine)', { groups: c.lesson.groups }) : '')),
        el('td', {}, txt(c.lesson.room)), el('td', {}, txt(c.lesson.teacher || c.lesson.apiTeacher))];
    };
    const current = c => c.day_id !== null && c.period !== null ? T('{day_label}, {period}. ura', { day_label: c.day_label, period: c.period }) : null;
    async function assign(c) {
      const cur = current(c);
      const msg = T('Dodelim oddelku {code} termin {when}?\n\n', { code: c.code, when })
        + (cur ? T('Zdaj ima izbran termin: {cur}. Ta ostane med opcijami, izbran pa bo novi.\n', { cur }) : T('Zdaj nima izbranega termina.\n'))
        + (c.option_here !== null ? T('Ta ura je že v opciji {0} — izberem jo.\n', { 0: c.option_here === 0 ? T('primarna') : T('alternativa {option_here}', { option_here: c.option_here }) })
          : T('Uro vpišem v prvo prazno opcijo (učilnica, predmet in učitelj z v.sync.si).\n'))
        + T('Predavatelji, ki ob novi uri nimajo "manjkam", se odstranijo; dodajo se dijaki, ki so takrat pripravljeni manjkati.\n')
        + T('Stanje se ne spremeni.');
      if (!confirm(msg)) return;
      let r;
      try { r = await api('POST', `/api/classes/${encodeURIComponent(c.code)}/assign`, { day_id: day.id, period: p }, { quiet: true }); } catch { return; }
      const label = r.option_no === 0 ? T('primarna') : T('alternativa {option_no}', { option_no: r.option_no });
      toast([T('{code}: izbran termin {when} ({label}{3}).', { code: c.code, when, label, 3: r.created ? T(', nova opcija') : '' }),
        willingText(c.code, r.willing), r.warning, r.addedTeachers?.length && T('Dodani profesorji: {0}', { 0: r.addedTeachers.join(', ') })].filter(Boolean).join('\n'));
      await pageManjkam(root);   // counts, presentation codes and this hour again
    }
    const rows = data.classes;
    box.replaceChildren(
      el('h4', {}, T('Nepotrjeni oddelki ob tej uri')),
      el('p', { class: 'check-hint' }, T('Oddelki, katerih stanje še ni potrjeno, in kaj imajo ob tej uri po urniku na v.sync.si. ')
        + T('"Dodeli to uro" nastavi to uro kot izbrani termin oddelka (kot izbira opcije na strani Termini).')),
      data.error ? el('p', { class: 'check-hint' }, `⚠ ${data.error}`) : '',
      rows.length
        ? el('table', { class: 'willing-list unconfirmed-list' },
          el('thead', {}, el('tr', {}, [T('Oddelek'), T('Stanje'), T('Predmet'), T('Učilnica'), T('Profesor'), T('Izbrani termin'), ''].map(h => el('th', {}, h)))),
          el('tbody', {}, rows.map(c => {
            const here = c.day_id === day.id && c.period === p;
            return el('tr', { class: here ? 'c-green' : '' },
              el('td', { class: 'nowrap' }, el('b', {}, c.code)),
              el('td', {}, txt(c.stanje)),
              lessonCells(c),
              el('td', {}, current(c) || el('span', { class: 'check-hint' }, T('ni izbran'))),
              el('td', {}, here ? T('že izbrano')
                : el('button', { disabled: c.option_here === null && !c.has_empty,
                  title: c.option_here === null && !c.has_empty ? T('Ni prazne opcije — sprosti eno na Termini ali povečaj Največ alternativ') : T('Izberi {when} kot termin za {code}', { when, code: c.code }),
                  onclick: () => assign(c) }, T('Dodeli to uro'))));
          })))
        : el('p', {}, T('Vsi oddelki imajo potrjen termin.')));
  }

  function showHour(key) {
    selected = key;
    setPref('manjkam.cell', key);
    cells.forEach((td, k) => td.classList.toggle('focus', k === key));
    const [d, p] = key.split('-').map(Number);
    const day = meta.days.find(x => x.id === d);
    if (!day) { panel.replaceChildren(el('p', { class: 'check-hint' }, T('Klikni uro v urniku, da vidiš dijake.'))); return; }
    const rows = at(willing, d, p), pres = at(schedule, d, p);
    const box = el('div', { class: 'unconfirmed' });
    const allBox = el('div', { class: 'unconfirmed' });
    const open = r => { setPref('dijaki.sel', r.name); setPref('dijaki.focus', key); location.hash = '#dijaki'; };
    panel.replaceChildren(...[   // replaceChildren would print false as text
      el('h3', {}, T('{label}, {p}. ura{2}', { label: day.label, p, 2: periodTime(p) ? ` (${periodTime(p)})` : '' })),
      el('p', {}, rows.length ? T('Pripravljenih manjkati: {0}.', { 0: dijakov(rows.length) }) : T('Ob tej uri ni nihče pripravljen manjkati.')),
      pres.length > 0 && el('p', {}, T('Predstavitve ob tej uri: '),
        el('span', { class: 'pres' }, pres.map(c => el('span', { title: T('{n_presenters} predavateljev — {status}', { n_presenters: c.n_presenters, status: T(c.status) }) }, `${c.code} (${c.n_presenters})`)))),
      rows.length > 0 && el('table', { class: 'willing-list' },
        el('thead', {}, el('tr', {}, [T('Ime Priimek'), T('Oddelek'), T('Predmet'), T('Profesor'), T('Predstavlja')].map(h => el('th', {}, h)))),
        el('tbody', {}, rows.map(r => el('tr', { class: r.opravicilo === 1 || r.subject === '/' ? 'c-green' : r.jaka === 1 ? 'c-yellow' : r.jaka === 0 ? 'c-lav' : '' },
          el('td', {}, el('a', { href: '#dijaki', title: T('Odpri urnik dijaka pri tej uri'), onclick: e => { e.preventDefault(); open(r); } }, r.name)),
          el('td', {}, txt(r.student_class)),
          el('td', {}, r.subject === '/' ? T('prosto') : txt(r.subject)),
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
      title: n ? rows.map(r => `${r.name}${r.student_class ? ` (${r.student_class})` : ''}`).join('\n') : T('Nihče ni pripravljen manjkati'),
      onclick: () => showHour(key),
      onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); showHour(key); } },
    },
    n ? el('span', { class: 'willing-count' }, n) : pres.length ? el('span', { class: 'willing-count none' }, '0') : '',
    pres.length > 0 && el('span', { class: 'pres' }, pres.map(c => el('span', { title: T('predstavitev {code}', { code: c.code }) }, c.code))));
    // heat: the more students, the stronger the colour (the busiest hour = full strength)
    if (n) td.style.setProperty('--heat', `${Math.round(8 + 54 * n / max)}%`);
    cells.set(key, td);
    return td;
  };

  root.replaceChildren(
    el('h2', {}, T('Kdo lahko manjka')),
    el('p', {}, T('Koliko dijakov je pripravljenih manjkati ob posamezni uri (kljukica "manjkam" pri urniku dijaka na strani Dijaki). ')
      + T('Skupaj {0} z vsaj eno tako uro. Oznaka pod številom (npr. E1A) je predstavitev ob tej uri. Klikni uro, da vidiš imena.', { 0: dijakov(nStudents) })),
    meta.days.length
      ? el('div', { class: 'willing-layout' },
        el('table', { class: 'grid willing-grid' },
          el('thead', {}, el('tr', {}, el('th', {}, T('Ura')), meta.days.map(d => el('th', {}, d.label)))),
          el('tbody', {}, periods().map(p => el('tr', {}, periodCell(p, 'th'), meta.days.map(d => cell(d.id, p)))))),
        panel)
      : el('p', {}, T('Ni še nobenega dneva — dodaj jih v Nastavitvah.')),
    legend([['willing-heat', T('Število dijakov, ki so pripravljeni manjkati (močnejša barva = več)')],
      ['c-green', T('Seznam: opravičen ali prosta ura')], ['c-yellow', T('Seznam: Jaka = 1')], ['c-lav', T('Seznam: Jaka = 0')]]));
  showHour(selected);
}
