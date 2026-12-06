// Read-only pages: Urnik, Urnik dijaka, Opravičevanje, Urnik profesorja, Manjkajoča opravičila
import { el, hideableTable, input, legend, select, txt } from '../dom.js';
import { get, pref, qs, setPref } from '../api.js';
import { CLASH_LEGEND, countClass, grid, meta, periodCell, periodTime, statusClass } from '../meta.js';
import { T } from '../i18n.js';

// Sheet "Urnik": which class presents when. Clicking an hour shows its presentations beside the grid: room, teacher,
// subject, stanje, comment and every presenter (oddelek, their own lesson then, excused / Jaka).
const presenterClass = r => (r.opravicilo === 1 ? 'c-green' : r.jaka === 1 ? 'c-yellow' : r.jaka === 0 ? 'c-lav' : '');
const presenterState = r => (r.subject_at_hour === '/' ? T('prosto') : r.opravicilo === 1 ? T('opravičen') : r.jaka === 1 ? T('verjetno lahko') : r.jaka === 0 ? T('profesor ni obveščen') : '');
export async function pageUrnik(root) {
  const [rows, presenters] = await Promise.all([get('/api/schedule'), get('/api/schedule-presenters')]);
  const at = (d, p) => rows.filter(r => r.day_id === d && r.period === p);
  const panel = el('aside', { class: 'hour-drawer', hidden: true });
  const close = () => { panel.hidden = true; root.querySelectorAll('td.focus').forEach(x => x.classList.remove('focus')); };
  const onKey = e => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  window.addEventListener('hashchange', () => document.removeEventListener('keydown', onKey), { once: true });

  function showHour(key) {
    panel.hidden = false;
    const [d, p] = key.split('-').map(Number);
    const day = meta.days.find(x => x.id === d);
    if (!day || !p) { close(); return; }
    const list = at(d, p);
    const who = list.flatMap(c => presenters.filter(x => x.class_code === c.code));
    panel.replaceChildren(...[
      el('button', { type: 'button', class: 'del drawer-close', title: T('Zapri (Esc)'), onclick: close }, '✕'),
      el('h3', {}, T('{label}, {p}. ura{2}', { label: day.label, p, 2: periodTime(p) ? ` (${periodTime(p)})` : '' })),
      !list.length && el('p', {}, T('Ob tej uri ni predstavitev.')),
      list.length > 1 && el('p', {}, T('⚠ {n} predstavitve hkrati. Predavatelji skupaj: {n2}.', { n: list.length, n2: who.length })),
      ...list.map(c => {
        const mine = presenters.filter(x => x.class_code === c.code);
        const comment = c.comment ? c.comment.replace(/^!\s*/, '') : '';
        return el('div', { class: 'hour-card' },
          el('h4', {}, el('span', { class: 'code ' + countClass(c.n_presenters) }, c.code),
            el('small', { class: 'status ' + statusClass(c.status) }, T(c.status))),
          el('table', { class: 'hour-info' }, el('tbody', {},
            el('tr', {}, el('th', {}, T('Učilnica')), el('td', {}, txt(c.room) || '—')),
            el('tr', {}, el('th', {}, T('Profesor')), el('td', {}, txt(c.teacher) || '—')),
            el('tr', {}, el('th', {}, T('Predmet')), el('td', {}, c.subject === '/' ? T('prosto') : txt(c.subject) || '—')),
            el('tr', {}, el('th', {}, T('Stanje')), el('td', {}, txt(c.stanje) || '—')),
            comment && el('tr', {}, el('th', {}, T('Komentar')), el('td', {}, (c.comment.startsWith('!') ? '❗ ' : '💬 ') + comment)))),
          mine.length
            ? el('table', { class: 'willing-list' },
              el('thead', {}, el('tr', {}, [T('Predavatelj'), T('Oddelek'), T('Ima takrat'), T('Profesor'), T('Opravičilo')].map(h => el('th', {}, h)))),
              el('tbody', {}, mine.map(r => el('tr', { class: presenterClass(r) },
                el('td', {}, el('a', { href: '#dijak', title: T('Odpri urnik dijaka'), onclick: e => { e.preventDefault(); setPref('dijak.name', r.name); location.hash = '#dijak'; } }, r.name)),
                el('td', {}, txt(r.student_class)),
                el('td', {}, r.subject_at_hour === '/' ? T('prosto') : txt(r.subject_at_hour)),
                el('td', {}, txt(r.profesor)),
                el('td', {}, presenterState(r))))))
            : el('p', {}, T('Ni še predavateljev.')));
      })].filter(Boolean));
  }

  root.replaceChildren(el('h2', {}, T('Urnik predstavitev')),
    el('p', {}, T('Klikni uro, da vidiš učilnico, profesorja, predmet in vse predavatelje ob tej uri.')),
    grid((dayId, p) => at(dayId, p).map(r =>
        el('span', { class: 'code ' + countClass(r.n_presenters), title: T('{n_presenters} predavateljev — {1}, uč. {2}', { n_presenters: r.n_presenters, 1: r.teacher || '', 2: r.room || '' }) },
          r.code, el('small', { class: 'status' }, T(r.status)))), td => showHour(td.dataset.cell)),
    panel,
    legend([['c-red', T('Ni predavateljev')], ['c-orange', T('1 predavatelj')], ['c-green', T('2 ali več predavateljev')], CLASH_LEGEND,
      ['c-green', T('Predavatelj: opravičen ali prosta ura')], ['c-yellow', T('Predavatelj: Jaka = 1')], ['c-lav', T('Predavatelj: Jaka = 0')]]));
}

// A page with controls whose values are remembered (pref prefix) and a part that reloads when they change
function controlled(root, title, prefix, defaults, controls, render) {
  const state = Object.fromEntries(Object.entries(defaults).map(([k, v]) => [k, pref(`${prefix}.${k}`, v)]));
  const out = el('div');
  const load = async () => {
    for (const [k, v] of Object.entries(state)) setPref(`${prefix}.${k}`, v);
    out.replaceChildren(...[].concat(await render(state)));
  };
  const set = k => v => { state[k] = v; load(); };
  root.replaceChildren(el('h2', {}, title), el('div', { class: 'controls' }, controls(state, set)), out);
  load();
}

// Sheet "UrnikDijaka": one student's presentations
function studentCellClass(r) {
  if (r.jaka === 0 && r.n_presenters === 1) return 'c-purple';
  if (r.jaka === 0) return 'c-magenta';
  if (r.n_presenters >= 3) return 'c-green';
  if (r.n_presenters === 1) return 'c-red';
  return 'c-orange';
}
export async function pageDijak(root) {
  if (!meta.students.length) { root.replaceChildren(el('h2', {}, T('Urnik dijaka')), el('p', {}, T('Ni še nobenega dijaka — dodaj jih na strani Dijaki.'))); return; }
  controlled(root, T('Urnik dijaka'), 'dijak', { name: meta.students[0], prikaz: 'Oddelek', vsi: 'Da' },
    (s, set) => [
      el('label', {}, T('Dijak'), select(['', ...meta.students], s.name, set('name'))),
      el('label', {}, T('Prikaz'), select([['Oddelek', T('Oddelek')], ['Ucilnica', T('Učilnica')], ['Profesor', T('Profesor')]], s.prikaz, set('prikaz'))),
      el('label', { title: T('Ne = samo ure z Jaka = 1') }, T('Vsi'), select([['Da', T('Da')], ['Ne', T('Ne')]], s.vsi, set('vsi'))),
    ],
    async s => {
      const rows = s.name ? await get('/api/student-schedule?' + qs({ name: s.name, vsi: s.vsi })) : [];
      const show = r => (s.prikaz === 'Oddelek' ? r.class_code : s.prikaz === 'Ucilnica' ? r.room : r.profesor);
      return [
        grid((dayId, p) => rows.filter(r => r.day_id === dayId && r.period === p).map(r =>
          el('span', { class: 'code ' + studentCellClass(r), title: T('{class_code}: {n_presenters} predavateljev — {status}', { class_code: r.class_code, n_presenters: r.n_presenters, status: T(r.status) }) }, txt(show(r)) || '—'))),
        legend([['clash', T('Dijak ima ob isti uri več predstavitev')], ['c-green', T('Lahko prosim profesorja, dovolj drugih že predstavlja')],
          ['c-magenta', T('Ne bi prosil profesorju če se le da')], ['c-red', T('Samo profesorju tega dijaka bi si upal pisat')],
          ['c-purple', T('Profesorju tega dijaka raje ne bi pisal ampak je edini, ki bi predstavljal takrat')],
          ['c-orange', T('Poleg tega dijaka je samo še en, katerega profesorju bi bil pripravljen pisat')]]),
      ];
    });
}

// Sheet "UrnikOpravičevanje": students a teacher or razrednik must excuse
export async function pageOpravicevanje(root) {
  controlled(root, T('Opravičevanje dijakov'), 'opr', { who: 'Razrednik', teacher: '', vsi: 'Da', barve: 'Da' },
    (s, set) => [
      el('label', {}, T('Who?'), select([['Profesor', T('Profesor')], ['Razrednik', T('Razrednik')]], s.who, set('who'))),
      el('label', {}, T('Profesor'), input(s.teacher, set('teacher'), { list: 'teachers' })),
      el('label', { title: T('Ne = samo ure z Jaka = 1') }, T('Vsi?'), select([['Da', T('Da')], ['Ne', T('Ne')]], s.vsi, set('vsi'))),
      el('label', {}, T('Barvanje'), select([['Da', T('Da')], ['Ne', T('Ne')]], s.barve, set('barve'))),
    ],
    async s => {
      const rows = s.teacher ? await get('/api/excuses?' + qs(s)) : [];
      const color = r => (s.barve !== 'Da' ? '' : r.priority === 3 ? 'c-rose' : r.priority === 2 ? 'c-peach' : '');
      return [
        // Only what an excuse needs (who, when, which lesson); the priority stays as the row colour, the presentation's
        // class, number of presenters and the other teacher are in the row's tooltip
        ...hideableTable([T('Ime Priimek'), T('Oddelek'), T('Dan'), T('Ura'), T('Predmet')],
          rows.map(r => el('tr', { class: color(r),
            title: T('Predstavlja v {0} (predavateljev: {1}) · {2}: {3}', { 0: txt(r.class_code), 1: txt(r.n_presenters), 2: s.who === 'Profesor' ? T('razrednik') : T('profesor'), 3: txt(r.other_teacher) || '—' }) },
            [r.name, r.student_class, r.day_label].map(v => el('td', {}, txt(v))), periodCell(r.period), el('td', {}, txt(r.subject_at_hour)))),
          el('tr', {}, el('td', { colspan: 5 }, s.teacher ? T('Ni dijakov za opravičevanje.') : T('Izberi profesorja.')))),
        legend([['c-rose', T('Priority 3 — dijak je edini predavatelj')], ['c-peach', T('Priority 2 — predstavljata dva')], ['', T('Priority 1 — predstavljajo trije ali več')]]),
      ];
    });
}

// Sheet "UrnikProfesorja": presentations held in a teacher's lessons
export async function pageProfesor(root) {
  controlled(root, T('Urnik profesorja'), 'prof', { teacher: '' },
    (s, set) => [el('label', {}, T('Profesor'), input(s.teacher, set('teacher'), { list: 'teachers' }))],
    async s => {
      const rows = s.teacher ? await get('/api/teacher-schedule?' + qs({ teacher: s.teacher })) : [];
      const clash = r => rows.filter(x => x.day_label === r.day_label && x.period === r.period).length > 1;
      return [
        // Only what a request to present needs (which class, when, which lesson); the status is the class cell's colour,
        // stanje / status / room are in its tooltip
        ...hideableTable([T('Oddelek'), T('Dan'), T('Ura'), T('Predmet')],
          rows.map(r => el('tr', { class: clash(r) ? 'clash' : '' },
            el('td', { class: statusClass(r.status), title: [r.stanje, T(r.status), r.room && T('uč. {room}', { room: r.room })].filter(Boolean).join(' · ') }, txt(r.code)),
            el('td', {}, txt(r.day_label)), periodCell(r.period), el('td', {}, txt(r.subject)))),
          el('tr', {}, el('td', { colspan: 4 }, s.teacher ? T('Ta profesor nima predstavitev.') : T('Izberi profesorja.')))),
        legend([['clash', T('Profesor ima ob isti uri več predstavitev')]]),
      ];
    });
}

// Sheet "ProfesorjiZaTepst": who to ask for the missing excuses — the teacher of the lesson or the razrednik
export async function pageManjkajoca(root) {
  controlled(root, T('Manjkajoča opravičila'), 'manjk', { by: 'profesor' },
    (s, set) => [el('label', { title: T('Komu pisati za opravičilo') }, T('Po'), select([['profesor', T('Profesorjih')], ['razrednik', T('Razrednikih')]], s.by, set('by')))],
    async s => {
      const raz = s.by === 'razrednik';
      const rows = await get('/api/missing-excuses?' + qs({ by: s.by }));
      // The name opens Opravičevanje with this teacher, i.e. the table for the e-mail
      const open = t => e => { e.preventDefault(); setPref('opr.who', raz ? 'Razrednik' : 'Profesor'); setPref('opr.teacher', t); location.hash = '#opravicevanje'; };
      return [
        el('p', {}, raz ? T('Razredniki dijakov, ki verjetno lahko predstavljajo (Jaka = 1), a še nimajo opravičila.')
          : T('Profesorji dijakov, ki verjetno lahko predstavljajo (Jaka = 1), a še nimajo opravičila.')),
        el('table', {},
          el('thead', {}, el('tr', {}, el('th', {}, raz ? T('Razrednik') : T('Profesor')), el('th', {}, T('Ur')), el('th', {}, T('Dijaki')))),
          el('tbody', {}, rows.length ? rows.map(r => el('tr', {},
            el('td', {}, el('a', { href: '#opravicevanje', title: T('Odpri na strani Opravičevanje'), onclick: open(r.teacher) }, r.teacher)),
            el('td', {}, txt(r.n)), el('td', {}, txt(r.students).split('\n').map(line => el('div', {}, line)))))
            : el('tr', {}, el('td', { colspan: 3 }, T('Vsa opravičila so urejena.'))))),
      ];
    });
}
