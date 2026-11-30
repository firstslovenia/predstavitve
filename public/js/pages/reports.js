// Read-only pages: Urnik, Urnik dijaka, Opravičevanje, Urnik profesorja, Manjkajoča opravičila
import { el, input, legend, select, txt } from '../dom.js';
import { get, pref, qs, setPref } from '../api.js';
import { CLASH_LEGEND, countClass, grid, meta, periodCell, statusClass } from '../meta.js';

// Sheet "Urnik": which class presents when
export async function pageUrnik(root) {
  const rows = await get('/api/schedule');
  root.replaceChildren(el('h2', {}, 'Urnik predstavitev'),
    grid((dayId, p) => rows.filter(r => r.day_id === dayId && r.period === p).map(r =>
      el('span', { class: 'code ' + countClass(r.n_presenters), title: `${r.n_presenters} predavateljev — ${r.teacher || ''}, uč. ${r.room || ''}` },
        r.code, el('small', { class: 'status' }, r.status)))),
    legend([['c-red', 'Ni predavateljev'], ['c-orange', '1 predavatelj'], ['c-green', '2 ali več predavateljev'], CLASH_LEGEND]));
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
  if (!meta.students.length) { root.replaceChildren(el('h2', {}, 'Urnik dijaka'), el('p', {}, 'Ni še nobenega dijaka — dodaj jih na strani Dijaki.')); return; }
  controlled(root, 'Urnik dijaka', 'dijak', { name: meta.students[0], prikaz: 'Oddelek', vsi: 'Da' },
    (s, set) => [
      el('label', {}, 'Dijak', select(['', ...meta.students], s.name, set('name'))),
      el('label', {}, 'Prikaz', select([['Oddelek', 'Oddelek'], ['Ucilnica', 'Učilnica'], ['Profesor', 'Profesor']], s.prikaz, set('prikaz'))),
      el('label', { title: 'Ne = samo ure z Jaka = 1' }, 'Vsi', select(['Da', 'Ne'], s.vsi, set('vsi'))),
    ],
    async s => {
      const rows = s.name ? await get('/api/student-schedule?' + qs({ name: s.name, vsi: s.vsi })) : [];
      const show = r => (s.prikaz === 'Oddelek' ? r.class_code : s.prikaz === 'Ucilnica' ? r.room : r.profesor);
      return [
        grid((dayId, p) => rows.filter(r => r.day_id === dayId && r.period === p).map(r =>
          el('span', { class: 'code ' + studentCellClass(r), title: `${r.class_code}: ${r.n_presenters} predavateljev — ${r.status}` }, txt(show(r)) || '—'))),
        legend([['clash', 'Dijak ima ob isti uri več predstavitev'], ['c-green', 'Lahko prosim profesorja, dovolj drugih že predstavlja'],
          ['c-magenta', 'Ne bi prosil profesorju če se le da'], ['c-red', 'Samo profesorju tega dijaka bi si upal pisat'],
          ['c-purple', 'Profesorju tega dijaka raje ne bi pisal ampak je edini, ki bi predstavljal takrat'],
          ['c-orange', 'Poleg tega dijaka je samo še en, katerega profesorju bi bil pripravljen pisat']]),
      ];
    });
}

// Sheet "UrnikOpravičevanje": students a teacher or razrednik must excuse
export async function pageOpravicevanje(root) {
  controlled(root, 'Opravičevanje dijakov', 'opr', { who: 'Razrednik', teacher: '', vsi: 'Da', barve: 'Da' },
    (s, set) => [
      el('label', {}, 'Who?', select(['Profesor', 'Razrednik'], s.who, set('who'))),
      el('label', {}, 'Profesor', input(s.teacher, set('teacher'), { list: 'teachers' })),
      el('label', { title: 'Ne = samo ure z Jaka = 1' }, 'Vsi?', select(['Da', 'Ne'], s.vsi, set('vsi'))),
      el('label', {}, 'Barvanje', select(['Da', 'Ne'], s.barve, set('barve'))),
    ],
    async s => {
      const rows = s.teacher ? await get('/api/excuses?' + qs(s)) : [];
      const color = r => (s.barve !== 'Da' ? '' : r.priority === 3 ? 'c-rose' : r.priority === 2 ? 'c-peach' : '');
      return [
        el('table', {},
          el('thead', {}, el('tr', {}, ['Ime Priimek', 'Oddelek', 'Dan v tednu', 'Ura', 'Predmet to uro',
            s.who === 'Profesor' ? 'Razrednik' : 'Profesor, ki uči dijaka to uro', 'Priority level', 'Oddelek predstavitve', 'Koliko dijakov predstavlja'].map(h => el('th', {}, h)))),
          el('tbody', {}, rows.length
            ? rows.map(r => el('tr', { class: color(r) },
              [r.name, r.student_class, r.day_label].map(v => el('td', {}, txt(v))), periodCell(r.period),
              [r.subject_at_hour, r.other_teacher, r.priority, r.class_code, r.n_presenters].map(v => el('td', {}, txt(v)))))
            : el('tr', {}, el('td', { colspan: 9 }, s.teacher ? 'Ni dijakov za opravičevanje.' : 'Izberi profesorja.')))),
        legend([['c-rose', 'Priority 3 — dijak je edini predavatelj'], ['c-peach', 'Priority 2 — predstavljata dva'], ['', 'Priority 1 — predstavljajo trije ali več']]),
      ];
    });
}

// Sheet "UrnikProfesorja": presentations held in a teacher's lessons
export async function pageProfesor(root) {
  controlled(root, 'Urnik profesorja', 'prof', { teacher: '' },
    (s, set) => [el('label', {}, 'Profesor', input(s.teacher, set('teacher'), { list: 'teachers' }))],
    async s => {
      const rows = s.teacher ? await get('/api/teacher-schedule?' + qs({ teacher: s.teacher })) : [];
      const clash = r => rows.filter(x => x.day_label === r.day_label && x.period === r.period).length > 1;
      return [
        el('table', {},
          el('thead', {}, el('tr', {}, ['Oddelek', 'Dan v tednu', 'Ura', 'Učilnica', 'Predmet', 'Stanje', 'Status'].map(h => el('th', {}, h)))),
          el('tbody', {}, rows.length
            ? rows.map(r => el('tr', { class: clash(r) ? 'clash' : '' },
              [r.code, r.day_label].map(v => el('td', {}, txt(v))), periodCell(r.period),
              [r.room, r.subject, r.stanje].map(v => el('td', {}, txt(v))), el('td', { class: statusClass(r.status) }, r.status)))
            : el('tr', {}, el('td', { colspan: 7 }, s.teacher ? 'Ta profesor nima predstavitev.' : 'Izberi profesorja.')))),
        legend([['clash', 'Profesor ima ob isti uri več predstavitev']]),
      ];
    });
}

// Sheet "ProfesorjiZaTepst": teachers to ask for an excuse
export async function pageManjkajoca(root) {
  const rows = await get('/api/missing-excuses');
  root.replaceChildren(el('h2', {}, 'Manjkajoča opravičila'),
    el('p', {}, 'Profesorji dijakov, ki verjetno lahko predstavljajo (Jaka = 1), a še nimajo opravičila.'),
    el('table', {},
      el('thead', {}, el('tr', {}, el('th', {}, 'Profesor'), el('th', {}, 'Dijaki'))),
      el('tbody', {}, rows.length ? rows.map(r => el('tr', {}, el('td', {}, r.profesor), el('td', {}, r.students)))
        : el('tr', {}, el('td', { colspan: 2 }, 'Vsa opravičila so urejena.')))));
}
