// Predstavitve po razredih — vanilla JS frontend (no framework)
'use strict';

const app = document.getElementById('app');
let meta = { days: [], teachers: [], stanja: [], students: [], periods: 14 };

// ---------- small helpers ----------
function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if ((k === 'checked' || k === 'disabled' || k === 'selected') && !v) continue;   // SQLite booleans arrive as 0 / 1
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else if (k === 'value') e.value = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) if (c !== null && c !== undefined && c !== false) e.append(c.nodeType ? c : String(c));
  return e;
}
const txt = v => (v === null || v === undefined ? '' : String(v));

function toast(msg, isErr = false) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.className = isErr ? 'err' : ''; t.hidden = false;
  clearTimeout(toast.timer); toast.timer = setTimeout(() => (t.hidden = true), isErr ? 6000 : Math.max(1200, msg.length * 60));
}

// Selected round (runda predstavitev); the server uses the newest one when none / an unknown one is sent
const roundHeaders = () => (pref('round', '') ? { 'X-Round': pref('round', '') } : {});
async function api(method, url, body) {
  const res = await fetch(url, { method, headers: { ...roundHeaders(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { toast(data.error || `Napaka ${res.status}`, true); throw new Error(data.error); }
  if (method !== 'GET') toast('Shranjeno');
  return data;
}
const get = url => api('GET', url);
const qs = o => new URLSearchParams(o).toString();

function select(options, value, onchange, attrs = {}) {
  // options: array of strings or [value, label]
  return el('select', { ...attrs, onchange: e => onchange(e.target.value, e) },
    options.map(o => { const [v, l] = Array.isArray(o) ? o : [o, o]; return el('option', { value: v, selected: String(v) === txt(value) }, l); }));
}
function input(value, onchange, attrs = {}) {
  return el('input', { value: txt(value), ...attrs, onchange: e => onchange(e.target.value, e) });
}
const teacherInput = (value, onchange) => input(value, onchange, { list: 'teachers', class: 'wide' });

// Remember a control value between visits
const pref = (key, def) => localStorage.getItem('pref.' + key) ?? def;
const setPref = (key, v) => localStorage.setItem('pref.' + key, v);

// Keep focus when a part of the page is re-rendered
function keepFocus(fn) {
  const key = document.activeElement?.dataset?.key;
  fn();
  if (key) document.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus();
}

async function loadMeta() {
  meta = await get('/api/meta');
  document.getElementById('teachers').replaceChildren(...meta.teachers.map(t => el('option', { value: t })));
  setPref('round', meta.round.id);
  document.getElementById('round').replaceChildren(...meta.rounds.map(r => el('option', { value: r.id, selected: r.id === meta.round.id }, r.name)));
  document.title = `Predstavitve — ${meta.round.name}`;
  const nav = document.querySelector('nav a[href="#minili"]');
  if (nav) nav.replaceChildren('Minili termini', meta.n_passed ? el('span', { class: 'badge' }, meta.n_passed) : '');
}

// Primarna opcija + as many alternatives as set in Nastavitve
const optionName = n => (n === 0 ? 'Primarna opcija' : `Alternativa ${n}`);
const optionLabels = () => [...Array.from({ length: meta.settings.max_alternatives + 1 }, (_, n) => [String(n), optionName(n)]), ['', 'Rabimo najdit alternativo']];
const optionLabel = n => (n === null || n === undefined ? 'Rabimo najdit alternativo' : optionName(Number(n)));

// Status colors (sheet Predstavitve, column AK)
function statusClass(s) {
  if (!s) return '';
  if (s === 'Ni problemov') return 'c-green';
  if (s.startsWith('Samo en')) return 'c-orange';
  if (s.startsWith('Noben predavatelj')) return 'c-rose';
  return 'c-red';
}
// Count colors (sheet Urnik)
const countClass = n => (n >= 2 ? 'c-green' : n === 1 ? 'c-orange' : 'c-red');

function legend(rows) {
  return el('table', { class: 'legend' }, el('tbody', {}, rows.map(([cls, label]) => el('tr', {}, el('td', { class: cls }, ' '), el('td', {}, label)))));
}

// Day × period grid used by Urnik and Urnik dijaka. cellFn(dayId, period) -> array of nodes.
// A cell with 2+ entries (several classes at the same hour) gets the "clash" colour.
function grid(cellFn) {
  const periods = Array.from({ length: meta.periods }, (_, i) => i + 1);
  return el('table', { class: 'grid' },
    el('thead', {}, el('tr', {}, el('th', {}, 'Ura'), meta.days.map(d => el('th', {}, d.label)))),
    el('tbody', {}, periods.map(p => el('tr', {}, el('th', {}, p), meta.days.map(d => {
      const items = [].concat(cellFn(d.id, p) || []);
      return items.length > 1
        ? el('td', { class: 'clash', title: `${items.length} hkrati` }, el('small', { class: 'clash-label' }, `⚠ ${items.length} hkrati`), items)
        : el('td', {}, items);
    })))));
}
const CLASH_LEGEND = ['clash', 'Več predstavitev ob isti uri'];

// =====================================================================
// Termini — sheet "Profesorji(editstanje)"
// =====================================================================
// Stanje colour / "potrjeno" (Nastavitve → Stanja)
const stanjeInfo = label => meta.stanja_info?.find(x => x.label === label);
function paintColor(td, color) {
  td.style.background = color || '';
  if (!color) { td.style.color = ''; return; }
  const [r, g, b] = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16));
  td.style.color = 0.299 * r + 0.587 * g + 0.114 * b < 140 ? '#fff' : '#111';   // readable text on the user's colour, in both themes
}

// Students who are "pripravljen manjkati" at a class's new slot were added to it
function willingToast(code, w) {
  if (!w) return;
  if (w.added.length) toast(`${code}: dodani predavatelji (pripravljeni manjkati): ${w.added.join(', ')}`);
  if (w.full.length) toast(`${code}: ni prostora za dijake, ki so pripravljeni manjkati (največ predavateljev)`);
}

async function pageTermini(root) {
  const classes = await get('/api/classes');
  const dayOpts = [['', ''], ...meta.days.map(d => [d.id, d.label])];
  const groupHead = Array.from({ length: meta.settings.max_alternatives + 1 }, (_, n) => optionName(n));

  const rows = classes.map(c => {
    const tr = el('tr');
    const optCells = [];
    const stanjeTd = el('td'), optTd = el('td');
    // chosen option cells green (bold when the stanje is "potrjeno"), Stanje cell in its colour,
    // Izbrana opcija cell: primarna / alternativa / rabimo najdit alternativo
    const paint = () => {
      const st = stanjeInfo(c.stanje);
      optCells.forEach((cells, n) => cells.forEach(td => {
        const on = txt(c.chosen_option) === String(n);
        td.classList.toggle('chosen', on);
        td.classList.toggle('confirmed', on && !!st?.confirmed);
      }));
      paintColor(stanjeTd, st?.color);
      optTd.className = c.chosen_option === null || c.chosen_option === '' ? 'opt-none' : Number(c.chosen_option) === 0 ? 'opt-primary' : 'opt-alt';
    };
    const inputs = [];   // per option: { room, subject, teacher } inputs, refreshed after a fill from the timetable
    const saveOpt = async (n, field, value) => {
      const o = c.options[n];
      o[field] = value;
      const r = await api('PUT', `/api/classes/${encodeURIComponent(c.code)}/options/${n}`,
        { day_id: o.day_id, period: o.period, room: o.room, subject: o.subject, teacher: o.teacher });
      willingToast(c.code, r.willing);
      Object.assign(o, r);
      if ((field === 'day_id' || field === 'period') && o.day_id !== null && o.period !== null) fillOpt(n);
    };
    // day + period set → room, subject and teacher from the class's timetable on v.sync.si
    const fillOpt = async n => {
      const o = c.options[n];
      toast(`${c.code}: berem urnik z v.sync.si …`);
      let r;
      try { r = await api('POST', `/api/classes/${encodeURIComponent(c.code)}/options/${n}/fill`); } catch { return; }
      Object.assign(o, r);
      for (const f of ['room', 'subject', 'teacher']) inputs[n][f].value = txt(o[f]);
      toast(`${c.code}: ` + (r.free ? 'oddelek ima to uro prosto' : `${o.subject}${o.room ? ' v ' + o.room : ''}${o.teacher ? ', ' + o.teacher : ''}`) +
        (r.groups ? ` — ${r.groups} skupine, učitelja vpiši sam` : '') +
        (r.addedTeachers.length ? ` — dodani profesorji: ${r.addedTeachers.join(', ')}` : ''));
      if (r.addedTeachers.length) loadMeta();
    };
    tr.append(
      el('th', {}, c.code),
      stanjeTd.appendChild(select(['', ...meta.stanja], c.stanje, async v => {
        await api('PATCH', `/api/classes/${encodeURIComponent(c.code)}`, { stanje: v });
        c.stanje = v || null; paint();
      })) && stanjeTd,
      optTd.appendChild(select(optionLabels(), c.chosen_option, async v => {
        willingToast(c.code, (await api('PATCH', `/api/classes/${encodeURIComponent(c.code)}`, { chosen_option: v })).willing);
        c.chosen_option = v === '' ? null : Number(v); paint();
      })) && optTd,
    );
    c.options.forEach((o, n) => {
      const f = inputs[n] = {
        room: input(o.room, v => saveOpt(n, 'room', v), { class: 'room' }),
        subject: input(o.subject, v => saveOpt(n, 'subject', v), { class: 'subj' }),
        teacher: teacherInput(o.teacher, v => saveOpt(n, 'teacher', v)),
      };
      const cells = [
        el('td', {}, select(dayOpts, o.day_id, v => saveOpt(n, 'day_id', v))),
        el('td', { style: 'white-space:nowrap' }, input(o.period, v => saveOpt(n, 'period', v), { class: 'num', type: 'number', min: 0, max: meta.settings.max_periods }),
          el('button', { class: 'mini', title: 'Učilnico, predmet in učitelja preberi iz urnika oddelka na v.sync.si',
            onclick: () => (o.day_id !== null && o.period !== null && o.day_id !== '' ? fillOpt(n) : toast('Najprej izberi dan in uro')) }, '↻')),
        el('td', {}, f.room), el('td', {}, f.subject), el('td', {}, f.teacher),
      ];
      optCells.push(cells); tr.append(...cells);
    });
    paint();
    return tr;
  });

  root.replaceChildren(
    el('h2', {}, 'Termini po oddelkih'),
    el('p', {}, 'Oddelke dodajaš in brišeš v ', el('a', { href: '#nastavitve' }, 'Nastavitvah'), '; tam nastaviš tudi število alternativ in ur. ' +
      'Ko izbereš dan in uro, se učilnica, predmet in učitelj izpolnijo iz urnika oddelka na v.sync.si (↻ jih prebere znova).'),
    el('table', {},
      el('thead', {},
        el('tr', {}, el('th', { rowspan: 2 }, 'Oddelek'), el('th', { rowspan: 2 }, 'Stanje'), el('th', { rowspan: 2 }, 'Izbrana opcija'),
          groupHead.map(h => el('th', { colspan: 5 }, h))),
        el('tr', {}, groupHead.map(() => ['Dan', 'Ura', 'Učilnica', 'Predmet to uro', 'Učitelj'].map(h => el('th', {}, h))))),
      el('tbody', {}, rows)),
    legend([['chosen', 'Izbrana opcija (ta termin velja)'], ['chosen confirmed', 'Izbrana opcija, stanje je potrjeno (krepko)'],
      ['opt-primary', 'Izbrana: primarna opcija'], ['opt-alt', 'Izbrana: alternativa'], ['opt-none', 'Rabimo najdit alternativo']]),
    el('p', {}, 'Barve stanj in katera stanja pomenijo "potrjeno" nastaviš v ', el('a', { href: '#nastavitve' }, 'Nastavitvah'), '.'),
  );
}

// =====================================================================
// Predstavitve — sheet "Predstavitve(editdijaki)"
// =====================================================================
function presenterClass(c, p) {
  // Conditional formatting of the presenter blocks, in the sheet's priority order
  if (c.status === 'Ni problemov' && p.opravicilo === 1) return 'c-green';
  if (c.zagotovo === 1 && p.opravicilo === 1) return 'c-orange';
  if (c.zagotovo < 2 && p.jaka === 1) return 'c-yellow';
  if (p.jaka === 0) return 'c-lav';
  return '';
}

async function pagePredstavitve(root) {
  let classes = await get('/api/classes');
  const table = el('table');
  const bodies = new Map();

  const refreshClass = async code => {
    classes = await get('/api/classes');
    const c = classes.find(x => x.code === code);
    keepFocus(() => { const nb = renderClass(c); bodies.get(code).replaceWith(nb); bodies.set(code, nb); });
  };

  function renderClass(c) {
    const tb = el('tbody', { class: 'cls' });
    const span = c.presenters.length + 1;
    const enc = encodeURIComponent(c.code);
    const classCells = [
      el('th', { rowspan: span }, c.code),
      el('td', { rowspan: span }, select(['', ...meta.stanja], c.stanje, v => api('PATCH', `/api/classes/${enc}`, { stanje: v }))),
      el('td', { rowspan: span }, optionLabel(c.chosen_option)),
      el('td', { rowspan: span }, txt(c.day_label)),
      el('td', { rowspan: span, class: 'num' }, txt(c.period)),
      el('td', { rowspan: span }, txt(c.room)),
      el('td', { rowspan: span }, txt(c.subject)),
      el('td', { rowspan: span }, txt(c.teacher)),
    ];
    const statusCells = [
      el('td', { rowspan: span, class: 'num' }, c.zagotovo),
      el('td', { rowspan: span, class: 'num' }, c.verjetno),
      el('td', { rowspan: span, class: statusClass(c.status) + ' wide' }, c.status),
    ];

    const rows = c.presenters.map((p, i) => {
      const save = async (field, value, recompute) => {
        await api('PATCH', `/api/presenters/${p.id}`, { [field]: value });
        if (recompute) refreshClass(c.code);
      };
      const k = f => `p${p.id}-${f}`;
      const cls = presenterClass(c, p);
      // Jaka / Opravičilo come from this hour of the student's timetable (edited on the Dijaki page)
      const openTimetable = e => { e.preventDefault(); setPref('dijaki.sel', p.name); setPref('dijaki.focus', `${p.day_id}-${p.period}`); location.hash = 'dijaki'; };
      const flagCell = (v, title) => el('td', { class: cls + ' num', title }, p.name ? el('a', { href: '#dijaki', onclick: openTimetable }, v) : '');
      return el('tr', {}, i === 0 ? classCells : null,
        el('td', { class: cls }, select(['', ...meta.students], p.name, v => save('student_name', v, true), { 'data-key': k('name'), class: 'wide' })),
        el('td', { class: cls }, txt(p.student_class)),
        el('td', { class: cls, title: p.name && !p.subject_at_hour ? 'Dijak nima vnesenega urnika za to uro (Dijaki → Uredi urnik)' : '"/" = prosta ura' },
          p.name && !p.subject_at_hour ? '?' : txt(p.subject_at_hour)),
        flagCell(p.jaka === null ? '–' : String(p.jaka), 'Iz urnika dijaka — klikni za urejanje'),
        flagCell(p.opravicilo === 1 ? '✓' : '–', 'Iz urnika dijaka — klikni za urejanje'),
        el('td', { class: cls }, txt(p.razrednik)),
        el('td', { class: cls }, txt(p.profesor)),
        el('td', {}, el('button', { class: 'del', title: 'Odstrani predavatelja', onclick: async () => {
          await api('DELETE', `/api/presenters/${p.id}`); refreshClass(c.code);
        } }, '✕')),
        i === 0 ? statusCells : null);
    });
    const full = c.presenters.length >= meta.settings.max_presenters;
    const addRow = el('tr', {}, c.presenters.length === 0 ? classCells : null,
      el('td', { colspan: 8 }, full
        ? el('small', {}, `Največ ${meta.settings.max_presenters} predavateljev (spremeniš v Nastavitvah)`)
        : el('button', { 'data-key': `add-${c.code}`, onclick: async () => {
            await api('POST', '/api/presenters', { class_code: c.code }); refreshClass(c.code);
          } }, '+ predavatelj')),
      c.presenters.length === 0 ? statusCells : null);
    tb.append(...rows, addRow);
    return tb;
  }

  table.append(el('thead', {},
    el('tr', {}, el('th', { colspan: 8 }, 'Predstavitev'), el('th', { colspan: 8 }, 'Predavatelji'), el('th', { colspan: 3 }, 'Stanje predavateljev')),
    el('tr', {}, ['Oddelek', 'Stanje', 'Opcija', 'Dan', 'Ura', 'Učilnica', 'Predmet', 'Profesor',
      'Ime Priimek', 'Oddelek', 'Predmet to uro', 'Jaka', 'Opravičilo', 'Razrednik', 'Profesor', '',
      'Zagotovo lahko', 'Verjetno lahko', 'Status'].map(h => el('th', {}, h)))));
  for (const c of classes) { const tb = renderClass(c); bodies.set(c.code, tb); table.append(tb); }

  root.replaceChildren(el('h2', {}, 'Predstavitve in predavatelji'),
    el('p', {}, 'Predavatelje izbereš s seznama dijakov. Oddelek, razrednik, predmet, profesor, Jaka in Opravičilo ob tej uri se vzamejo iz urnika dijaka (',
      el('a', { href: '#dijaki' }, 'Dijaki'), '). Prosta ura šteje kot opravičena.'),
    table,
    el('h2', {}, 'Legenda'),
    legend([['c-green', 'Vse je kul'], ['c-orange', '1 potrjen predavatelj'], ['c-yellow', 'Bi bilo zelo dobro da si sam urediš dovoljenje'], ['c-lav', 'Profesor ni obveščen (Jaka = 0)']]),
    legend([['c-green', 'Status: Ni problemov'], ['c-orange', 'Status: Samo en predavatelj …'], ['c-rose', 'Status: Noben predavatelj ni zagotovo'], ['c-red', 'Status: Ni predavateljev']]));
}

// =====================================================================
// Urnik — sheet "Urnik"
// =====================================================================
async function pageUrnik(root) {
  const rows = await get('/api/schedule');
  root.replaceChildren(el('h2', {}, 'Urnik predstavitev'),
    grid((dayId, p) => rows.filter(r => r.day_id === dayId && r.period === p).map(r =>
      el('span', { class: 'code ' + countClass(r.n_presenters), title: `${r.n_presenters} predavateljev — ${r.teacher || ''}, uč. ${r.room || ''}` },
        r.code, el('small', { class: 'status' }, r.status)))),
    legend([['c-red', 'Ni predavateljev'], ['c-orange', '1 predavatelj'], ['c-green', '2 ali več predavateljev'], CLASH_LEGEND]));
}

// =====================================================================
// Urnik dijaka — sheet "UrnikDijaka"
// =====================================================================
function studentCellClass(r) {
  if (r.jaka === 0 && r.n_presenters === 1) return 'c-purple';
  if (r.jaka === 0) return 'c-magenta';
  if (r.n_presenters >= 3) return 'c-green';
  if (r.n_presenters === 1) return 'c-red';
  return 'c-orange';
}

async function pageDijak(root) {
  const state = { name: pref('dijak', meta.students[0] || ''), prikaz: pref('dijak.prikaz', 'Oddelek'), vsi: pref('dijak.vsi', 'Da') };
  const out = el('div');
  const load = async () => {
    setPref('dijak', state.name); setPref('dijak.prikaz', state.prikaz); setPref('dijak.vsi', state.vsi);
    const rows = state.name ? await get('/api/student-schedule?' + qs({ name: state.name, vsi: state.vsi })) : [];
    const show = r => (state.prikaz === 'Oddelek' ? r.class_code : state.prikaz === 'Ucilnica' ? r.room : r.profesor);
    out.replaceChildren(
      grid((dayId, p) => rows.filter(r => r.day_id === dayId && r.period === p).map(r =>
        el('span', { class: 'code ' + studentCellClass(r), title: `${r.class_code}: ${r.n_presenters} predavateljev — ${r.status}` }, txt(show(r)) || '—'))),
      legend([['clash', 'Dijak ima ob isti uri več predstavitev'], ['c-green', 'Lahko prosim profesorja, dovolj drugih že predstavlja'], ['c-magenta', 'Ne bi prosil profesorju če se le da'],
        ['c-red', 'Samo profesorju tega dijaka bi si upal pisat'], ['c-purple', 'Profesorju tega dijaka raje ne bi pisal ampak je edini, ki bi predstavljal takrat'],
        ['c-orange', 'Poleg tega dijaka je samo še en, katerega profesorju bi bil pripravljen pisat']]));
  };
  root.replaceChildren(el('h2', {}, 'Urnik dijaka'),
    el('div', { class: 'controls' },
      el('label', {}, 'Dijak', select(['', ...meta.students], state.name, v => { state.name = v; load(); })),
      el('label', {}, 'Prikaz', select([['Oddelek', 'Oddelek'], ['Ucilnica', 'Učilnica'], ['Profesor', 'Profesor']], state.prikaz, v => { state.prikaz = v; load(); })),
      el('label', {}, 'Vsi', select(['Da', 'Ne'], state.vsi, v => { state.vsi = v; load(); }))),
    meta.students.length ? out : el('p', {}, 'Ni še nobenega dijaka — dodaj jih na strani Dijaki.'));
  if (meta.students.length) load();
}

// =====================================================================
// Opravičevanje — sheet "UrnikOpravičevanje"
// =====================================================================
async function pageOpravicevanje(root) {
  const state = { who: pref('opr.who', 'Razrednik'), teacher: pref('opr.teacher', ''), vsi: pref('opr.vsi', 'Da'), barve: pref('opr.barve', 'Da') };
  const out = el('div');
  const load = async () => {
    Object.entries(state).forEach(([k, v]) => setPref('opr.' + k, v));
    const rows = state.teacher ? await get('/api/excuses?' + qs(state)) : [];
    const color = r => (state.barve !== 'Da' ? '' : r.priority === 3 ? 'c-rose' : r.priority === 2 ? 'c-peach' : '');
    out.replaceChildren(el('table', {},
      el('thead', {}, el('tr', {}, ['Ime Priimek', 'Oddelek', 'Dan v tednu', 'Ura', 'Predmet to uro',
        state.who === 'Profesor' ? 'Razrednik' : 'Profesor, ki uči dijaka to uro', 'Priority level', 'Oddelek predstavitve', 'Koliko dijakov predstavlja'].map(h => el('th', {}, h)))),
      el('tbody', {}, rows.length ? rows.map(r => el('tr', { class: color(r) },
        [r.name, r.student_class, r.day_label, r.period, r.subject_at_hour, r.other_teacher, r.priority, r.class_code, r.n_presenters].map(v => el('td', {}, txt(v)))))
        : el('tr', {}, el('td', { colspan: 9 }, state.teacher ? 'Ni dijakov za opravičevanje.' : 'Izberi profesorja.')))),
      legend([['c-rose', 'Priority 3 — dijak je edini predavatelj'], ['c-peach', 'Priority 2 — predstavljata dva'], ['', 'Priority 1 — predstavljajo trije ali več']]));
  };
  root.replaceChildren(el('h2', {}, 'Opravičevanje dijakov'),
    el('div', { class: 'controls' },
      el('label', {}, 'Who?', select(['Profesor', 'Razrednik'], state.who, v => { state.who = v; load(); })),
      el('label', {}, 'Profesor', input(state.teacher, v => { state.teacher = v; load(); }, { list: 'teachers' })),
      el('label', {}, 'Vsi?', select(['Da', 'Ne'], state.vsi, v => { state.vsi = v; load(); })),
      el('label', {}, 'Barvanje', select(['Da', 'Ne'], state.barve, v => { state.barve = v; load(); }))),
    out);
  load();
}

// =====================================================================
// Urnik profesorja — sheet "UrnikProfesorja"
// =====================================================================
async function pageProfesor(root) {
  let teacher = pref('prof', '');
  const out = el('div');
  const load = async () => {
    setPref('prof', teacher);
    const rows = teacher ? await get('/api/teacher-schedule?' + qs({ teacher })) : [];
    out.replaceChildren(el('table', {},
      el('thead', {}, el('tr', {}, ['Oddelek', 'Dan v tednu', 'Ura', 'Učilnica', 'Predmet', 'Stanje', 'Status'].map(h => el('th', {}, h)))),
      el('tbody', {}, rows.length ? rows.map(r => el('tr', {
          class: rows.filter(x => x.day_label === r.day_label && x.period === r.period).length > 1 ? 'clash' : '' },
        [r.code, r.day_label, r.period, r.room, r.subject, r.stanje].map(v => el('td', {}, txt(v))), el('td', { class: statusClass(r.status) }, r.status)))
        : el('tr', {}, el('td', { colspan: 7 }, teacher ? 'Ta profesor nima predstavitev.' : 'Izberi profesorja.')))),
      legend([['clash', 'Profesor ima ob isti uri več predstavitev']]));
  };
  root.replaceChildren(el('h2', {}, 'Urnik profesorja'),
    el('div', { class: 'controls' }, el('label', {}, 'Profesor', input(teacher, v => { teacher = v; load(); }, { list: 'teachers' }))), out);
  load();
}

// =====================================================================
// Manjkajoča opravičila — sheet "ProfesorjiZaTepst"
// =====================================================================
async function pageManjkajoca(root) {
  const rows = await get('/api/teachers-to-nag');
  root.replaceChildren(el('h2', {}, 'Manjkajoča opravičila'),
    el('p', {}, 'Profesorji dijakov, ki verjetno lahko predstavljajo (Jaka = 1), a še nimajo opravičila.'),
    el('table', {},
      el('thead', {}, el('tr', {}, el('th', {}, 'Profesor'), el('th', {}, 'Dijaki'))),
      el('tbody', {}, rows.length ? rows.map(r => el('tr', {}, el('td', {}, r.profesor), el('td', {}, r.students)))
        : el('tr', {}, el('td', { colspan: 2 }, 'Vsa opravičila so urejena.')))));
}

// =====================================================================
// Dijaki — students who present: class, razrednik and their own timetable
// =====================================================================
async function pageDijaki(root) {
  const students = await get('/api/students');
  const enc = encodeURIComponent;
  let selected = pref('dijaki.sel', '');
  if (!students.some(s => s.name === selected)) selected = students[0]?.name || '';
  const reload = async () => { await loadMeta(); pageDijaki(root); };
  const editor = el('div');
  const report = el('div', { class: 'report' });

  // Show what an import did (one or many students)
  function showImport(results) {
    const lines = [].concat(results).map(r => r.error ? `✗ ${r.name}: ${r.error}` :
      `✓ ${r.name}: ${r.lessons} ur v ${r.days} dneh` + (r.ambiguous ? ` — ${r.ambiguous} ur čaka na izbiro skupine` : '') +
      (r.addedTeachers.length ? ` — dodani profesorji: ${r.addedTeachers.join(', ')}` : '') +
      (r.unknownDays.length ? ` — dnevi brez datuma: ${r.unknownDays.join(', ')}` : ''));
    sessionStorage.setItem('dijaki.report', lines.join('\n'));
  }
  report.textContent = sessionStorage.getItem('dijaki.report') || '';
  sessionStorage.removeItem('dijaki.report');
  const importOne = async name => {
    toast('Uvažam …');
    try { showImport(await api('POST', `/api/students/${enc(name)}/import`)); } catch { return; }
    selected = name; setPref('dijaki.sel', name); reload();
  };

  async function renderEditor() {
    setPref('dijaki.sel', selected);
    if (!selected) { editor.replaceChildren(); return; }
    const [lessons, schedule, mine] = await Promise.all([get(`/api/students/${enc(selected)}/lessons`), get('/api/schedule'),
      get('/api/student-schedule?' + qs({ name: selected, vsi: 'Da' }))]);
    const student = students.find(s => s.name === selected) || {};
    // presentations in an hour: the student's own (bold) and the others held then (e.g. for "manjkam")
    const presentations = (d, p) => {
      const own = mine.filter(r => r.day_id === d && r.period === p).map(r => r.class_code);
      const other = schedule.filter(r => r.day_id === d && r.period === p && !own.includes(r.code)).map(r => r.code);
      if (!own.length && !other.length) return null;
      return el('div', { class: 'pres', title: (own.length ? `Predstavlja: ${own.join(', ')}` : '') + (other.length ? `${own.length ? ' — ' : ''}Druge predstavitve: ${other.join(', ')}` : '') },
        own.map(c => el('b', {}, '▶ ' + c)), other.map(c => el('span', {}, c)));
    };
    const cell = (d, p) => lessons.find(l => l.day_id === d && l.period === p) || { day_id: d, period: p, jaka: null, opravicilo: null, willing: 0 };
    // cell colour: Opravičilo / Jaka (same colours as on Predstavitve), unpicked group = peach
    const cellClass = c => {
      const unpicked = c.alternatives && !c.manual && !c.teacher;
      if (c.opravicilo === 1) return 'c-green';
      if (unpicked) return 'c-peach';
      if (c.jaka === 1) return 'c-yellow';
      if (c.jaka === 0) return 'c-lav';
      return '';
    };
    // Jaka + Opravičilo controls of one hour
    const flagsRow = (c, td) => {
      const saveFlags = async () => {
        const r = await api('PUT', `/api/students/${enc(selected)}/lessons/flags`,
          { day_id: c.day_id, period: c.period, jaka: c.jaka, opravicilo: c.opravicilo, willing: c.willing });
        td.className = cellClass(c);
        td.classList.toggle('willing', c.willing === 1);
        const msg = [r.added?.length ? `dodan na predstavitve: ${r.added.join(', ')}` : '',
          r.full?.length ? `polno (največ predavateljev): ${r.full.join(', ')}` : '',
          r.removed?.length ? `odstranjen s predstavitev: ${r.removed.join(', ')}` : ''].filter(Boolean).join(' — ');
        if (msg) toast(msg);
        else if (r.added) toast('To uro ni nobene predstavitve');
      };
      return el('div', { class: 'flags' },
        el('label', { title: 'Jaka: 1 = verjetno lahko, 0 = profesor ni obveščen' }, 'J',
          select([['', '–'], ['1', '1'], ['0', '0']], c.jaka, v => { c.jaka = v === '' ? null : Number(v); saveFlags(); }, { class: 'flag' })),
        el('label', { title: 'Opravičilo: ima opravičilo za to uro' },
          el('input', { type: 'checkbox', checked: c.opravicilo === 1,
            onchange: e => { c.opravicilo = e.target.checked ? 1 : null; saveFlags(); } }), 'opr.'),
        el('label', { title: 'Pripravljen manjkati to uro — doda ga na vse predstavitve ob tej uri (odkljukaš = odstrani)' },
          el('input', { type: 'checkbox', checked: c.willing === 1,
            onchange: e => { c.willing = e.target.checked ? 1 : 0; saveFlags(); } }), 'manjkam'));
    };
    const fromSel = select(['', ...students.map(s => s.name).filter(n => n !== selected)], '', () => {});
    const periods = Array.from({ length: meta.periods }, (_, i) => i + 1);
    editor.replaceChildren(
      el('h2', {}, `Urnik: ${selected}`),
      el('p', {}, 'V vsako uro vpiši predmet in profesorja, ali pa urnik uvozi z v.sync.si. "/" = prosta ura (dijaku ni treba opravičila). ' +
        'Pri uvoženem urniku prazna ura pomeni prosto. Pri skupinah izbereš skupino za vsako uro posebej ("nič — prosto" = dijak ni v nobeni skupini, ura je prosta; "— izberi skupino —" izbiro pobriše), ' +
        'ali pa vpišeš katerikoli predmet in profesorja — ročni vnos ostane tudi ob ponovnem uvozu. ' +
        'Pri vsaki uri nastaviš J (Jaka), opr. (opravičilo) in manjkam (pripravljen manjkati: doda ga na vse predstavitve ob tej uri).'),
      el('div', { class: 'controls' },
        el('button', { disabled: !student.n_presentations, title: student.n_presentations ? '' : 'Dijak še ne predstavlja nikjer',
          onclick: async () => {
            const r = await api('POST', `/api/students/${enc(selected)}/excuse-presentations`);
            toast(`Opravičenih ${r.hours} ur predstavitev`); renderEditor();
          } }, `Opraviči ure predstavitev (${student.n_presentations || 0})`)),
      el('div', { class: 'controls' }, el('label', {}, 'Kopiraj urnik od dijaka', fromSel),
        el('button', { onclick: async () => {
          if (!fromSel.value) return;
          if (!confirm(`Zamenjam celoten urnik dijaka ${selected} z urnikom dijaka ${fromSel.value}?`)) return;
          await api('POST', `/api/students/${enc(selected)}/copy-lessons`, { from: fromSel.value }); renderEditor();
        } }, 'Kopiraj')),
      el('table', { class: 'grid timetable' },
        el('thead', {}, el('tr', {}, el('th', {}, 'Ura'), meta.days.map(d => el('th', {}, d.label)))),
        el('tbody', {}, periods.map(p => el('tr', {}, el('th', {}, p), meta.days.map(d => {
          const c = cell(d.id, p);
          const save = () => api('PUT', `/api/students/${enc(selected)}/lessons`, c);
          const td = el('td', { class: cellClass(c) + (c.willing === 1 ? ' willing' : ''), 'data-cell': `${d.id}-${p}` }, presentations(d.id, p));
          const key = `${d.id}-${p}`;
          if (c.alternatives) {
            // parallel group lessons from v.sync.si: the student picks their group — for this hour only
            const unpicked = !c.manual && !c.teacher;
            const free = !!c.manual && c.subject === '/' && !c.teacher;   // in none of the groups
            const cur = unpicked || free ? -1 : c.alternatives.findIndex(a => a.subject === c.subject && a.teacher === c.teacher);
            const opts = [['', '— izberi skupino —'], ['free', 'nič — prosto (ni v nobeni skupini)'],
              ...c.alternatives.map((a, i) => [i, `${a.subject} – ${a.teacher || '?'}${a.room ? ' (' + a.room + ')' : ''}`])];
            if (!unpicked && !free && cur < 0) opts.push(['x', `drugo: ${c.subject || '–'} – ${c.teacher || '–'}`]);
            td.title = 'Skupina — izbira velja samo za to uro. Spodaj lahko vpišeš katerikoli predmet in profesorja.';
            td.append(select(opts, unpicked ? '' : free ? 'free' : cur < 0 ? 'x' : cur, async v => {
              if (v === 'x') return;
              await api('PUT', `/api/students/${enc(selected)}/lessons/choice`,
                { day_id: d.id, period: p, index: v === '' ? null : v === 'free' ? 'free' : Number(v) });
              renderEditor();
            }, { class: 'group' }));
          }
          // any subject / teacher by hand (in a group hour too); kept on re-import
          const blank = c.alternatives && !c.manual && !c.teacher;   // unpicked group hour: inputs start empty
          const saveHand = async () => {
            await save();
            if (!c.alternatives) return;
            const k = document.activeElement?.dataset?.key;   // re-render to update the group dropdown, keep the cursor
            await renderEditor();
            if (k) editor.querySelector(`[data-key="${CSS.escape(k)}"]`)?.focus();
          };
          const subj = input(blank ? '' : c.subject, v => { c.subject = v; saveHand(); }, { class: 'subj', placeholder: 'predmet', 'data-key': key + 's' });
          td.append(subj,
            input(c.teacher, v => { c.teacher = v; if (blank && !subj.value) c.subject = null; saveHand(); },
              { list: 'teachers', placeholder: 'profesor', 'data-key': key + 't' }));
          td.append(flagsRow(c, td));
          return td;
        }))))),
      legend([['c-green', 'Opravičeno (opr.) — zagotovo lahko'], ['c-yellow', 'Jaka = 1 — verjetno lahko'], ['c-lav', 'Jaka = 0 — profesor ni obveščen'],
        ['c-peach', 'Več skupin — izberi, v kateri je dijak'], ['willing', 'Pripravljen manjkati (manjkam)']]),
      el('p', {}, el('span', { class: 'pres' }, el('b', {}, '▶ G1A')), ' = dijak predstavlja ta oddelek ob tej uri; ',
        el('span', { class: 'pres' }, el('span', {}, 'G2B')), ' = ob tej uri je druga predstavitev.'));
    // coming from Predstavitve: jump to that hour
    const focus = pref('dijaki.focus', '');
    if (focus) {
      localStorage.removeItem('pref.dijaki.focus');
      const td = editor.querySelector(`[data-cell="${focus}"]`);
      if (td) { td.classList.add('focus'); td.scrollIntoView({ block: 'center', inline: 'center' }); }
    }
  }

  const nName = el('input', { placeholder: 'Ime Priimek' }), nClass = el('input', { placeholder: 'npr. R3A', class: 'room' }),
    nRaz = el('input', { list: 'teachers', placeholder: 'razrednik' });
  root.replaceChildren(
    el('h2', {}, `Dijaki, ki predstavljajo (${students.length})`),
    el('div', { class: 'controls' }, el('button', { onclick: async () => {
      toast('Uvažam urnike vseh dijakov …');
      try { showImport(await api('POST', '/api/students-import-all')); } catch { return; }
      reload();
    } }, 'Uvozi urnike vseh dijakov z v.sync.si')),
    report,
    el('div', { class: 'controls' },
      el('label', {}, 'Ime Priimek', nName), el('label', {}, 'Oddelek', nClass), el('label', {}, 'Razrednik', nRaz),
      el('button', { onclick: async () => {
        await api('POST', '/api/students', { name: nName.value, student_class: nClass.value, razrednik: nRaz.value });
        setPref('dijaki.sel', nName.value.trim()); reload();
      } }, 'Dodaj dijaka')),
    el('table', {},
      el('thead', {}, el('tr', {}, ['Ime Priimek', 'Oddelek', 'Razrednik', 'Urnik', 'v.sync.si', 'Predstavitev', ''].map(h => el('th', {}, h)))),
      el('tbody', {}, students.length ? students.map(s => el('tr', { class: s.name === selected ? 'chosen' : '' },
        el('td', {}, input(s.name, async v => { await api('PATCH', `/api/students/${enc(s.name)}`, { name: v }); if (selected === s.name) setPref('dijaki.sel', v.trim()); reload(); }, { class: 'wide' })),
        el('td', {}, input(s.student_class, v => api('PATCH', `/api/students/${enc(s.name)}`, { student_class: v }), { class: 'room' })),
        el('td', {}, teacherInput(s.razrednik, v => api('PATCH', `/api/students/${enc(s.name)}`, { razrednik: v }))),
        el('td', {}, el('button', { onclick: () => { selected = s.name; setPref('dijaki.sel', selected); pageDijaki(root); } },
          s.n_lessons ? `Uredi urnik (${s.n_lessons} ur)` : 'Vnesi urnik')),
        el('td', { class: s.n_unpicked ? 'c-peach' : '' },
          el('button', { onclick: () => importOne(s.name), disabled: !s.student_class, title: s.student_class ? '' : 'Najprej vpiši oddelek' }, s.imported_at ? 'Uvozi znova' : 'Uvozi'),
          s.imported_at ? el('small', { class: 'status' }, 'uvoženo ' + new Date(s.imported_at).toLocaleString('sl-SI')) : null,
          s.n_unpicked ? el('small', { class: 'status' }, `${s.n_unpicked} ur brez izbrane skupine`) : null),
        el('td', { class: 'num' }, s.n_presentations),
        el('td', {}, el('button', { class: 'del', onclick: async () => {
          const extra = s.n_presentations ? ` Odstranjen bo tudi iz ${s.n_presentations} predstavitev.` : '';
          if (confirm(`Izbrišem dijaka ${s.name} in njegov urnik?${extra}`)) { await api('DELETE', `/api/students/${enc(s.name)}`); reload(); }
        } }, '✕'))))
        : el('tr', {}, el('td', { colspan: 7 }, 'Ni še dijakov — dodaj prvega zgoraj.')))),
    editor);
  renderEditor();
}

// =====================================================================
// Nastavitve — sheet "Profesorji" + day list + stanja
// =====================================================================
async function pageNastavitve(root) {
  const reload = async () => { await loadMeta(); pageNastavitve(root); };
  const enc = encodeURIComponent;
  const addForm = (label, onAdd) => {
    const i = el('input');
    return el('div', { class: 'controls' }, el('label', {}, label, i), el('button', { onclick: async () => { await onAdd(i.value); reload(); } }, 'Dodaj'));
  };
  const rounds = await get('/api/rounds');
  const rName = el('input', { placeholder: 'npr. Marec 2027' }), rStudents = el('input', { type: 'checkbox', style: 'width:auto' });
  // Database backup download + import of a .db file
  const dbFile = el('input', { type: 'file', accept: '.db,.sqlite,.sqlite3' });
  const dbMsg = el('div', { class: 'report' });
  const importDb = async () => {
    const f = dbFile.files[0];
    if (!f) { toast('Najprej izberi datoteko .db', true); return; }
    if (!confirm(`Uvozim "${f.name}" v rundo "${meta.round.name}"? Vsi podatki te runde bodo zamenjani s podatki iz te datoteke.\nTrenutna baza runde se prej shrani v data/backups/.`)) return;
    toast('Uvažam bazo …');
    const send = confirmed => fetch('/api/db/import' + (confirmed ? '?confirm=1' : ''),
      { method: 'POST', headers: { ...roundHeaders(), 'Content-Type': 'application/octet-stream' }, body: f });
    let res = await send(false), data = await res.json().catch(() => ({}));
    if (res.status === 409 && data.confirm) {
      if (!confirm(`${data.error}\n\nSi res prepričan, da želiš s to datoteko zamenjati vse podatke runde "${meta.round.name}"?`)) {
        toast('Uvoz preklican'); return;
      }
      res = await send(true); data = await res.json().catch(() => ({}));
    }
    if (!res.ok) { toast(data.error || `Napaka ${res.status}`, true); dbMsg.textContent = '✗ ' + (data.error || `Napaka ${res.status}`); return; }
    toast('Baza uvožena');
    sessionStorage.setItem('db.report', `✓ Uvoženo: ${data.counts.class} oddelkov, ${data.counts.student} dijakov, ${data.counts.presenter} predavateljev, ${data.counts.teacher} profesorjev.\nPrejšnja baza je shranjena v ${data.backup}`);
    reload();
  };
  dbMsg.textContent = sessionStorage.getItem('db.report') || '';
  sessionStorage.removeItem('db.report');

  // ---- Omejitve (limits) ----
  const limit = (key, label, help) => el('label', { title: help }, label,
    input(meta.settings[key], async v => {
      try { await api('PATCH', '/api/settings', { [key]: v }); } catch { /* toast shown */ }
      reload();
    }, { type: 'number', min: key === 'max_alternatives' ? 0 : 1, class: 'num' }));

  // ---- Oddelki: list, add, delete, generator ----
  const classes = await get('/api/classes');
  const existing = new Set(classes.map(c => c.code));
  const checked = new Set();
  const delBtn = el('button', { disabled: true, onclick: async () => {
    if (!confirm(`Izbrišem ${checked.size} oddelkov (${[...checked].join(', ')}) z vsemi termini in predavatelji?`)) return;
    for (const code of checked) await api('DELETE', `/api/classes/${enc(code)}`);
    reload();
  } }, 'Izbriši izbrane');
  const updateDel = () => { delBtn.disabled = !checked.size; delBtn.textContent = checked.size ? `Izbriši izbrane (${checked.size})` : 'Izbriši izbrane'; };

  // "G, E, R" / "1-4" / "A-D" → list of values (letters upper-cased)
  const parseSpec = (spec, kind) => {
    const out = [];
    for (const tok of String(spec).toUpperCase().split(/[\s,;]+/).filter(Boolean)) {
      const m = tok.match(kind === 'num' ? /^(\d+)(?:-(\d+))?$/ : /^([A-ZČŠŽ])(?:-([A-ZČŠŽ]))?$/);
      if (!m) throw new Error(`"${tok}" ni ${kind === 'num' ? 'številka ali razpon (npr. 1-4)' : 'črka ali razpon (npr. A-D)'}`);
      if (!m[2]) { out.push(m[1]); continue; }
      if (kind === 'num') for (let i = Number(m[1]); i <= Number(m[2]); i++) out.push(String(i));
      else for (let i = m[1].charCodeAt(0); i <= m[2].charCodeAt(0); i++) out.push(String.fromCharCode(i));
    }
    return [...new Set(out)];
  };
  const gSmer = el('input', { value: pref('gen.smer', 'G, E, R') }), gLet = el('input', { value: pref('gen.let', '1-4'), class: 'room' }),
    gOdd = el('input', { value: pref('gen.odd', 'A-D'), class: 'room' });
  const gPreview = el('div', { class: 'report' });
  let generated = [];
  const preview = () => {
    try {
      const sm = parseSpec(gSmer.value, 'letter'), le = parseSpec(gLet.value, 'num'), od = parseSpec(gOdd.value, 'letter');
      generated = sm.flatMap(a => le.flatMap(b => od.map(c => a + b + c)));
      const fresh = generated.filter(c => !existing.has(c));
      // existing classes green, new ones red
      gPreview.replaceChildren(...(generated.length ? [
        el('div', { class: 'chips' }, generated.map(c => el('span', { class: 'chip ' + (existing.has(c) ? 'c-green' : 'c-red'),
          title: existing.has(c) ? 'Že obstaja — se preskoči' : 'Nov — bo ustvarjen' }, c))),
        el('div', {}, `${generated.length} kombinacij — novih: ${fresh.length}, že obstaja: ${generated.length - fresh.length}`),
        legend([['c-green', 'Že obstaja (se preskoči)'], ['c-red', 'Nov (bo ustvarjen)']]),
      ] : []));
    } catch (e) { generated = []; gPreview.textContent = '✗ ' + e.message; }
  };
  [gSmer, gLet, gOdd].forEach(i => i.addEventListener('input', preview));
  preview();
  const generate = async () => {
    preview();
    const fresh = generated.filter(c => !existing.has(c));
    if (!fresh.length) { toast('Ni novih oddelkov', true); return; }
    setPref('gen.smer', gSmer.value); setPref('gen.let', gLet.value); setPref('gen.odd', gOdd.value);
    const r = await api('POST', '/api/classes/bulk', { codes: fresh });
    toast(`Dodanih ${r.created.length} oddelkov`);
    reload();
  };
  const newCode = el('input', { placeholder: 'npr. G4A', class: 'room' });

  root.replaceChildren(
    el('h2', {}, 'Runde predstavitev'),
    el('p', {}, 'Vsaka runda ima svoje oddelke, termine, predavatelje in dijake. Med rundami preklapljaš zgoraj (Runda). ' +
      'Nova runda prenese vse iz Nastavitev trenutne runde (omejitve, čase ur, oddelke, profesorje, dneve, stanja); termini, stanja oddelkov in predavatelji so prazni.'),
    el('div', { class: 'controls' },
      el('label', {}, 'Ime nove runde', rName),
      el('label', { class: 'inline' }, rStudents, ' prenesi tudi dijake (brez urnikov)'),
      el('button', { onclick: async () => {
        const r = await api('POST', '/api/rounds', { name: rName.value, students: rStudents.checked });
        setPref('round', r.id); toast(`Ustvarjena runda ${r.name}`); reload();
      } }, 'Ustvari novo rundo')),
    el('table', {}, el('thead', {}, el('tr', {}, ['Runda', 'Ustvarjena', ''].map(h => el('th', {}, h)))),
      el('tbody', {}, rounds.map(r => el('tr', { class: r.id === meta.round.id ? 'chosen' : '' },
        el('td', {}, input(r.name, async v => { await api('PATCH', `/api/rounds/${r.id}`, { name: v }); reload(); }, { class: 'wide' })),
        el('td', {}, new Date(r.created_at).toLocaleDateString('sl-SI')),
        el('td', {}, r.id === meta.round.id ? el('small', { class: 'status' }, 'trenutna') :
          el('button', { onclick: async () => { setPref('round', r.id); reload(); } }, 'Odpri'),
          el('button', { class: 'del', disabled: rounds.length === 1, onclick: async () => {
            if (!confirm(`Izbrišem rundo "${r.name}"? Njena baza se shrani v data/backups/.`)) return;
            await api('DELETE', `/api/rounds/${r.id}`);
            if (r.id === meta.round.id) localStorage.removeItem('pref.round');
            reload();
          } }, '✕')))))),

    el('h2', {}, `Baza podatkov — runda ${meta.round.name}`),
    el('p', {}, 'Podatki trenutne runde so v eni datoteki. Prenesi kopijo za varnost ali uvozi prej shranjeno kopijo (zamenja samo to rundo).'),
    el('div', { class: 'controls' },
      el('a', { href: `/api/db/export?round=${meta.round.id}`, download: '' }, el('button', { type: 'button' }, 'Prenesi kopijo baze')),
      el('label', {}, 'Uvozi bazo (.db)', dbFile),
      el('button', { onclick: importDb }, 'Uvozi')),
    dbMsg,

    el('h2', {}, 'Omejitve'),
    el('div', { class: 'controls' },
      limit('max_periods', 'Največ ur na dan', 'Koliko ur prikažejo urniki (1–20)'),
      limit('max_alternatives', 'Največ alternativ', 'Koliko alternativ poleg primarne opcije ima vsak oddelek (0–10)'),
      limit('max_presenters', 'Največ predavateljev', 'Koliko predavateljev lahko ima ena predstavitev (1–20)')),

    el('h2', {}, 'Časi ur'),
    el('p', {}, 'Začetek in konec vsake ure. Po koncu ure izbranega termina se predstavitev pokaže na strani ', el('a', { href: '#minili' }, 'Minili termini'), '.'),
    el('div', { class: 'controls' }, el('button', { onclick: async () => {
      if (!confirm('Zamenjam čase ur s časi z v.sync.si?')) return;
      const r = await api('POST', '/api/period-times/import'); toast(`Prebrani časi ${r.periods} ur`); reload();
    } }, 'Preberi čase z v.sync.si')),
    el('table', {}, el('thead', {}, el('tr', {}, ['Ura', 'Začetek', 'Konec'].map(h => el('th', {}, h)))),
      el('tbody', {}, Array.from({ length: meta.settings.max_periods + 1 }, (_, p) => {
        const t = meta.period_times.find(x => x.period === p) || { period: p, start_time: null, end_time: null };
        const save = async (field, v) => {
          const prev = t[field]; t[field] = v || null;
          try { await api('PUT', `/api/period-times/${p}`, { start_time: t.start_time, end_time: t.end_time }); await loadMeta(); }
          catch { t[field] = prev; reload(); }
        };
        return el('tr', {}, el('th', {}, `${p}. ura`),
          el('td', {}, input(t.start_time, v => save('start_time', v), { type: 'time' })),
          el('td', {}, input(t.end_time, v => save('end_time', v), { type: 'time' })));
      }))),

    el('h2', {}, `Oddelki (${classes.length})`),
    el('p', {}, 'Generator ustvari vse kombinacije črka + številka + črka (npr. G, E, R × 1-4 × A-D → G1A … R4D). Obstoječi oddelki se preskočijo.'),
    el('div', { class: 'controls' },
      el('label', {}, 'Smeri (črke)', gSmer), el('label', {}, 'Letniki', gLet), el('label', {}, 'Oddelki (črke)', gOdd),
      el('button', { onclick: generate }, 'Ustvari oddelke')),
    gPreview,
    el('div', { class: 'controls' }, el('label', {}, 'En oddelek', newCode),
      el('button', { onclick: async () => { await api('POST', '/api/classes', { code: newCode.value }); reload(); } }, 'Dodaj'),
      delBtn),
    el('table', {}, el('tbody', {}, classes.map(c => el('tr', {},
      el('td', {}, el('input', { type: 'checkbox', style: 'width:auto', onchange: e => { e.target.checked ? checked.add(c.code) : checked.delete(c.code); updateDel(); } })),
      el('td', {}, input(c.code, async v => { await api('PATCH', `/api/classes/${enc(c.code)}`, { code: v }); reload(); }, { class: 'room' })),
      el('td', {}, el('small', {}, c.presenters.length ? `${c.presenters.length} predav.` : '')),
      el('td', {}, el('button', { class: 'del', title: 'Izbriši oddelek', onclick: async () => {
        if (confirm(`Izbrišem oddelek ${c.code} z vsemi termini in predavatelji?`)) { await api('DELETE', `/api/classes/${enc(c.code)}`); reload(); }
      } }, '✕')))))),

    el('h2', {}, `Profesorji (${meta.teachers.length})`),
    addForm('Nov profesor', name => api('POST', '/api/teachers', { name })),
    el('table', {}, el('tbody', {}, meta.teachers.map(t => el('tr', {},
      el('td', {}, input(t, async v => { await api('PATCH', `/api/teachers/${enc(t)}`, { name: v }); reload(); }, { class: 'wide' })),
      el('td', {}, el('button', { class: 'del', onclick: async () => { if (confirm(`Izbrišem ${t}?`)) { await api('DELETE', `/api/teachers/${enc(t)}`); reload(); } } }, '✕')))))),
    el('h2', {}, 'Dnevi predstavitev'),
    addForm('Nov dan', label => api('POST', '/api/days', { label })),
    el('table', {}, el('thead', {}, el('tr', {}, el('th', {}, 'Dan'), el('th', {}, 'Vrstni red'), el('th'))),
      el('tbody', {}, meta.days.map((d, i) => el('tr', {},
        el('td', {}, input(d.label, async v => { await api('PATCH', `/api/days/${d.id}`, { label: v }); reload(); }, { class: 'wide' })),
        el('td', {}, input(i, async v => { await api('PATCH', `/api/days/${d.id}`, { sort_order: v }); reload(); }, { class: 'num', type: 'number' })),
        el('td', {}, el('button', { class: 'del', onclick: async () => { if (confirm(`Izbrišem ${d.label}?`)) { await api('DELETE', `/api/days/${d.id}`); reload(); } } }, '✕')))))),
    el('h2', {}, 'Stanja'),
    addForm('Novo stanje', label => api('POST', '/api/stanja', { label })),
    el('p', {}, 'Barva pobarva celico Stanje na strani Termini. "Potrjeno" = izbrana opcija oddelka s tem stanjem je krepka. ' +
      '"Opravljeno" = to stanje dobi oddelek z gumbom Opravljeno na strani Minili termini.'),
    el('table', {}, el('thead', {}, el('tr', {}, ['Stanje', 'Barva', 'Potrjeno', 'Opravljeno', ''].map(h => el('th', {}, h)))),
      el('tbody', {}, meta.stanja_info.map(s => {
        const label = el('td', {}, s.label);
        paintColor(label, s.color);
        const patch = async body => { await api('PATCH', `/api/stanja/${enc(s.label)}`, body); await loadMeta(); };
        return el('tr', {}, label,
          el('td', { style: 'white-space:nowrap' },
            el('input', { type: 'color', value: s.color || '#ffffff', style: 'width:3em; padding:0',
              onchange: async e => { s.color = e.target.value; paintColor(label, s.color); await patch({ color: s.color }); } }),
            el('button', { class: 'mini', title: 'Brez barve', onclick: async () => { await patch({ color: null }); reload(); } }, '✕')),
          el('td', { style: 'text-align:center' }, el('input', { type: 'checkbox', checked: !!s.confirmed, style: 'width:auto',
            onchange: e => patch({ confirmed: e.target.checked }) })),
          el('td', { style: 'text-align:center' }, el('input', { type: 'checkbox', checked: !!s.done, style: 'width:auto',
            onchange: e => patch({ done: e.target.checked }) })),
          el('td', {}, el('button', { class: 'del', onclick: async () => { if (confirm(`Izbrišem stanje "${s.label}"?`)) { await api('DELETE', `/api/stanja/${enc(s.label)}`); reload(); } } }, '✕')));
      }))));
}

// =====================================================================
// Minili termini — presentations whose chosen slot has ended
// =====================================================================
async function pageMinili(root) {
  const rows = await get('/api/passed');
  const open = rows.filter(r => !r.done), done = rows.filter(r => r.done);
  const when = r => `${r.day_label}, ${r.period}. ura` + (r.start_time ? ` (${r.start_time}–${r.end_time})` : '');
  const stanjeTd = r => { const td = el('td', {}, txt(r.stanje)); paintColor(td, stanjeInfo(r.stanje)?.color); return td; };
  const head = (...extra) => el('thead', {}, el('tr', {}, ['Oddelek', 'Termin', 'Učilnica', 'Predmet', 'Učitelj', 'Predavatelji', 'Stanje', ...extra].map(h => el('th', {}, h))));
  const cells = r => [el('th', {}, r.code), el('td', {}, when(r)), el('td', {}, txt(r.room)), el('td', {}, txt(r.subject)),
    el('td', {}, txt(r.teacher)), el('td', {}, r.presenters || el('small', { class: 'status' }, 'brez predavateljev')), stanjeTd(r)];
  const hasDone = meta.stanja_info.some(s => s.done);
  root.replaceChildren(...[
    el('h2', {}, `Minili termini (${open.length})`),
    el('p', {}, 'Predstavitve, katerih izbrani termin je že minil (po koncu ure — čase ur nastaviš v ',
      el('a', { href: '#nastavitve' }, 'Nastavitvah'), '). Ko je predstavitev opravljena, klikni Opravljeno.'),
    hasDone ? null : el('p', { class: 'c-peach' }, 'Nobeno stanje ni označeno kot "Opravljeno" — označi ga v Nastavitvah → Stanja.'),
    el('table', {}, head(''),
      el('tbody', {}, open.length ? open.map(r => el('tr', {}, cells(r),
        el('td', {}, el('button', { disabled: !hasDone, onclick: async () => {
          const res = await api('POST', `/api/classes/${encodeURIComponent(r.code)}/done`);
          toast(`${r.code}: ${res.stanje}`); await loadMeta(); pageMinili(root);
        } }, '✓ Opravljeno'))))
        : el('tr', {}, el('td', { colspan: 8 }, 'Ni minulih terminov, ki čakajo na potrditev.')))),
    done.length ? [el('h2', {}, `Opravljeni (${done.length})`),
      el('table', {}, head(), el('tbody', {}, done.map(r => el('tr', {}, cells(r)))))] : null].flat().filter(Boolean));
}

// ---------- router ----------
const pages = { dijaki: pageDijaki, termini: pageTermini, minili: pageMinili, predstavitve: pagePredstavitve, urnik: pageUrnik, dijak: pageDijak,
  opravicevanje: pageOpravicevanje, profesor: pageProfesor, manjkajoca: pageManjkajoca, tepst: pageManjkajoca /* old link */, nastavitve: pageNastavitve };

async function route() {
  const name = location.hash.slice(1) || 'termini';
  document.querySelectorAll('nav a').forEach(a => a.classList.toggle('active', a.getAttribute('href') === '#' + name));
  // Each navigation renders into a fresh container, so a slow page can't overwrite a newer one.
  const root = el('div', {}, 'Nalagam…');
  app.replaceChildren(root);
  try { await (pages[name] || pageTermini)(root); }
  catch (e) { root.replaceChildren(el('p', {}, 'Napaka: ' + e.message)); }
}

window.addEventListener('hashchange', async () => { await loadMeta(); route(); });
// Tema: Samodejno (system) / Svetla / Temna
const themeSel = document.getElementById('theme');
themeSel.value = pref('theme', '');
themeSel.addEventListener('change', () => {
  setPref('theme', themeSel.value);
  if (themeSel.value) document.documentElement.dataset.theme = themeSel.value;
  else delete document.documentElement.dataset.theme;
});
document.getElementById('round').addEventListener('change', async e => { setPref('round', e.target.value); await loadMeta(); route(); });
loadMeta().then(route).catch(e => (app.textContent = 'Ne morem doseči strežnika: ' + e.message));
