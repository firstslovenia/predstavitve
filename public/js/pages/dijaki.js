// Dijaki — students who present: class, razrednik, and their own timetable (import from v.sync.si,
// groups, any subject / teacher, Jaka, Opravičilo, manjkam) with the presentations of every hour
import { checkbox, el, input, legend, select, teacherInput, toast } from '../dom.js';
import { api, clearPref, enc, get, pref, qs, setPref } from '../api.js';
import { loadMeta, meta, periodCell, periods } from '../meta.js';
import { LOCALE, T } from '../i18n.js';

// What an import did (one or many students), shown after the page reloads
function importReport(results) {
  sessionStorage.setItem('dijaki.report', [].concat(results).map(r => r.error ? `✗ ${r.name}: ${r.error}` :
    T('✓ {name}: {lessons} ur v {days} dneh', { name: r.name, lessons: r.lessons, days: r.days }) + (r.ambiguous ? T(' — {ambiguous} ur čaka na izbiro skupine', { ambiguous: r.ambiguous }) : '') +
    (r.defaults && (r.defaults.jaka || r.defaults.willing) ? defaultsMsg(r.defaults, ' — ') : '') +
    (r.razrednik ? T(' — razrednik: {razrednik}', { razrednik: r.razrednik }) : '') +
    (r.addedTeachers.length ? T(' — dodani profesorji: {0}', { 0: r.addedTeachers.join(', ') }) : '') +
    (r.unknownDays.length ? T(' — dnevi brez datuma: {0}', { 0: r.unknownDays.join(', ') }) : '')).join('\n'));
}

// What applying the default flags (Privzete ure) did
const defaultsMsg = (d, sep = '') => sep + T('privzeto: J = 1 v {jaka} urah, manjkam v {willing} urah', { jaka: d.jaka, willing: d.willing }) +
  (d.added?.length ? T(' — dodan na predstavitve: {0}', { 0: d.added.join(', ') }) : '') +
  (d.full?.length ? T(' — polno (največ predavateljev): {0}', { 0: d.full.join(', ') }) : '');

// What razrednik detection did
function razrednikReport(r) {
  const lines = [];
  if (r.error) lines.push(T('⚠ v.sync.si ni dosegljiv ({error}) — uporabljeni samo uvoženi urniki in sošolci', { error: r.error }));
  for (const f of r.filled) lines.push(`✓ ${f.name}: ${f.razrednik} (${T(f.source)})`);
  for (const c of r.changed) lines.push(`✓ ${c.name}: ${c.from} → ${c.razrednik}`);
  for (const d of r.differs) lines.push(T('≠ {name}: vpisan {razrednik}, zaznan {detected} — pustil vpisanega', { name: d.name, razrednik: d.razrednik, detected: d.detected }));
  if (r.unknownClasses.length) lines.push(T('? razrednika ni bilo mogoče zaznati za: {0}', { 0: r.unknownClasses.join(', ') }));
  if (r.addedTeachers.length) lines.push(T('dodani profesorji: {0}', { 0: r.addedTeachers.join(', ') }));
  if (!lines.length) lines.push(T('✓ Vsi razredniki se ujemajo z zaznanimi'));
  sessionStorage.setItem('dijaki.report', lines.join('\n'));
}

// Cell colour: Opravičilo / Jaka (as on Predstavitve), a group not picked yet = peach
const unpickedGroup = h => h.alternatives && !h.manual && !h.teacher;
function hourClass(h) {
  if (h.opravicilo === 1) return 'c-green';
  if (unpickedGroup(h)) return 'c-peach';
  if (h.jaka === 1) return 'c-yellow';
  if (h.jaka === 0) return 'c-lav';
  return '';
}

// The timetable of one student
async function timetable(editor, student, students) {
  const name = student.name, base = `/api/students/${enc(name)}`;
  const [hours, schedule, mine, defaults] = await Promise.all([get(`${base}/hours`), get('/api/schedule'),
    get('/api/student-schedule?' + qs({ name, vsi: 'Da' })), get(`${base}/defaults`)]);
  const admin = !!meta.admin, adminOnly = admin ? '' : T(' (samo admini)');
  const render = () => timetable(editor, student, students);
  const patch = (h, body) => api('PATCH', `${base}/hours/${h.day_id}/${h.period}`, body);
  // after a change that shows elsewhere in the cell: re-render, cursor back in place
  const rerender = async () => {
    const k = document.activeElement?.dataset?.key;
    await render();
    if (k) editor.querySelector(`[data-key="${CSS.escape(k)}"]`)?.focus();
  };

  // presentations in that hour: the student's own (▶) and the others then (useful for "manjkam")
  const presentations = (d, p) => {
    const own = mine.filter(r => r.day_id === d && r.period === p).map(r => r.class_code);
    const other = schedule.filter(r => r.day_id === d && r.period === p && !own.includes(r.code)).map(r => r.code);
    if (!own.length && !other.length) return null;
    return el('div', { class: 'pres', title: [own.length && T('Predstavlja: {0}', { 0: own.join(', ') }), other.length && T('Druge predstavitve: {0}', { 0: other.join(', ') })].filter(Boolean).join(' — ') },
      own.map(c => el('b', {}, '▶ ' + c)), other.map(c => el('span', {}, c)));
  };

  // parallel groups from v.sync.si: a group, "nič — prosto" (in none) or not picked yet — for this hour only
  const groupSelect = h => {
    const free = !!h.manual && h.subject === '/' && !h.teacher;
    const cur = unpickedGroup(h) || free ? -1 : h.alternatives.findIndex(a => a.subject === h.subject && a.teacher === h.teacher);
    const opts = [['', T('— izberi skupino —')], ['free', T('nič — prosto (ni v nobeni skupini)')],
      ...h.alternatives.map((a, i) => [i, `${a.subject} – ${a.teacher || '?'}${a.room ? ' (' + a.room + ')' : ''}`])];
    if (!unpickedGroup(h) && !free && cur < 0) opts.push(['x', T('drugo: {0} – {1}', { 0: h.subject || '–', 1: h.teacher || '–' })]);
    return select(opts, unpickedGroup(h) ? '' : free ? 'free' : cur < 0 ? 'x' : cur, async v => {
      if (v === 'x') return;
      await patch(h, { group: v === '' ? null : v === 'free' ? 'free' : Number(v) });
      render();
    }, { class: 'group', title: T('Skupina — izbira velja samo za to uro. Spodaj lahko vpišeš katerikoli predmet in profesorja.') });
  };

  // J (Jaka), opr. (Opravičilo), manjkam (pripravljen manjkati: put on / taken off the presentations then)
  const flags = (h, td) => {
    const save = async body => {
      const r = await patch(h, body);
      Object.assign(h, body);
      td.className = hourClass(h);
      td.classList.toggle('willing', !!h.willing);
      const msg = [r.added?.length && T('dodan na predstavitve: {0}', { 0: r.added.join(', ') }), r.full?.length && T('polno (največ predavateljev): {0}', { 0: r.full.join(', ') }),
        r.removed?.length && T('odstranjen s predstavitev: {0}', { 0: r.removed.join(', ') })].filter(Boolean).join(' — ');
      if (msg) toast(msg);
      else if (r.added) toast(T('To uro ni nobene predstavitve'));
    };
    return el('div', { class: 'flags' },
      el('label', { title: T('Jaka: 1 = verjetno lahko, 0 = profesor ni obveščen') + adminOnly }, 'J',
        select([['', '–'], ['1', '1'], ['0', '0']], h.jaka, v => save({ jaka: v === '' ? null : Number(v) }), { class: 'flag', disabled: !admin })),
      el('label', { title: T('Opravičilo: ima opravičilo za to uro') + adminOnly }, checkbox(h.opravicilo === 1, v => save({ opravicilo: v ? 1 : null }), { disabled: !admin }), 'opr.'),
      el('label', { title: T('Pripravljen manjkati to uro — doda ga na vse predstavitve ob tej uri (odkljukaš = odstrani)') },
        checkbox(h.willing === 1, v => save({ willing: v ? 1 : 0 })), 'manjkam'));
  };

  const hourCell = (d, p) => {
    const h = hours.find(x => x.day_id === d && x.period === p) || { day_id: d, period: p, jaka: null, opravicilo: null, willing: 0 };
    const key = `${d}-${p}`;
    const td = el('td', { class: hourClass(h) + (h.willing ? ' willing' : ''), 'data-cell': key }, presentations(d, p));
    if (h.alternatives) td.append(groupSelect(h));
    // any subject / teacher by hand (in a group hour too); an unpicked group hour starts with empty fields
    const blank = unpickedGroup(h);
    const saveHand = async () => { await patch(h, { subject: h.subject, teacher: h.teacher }); if (h.alternatives) rerender(); };
    const subj = input(blank ? '' : h.subject, v => { h.subject = v; saveHand(); }, { class: 'subj', placeholder: T('predmet'), 'data-key': key + 's' });
    td.append(subj,
      input(h.teacher, v => { h.teacher = v; if (blank && !subj.value) h.subject = null; saveHand(); }, { list: 'teachers', placeholder: T('profesor'), 'data-key': key + 't' }),
      flags(h, td));
    return td;
  };

  // Privzete ure: per subject, every hour of the student with it gets J = 1 and / or manjkam (J only by admins)
  const defaultsSection = () => {
    const subjects = [...new Set(hours.map(h => h.subject).filter(Boolean))].sort((a, b) => a.localeCompare(b, LOCALE));
    const listId = 'default-subjects';
    const put = async body => {
      const r = await api('PUT', `${base}/defaults`, body);
      if (r.applied.jaka || r.applied.willing) toast(defaultsMsg(r.applied));
      render();
    };
    const nSubj = el('input', { list: listId, placeholder: T('predmet'), style: 'width: 10em' });
    const nJ = checkbox(false, () => {}, { disabled: !admin }), nW = checkbox(true, () => {});
    return el('div', { class: 'defaults' },
      el('h3', {}, T('Privzete ure')),
      el('p', {}, el('small', {}, T('Za vsak predmet izbereš, ali imajo vse ure dijaka s tem predmetom J = 1 in / ali manjkam. Velja takoj (samo ure s praznim J oz. brez manjkam) in za nove ure ob uvozu ali kopiranju urnika; izklop ur ne spremeni. "/" = proste ure. J lahko nastavljajo samo admini, manjkam vsi.'))),
      el('datalist', { id: listId }, subjects.map(v => el('option', { value: v }))),
      el('table', {},
        el('thead', {}, el('tr', {}, [T('Predmet'), 'J = 1', 'manjkam', ''].map(t => el('th', {}, t)))),
        el('tbody', {},
          defaults.map(d => el('tr', {},
            el('td', {}, d.subject),
            el('td', { title: adminOnly.trim() }, checkbox(d.jaka === 1, v => put({ subject: d.subject, jaka: v }), { disabled: !admin })),
            el('td', {}, checkbox(d.willing === 1, v => put({ subject: d.subject, willing: v }))),
            el('td', {}, el('button', { class: 'del', disabled: !admin && d.jaka === 1, title: !admin && d.jaka === 1 ? T('Samo za admine') : T('Odstrani'), onclick: async () => {
              await api('DELETE', `${base}/defaults/${enc(d.subject)}`); render();
            } }, '✕')))),
          el('tr', {},
            el('td', {}, nSubj), el('td', { title: adminOnly.trim() }, nJ), el('td', {}, nW),
            el('td', {}, el('button', { onclick: () => { if (nSubj.value.trim()) put({ subject: nSubj.value, jaka: nJ.checked, willing: nW.checked }); } }, T('Dodaj')))))));
  };

  const fromSel = select(['', ...students.map(s => s.name).filter(n => n !== name)], '', () => {});
  editor.replaceChildren(
    el('h2', {}, T('Urnik: {name}', { name })),
    el('p', {}, T('V vsako uro vpiši predmet in profesorja, ali pa urnik uvozi z v.sync.si. "/" = prosta ura (dijaku ni treba opravičila); pri uvoženem urniku prazna ura pomeni prosto. ') +
      T('Pri skupinah izbereš skupino za vsako uro posebej ("nič — prosto" = dijak ni v nobeni skupini; "— izberi skupino —" izbiro pobriše) ali vpišeš katerikoli predmet in profesorja — ročni vnos ostane tudi ob ponovnem uvozu. ') +
      T('Pri vsaki uri nastaviš J (Jaka), opr. (opravičilo) in manjkam (pripravljen manjkati: doda ga na vse predstavitve ob tej uri).') +
      (admin ? '' : T(' J in opr. lahko spreminjajo samo admini.'))),
    el('div', { class: 'controls' },
      el('button', { disabled: !admin || !student.n_presentations, title: !admin ? T('Samo za admine') : student.n_presentations ? '' : T('Dijak še ne predstavlja nikjer'), onclick: async () => {
        toast(T('Opravičenih {0} ur predstavitev', { 0: (await api('POST', `${base}/excuse-presentations`)).hours })); render();
      } }, T('Opraviči ure predstavitev ({0})', { 0: student.n_presentations || 0 })),
      el('label', {}, T('Kopiraj urnik od dijaka'), fromSel),
      el('button', { onclick: async () => {
        if (!fromSel.value || !confirm(T('Zamenjam celoten urnik dijaka {name} z urnikom dijaka {value}?', { name, value: fromSel.value }))) return;
        const r = await api('POST', `${base}/copy-hours`, { from: fromSel.value });
        if (r.defaults?.jaka || r.defaults?.willing) toast(defaultsMsg(r.defaults));
        render();
      } }, T('Kopiraj'))),
    defaultsSection(),
    el('table', { class: 'grid timetable' },
      el('thead', {}, el('tr', {}, el('th', {}, T('Ura')), meta.days.map(d => el('th', {}, d.label)))),
      el('tbody', {}, periods().map(p => el('tr', {}, periodCell(p, 'th'), meta.days.map(d => hourCell(d.id, p)))))),
    legend([['c-green', T('Opravičeno (opr.) — zagotovo lahko')], ['c-yellow', T('Jaka = 1 — verjetno lahko')], ['c-lav', T('Jaka = 0 — profesor ni obveščen')],
      ['c-peach', T('Več skupin — izberi, v kateri je dijak')], ['willing', T('Pripravljen manjkati (manjkam)')]]),
    el('p', {}, el('span', { class: 'pres' }, el('b', {}, '▶ G1A')), T(' = dijak predstavlja ta oddelek ob tej uri; '),
      el('span', { class: 'pres' }, el('span', {}, 'G2B')), T(' = ob tej uri je druga predstavitev.')));

  // coming from Predstavitve: jump to that hour
  const focus = pref('dijaki.focus', '');
  if (focus) {
    clearPref('dijaki.focus');
    const td = editor.querySelector(`[data-cell="${focus}"]`);
    if (td) { td.classList.add('focus'); td.scrollIntoView({ block: 'center', inline: 'center' }); }
  }
}

export default async function pageDijaki(root) {
  const students = await get('/api/students');
  let selected = pref('dijaki.sel', '');
  if (!students.some(s => s.name === selected)) selected = students[0]?.name || '';
  setPref('dijaki.sel', selected);
  const reload = async () => { await loadMeta(); pageDijaki(root); };
  const open = name => { setPref('dijaki.sel', name); reload(); };
  const patchStudent = (s, body) => api('PATCH', `/api/students/${enc(s.name)}`, body);
  const report = el('div', { class: 'report' }, sessionStorage.getItem('dijaki.report') || '');
  sessionStorage.removeItem('dijaki.report');
  const importing = async (url, msg, name) => {
    toast(msg);
    try { importReport(await api('POST', url)); } catch { return; }
    if (name) setPref('dijaki.sel', name);
    reload();
  };

  async function detectRazredniki() {
    toast(T('Iščem razredne ure na v.sync.si …'));
    let r;
    try { r = await api('POST', '/api/students/razredniki', {}); } catch { return; }
    if (r.differs.length && confirm(T('{n} dijakov ima vpisanega drugega razrednika, kot ga ima njihov oddelek na v.sync.si:\n\n', { n: r.differs.length }) +
      r.differs.map(d => `${d.name}: ${d.razrednik} → ${d.detected}`).join('\n') + T('\n\nJih zamenjam z zaznanimi?'))) {
      const again = await api('POST', '/api/students/razredniki', { overwrite: true });
      r = { ...again, filled: [...r.filled, ...again.filled], addedTeachers: [...r.addedTeachers, ...again.addedTeachers] };
    }
    razrednikReport(r);
    reload();
  }

  // Razrednik, and who teaches RUR in the class's imported timetable when that is someone else (could be a substitute)
  const razrednikCell = s => el('td', {}, teacherInput(s.razrednik, v => patchStudent(s, { razrednik: v })),
    s.razrednik_rur && s.razrednik_rur !== s.razrednik
      ? el('small', { class: 'status', title: T('Profesor, ki ima razredno uro (RUR) v uvoženem urniku oddelka — lahko je tudi nadomeščanje') },
        T('RUR v urniku: {razrednik_rur} ', { razrednik_rur: s.razrednik_rur }),
        el('button', { class: 'mini', title: T('Vpiši ga za razrednika'), onclick: async () => { await patchStudent(s, { razrednik: s.razrednik_rur }); reload(); } }, T('uporabi')))
      : null);

  const nName = el('input', { placeholder: T('Ime Priimek') }), nClass = el('input', { placeholder: T('npr. R3A'), class: 'room' }),
    nRaz = el('input', { list: 'teachers', placeholder: T('prazno = samodejno') });
  const editor = el('div');
  root.replaceChildren(
    el('h2', {}, T('Dijaki, ki predstavljajo ({n})', { n: students.length })),
    el('div', { class: 'controls' },
      el('button', { onclick: () => importing('/api/students/import', T('Uvažam urnike vseh dijakov …')) }, T('Uvozi urnike vseh dijakov z v.sync.si')),
      el('button', { title: T('Razrednik oddelka = profesor, ki ima razredno uro (RUR) na v.sync.si. Vpiše ga dijakom brez razrednika; ročno vpisanih ne spreminja.'),
        onclick: detectRazredniki }, T('Zaznaj razrednike'))),
    report,
    el('div', { class: 'controls' },
      el('label', {}, T('Ime Priimek'), nName), el('label', {}, T('Oddelek'), nClass), el('label', {}, T('Razrednik'), nRaz),
      el('button', { onclick: async () => {
        await api('POST', '/api/students', { name: nName.value, student_class: nClass.value, razrednik: nRaz.value });
        open(nName.value.trim());   // an empty razrednik is detected from the class
      } }, T('Dodaj dijaka'))),
    el('table', {},
      el('thead', {}, el('tr', {}, [T('Ime Priimek'), T('Oddelek'), T('Razrednik'), T('Urnik'), 'v.sync.si', T('Predstavitev'), ''].map(h => el('th', {}, h)))),
      el('tbody', {}, students.length ? students.map(s => el('tr', { class: s.name === selected ? 'chosen' : '' },
        el('td', {}, input(s.name, async v => { await patchStudent(s, { name: v }); if (selected === s.name) setPref('dijaki.sel', v.trim()); reload(); }, { class: 'wide' })),
        el('td', {}, input(s.student_class, async v => { const r = await patchStudent(s, { student_class: v }); if (r.razrednik !== s.razrednik) reload(); }, { class: 'room' })),
        razrednikCell(s),
        el('td', {}, el('button', { onclick: () => open(s.name) }, s.n_lessons ? T('Uredi urnik ({n_lessons} ur)', { n_lessons: s.n_lessons }) : T('Vnesi urnik'))),
        el('td', { class: s.n_unpicked ? 'c-peach' : '' },
          el('button', { disabled: !s.student_class, title: s.student_class ? '' : T('Najprej vpiši oddelek'),
            onclick: () => importing(`/api/students/${enc(s.name)}/import`, T('Uvažam …'), s.name) }, s.imported_at ? T('Uvozi znova') : T('Uvozi')),
          s.imported_at && el('small', { class: 'status' }, T('uvoženo ') + new Date(s.imported_at).toLocaleString(LOCALE)),
          s.n_unpicked ? el('small', { class: 'status' }, T('{n_unpicked} ur brez izbrane skupine', { n_unpicked: s.n_unpicked })) : null),
        el('td', { class: 'num' }, s.n_presentations),
        el('td', {}, el('button', { class: 'del', onclick: async () => {
          const extra = s.n_presentations ? T(' Odstranjen bo tudi iz {n_presentations} predstavitev.', { n_presentations: s.n_presentations }) : '';
          if (confirm(T('Izbrišem dijaka {name} in njegov urnik?{extra}', { name: s.name, extra }))) { await api('DELETE', `/api/students/${enc(s.name)}`); reload(); }
        } }, '✕'))))
        : el('tr', {}, el('td', { colspan: 7 }, T('Ni še dijakov — dodaj prvega zgoraj.'))))),
    editor);
  const student = students.find(s => s.name === selected);
  if (student) timetable(editor, student, students);
}
