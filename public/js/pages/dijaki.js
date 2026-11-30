// Dijaki — students who present: class, razrednik, and their own timetable (import from v.sync.si,
// groups, any subject / teacher, Jaka, Opravičilo, manjkam) with the presentations of every hour
import { checkbox, el, input, legend, select, teacherInput, toast } from '../dom.js';
import { api, clearPref, enc, get, pref, qs, setPref } from '../api.js';
import { loadMeta, meta, periodCell, periods } from '../meta.js';

// What an import did (one or many students), shown after the page reloads
function importReport(results) {
  sessionStorage.setItem('dijaki.report', [].concat(results).map(r => r.error ? `✗ ${r.name}: ${r.error}` :
    `✓ ${r.name}: ${r.lessons} ur v ${r.days} dneh` + (r.ambiguous ? ` — ${r.ambiguous} ur čaka na izbiro skupine` : '') +
    (r.razrednik ? ` — razrednik: ${r.razrednik}` : '') +
    (r.addedTeachers.length ? ` — dodani profesorji: ${r.addedTeachers.join(', ')}` : '') +
    (r.unknownDays.length ? ` — dnevi brez datuma: ${r.unknownDays.join(', ')}` : '')).join('\n'));
}

// What razrednik detection did
function razrednikReport(r) {
  const lines = [];
  if (r.error) lines.push(`⚠ v.sync.si ni dosegljiv (${r.error}) — uporabljeni samo uvoženi urniki in sošolci`);
  for (const f of r.filled) lines.push(`✓ ${f.name}: ${f.razrednik} (${f.source})`);
  for (const c of r.changed) lines.push(`✓ ${c.name}: ${c.from} → ${c.razrednik}`);
  for (const d of r.differs) lines.push(`≠ ${d.name}: vpisan ${d.razrednik}, zaznan ${d.detected} — pustil vpisanega`);
  if (r.unknownClasses.length) lines.push(`? razrednika ni bilo mogoče zaznati za: ${r.unknownClasses.join(', ')}`);
  if (r.addedTeachers.length) lines.push(`dodani profesorji: ${r.addedTeachers.join(', ')}`);
  if (!lines.length) lines.push('✓ Vsi razredniki se ujemajo z zaznanimi');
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
  const [hours, schedule, mine] = await Promise.all([get(`${base}/hours`), get('/api/schedule'),
    get('/api/student-schedule?' + qs({ name, vsi: 'Da' }))]);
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
    return el('div', { class: 'pres', title: [own.length && `Predstavlja: ${own.join(', ')}`, other.length && `Druge predstavitve: ${other.join(', ')}`].filter(Boolean).join(' — ') },
      own.map(c => el('b', {}, '▶ ' + c)), other.map(c => el('span', {}, c)));
  };

  // parallel groups from v.sync.si: a group, "nič — prosto" (in none) or not picked yet — for this hour only
  const groupSelect = h => {
    const free = !!h.manual && h.subject === '/' && !h.teacher;
    const cur = unpickedGroup(h) || free ? -1 : h.alternatives.findIndex(a => a.subject === h.subject && a.teacher === h.teacher);
    const opts = [['', '— izberi skupino —'], ['free', 'nič — prosto (ni v nobeni skupini)'],
      ...h.alternatives.map((a, i) => [i, `${a.subject} – ${a.teacher || '?'}${a.room ? ' (' + a.room + ')' : ''}`])];
    if (!unpickedGroup(h) && !free && cur < 0) opts.push(['x', `drugo: ${h.subject || '–'} – ${h.teacher || '–'}`]);
    return select(opts, unpickedGroup(h) ? '' : free ? 'free' : cur < 0 ? 'x' : cur, async v => {
      if (v === 'x') return;
      await patch(h, { group: v === '' ? null : v === 'free' ? 'free' : Number(v) });
      render();
    }, { class: 'group', title: 'Skupina — izbira velja samo za to uro. Spodaj lahko vpišeš katerikoli predmet in profesorja.' });
  };

  // J (Jaka), opr. (Opravičilo), manjkam (pripravljen manjkati: put on / taken off the presentations then)
  const flags = (h, td) => {
    const save = async body => {
      const r = await patch(h, body);
      Object.assign(h, body);
      td.className = hourClass(h);
      td.classList.toggle('willing', !!h.willing);
      const msg = [r.added?.length && `dodan na predstavitve: ${r.added.join(', ')}`, r.full?.length && `polno (največ predavateljev): ${r.full.join(', ')}`,
        r.removed?.length && `odstranjen s predstavitev: ${r.removed.join(', ')}`].filter(Boolean).join(' — ');
      if (msg) toast(msg);
      else if (r.added) toast('To uro ni nobene predstavitve');
    };
    return el('div', { class: 'flags' },
      el('label', { title: 'Jaka: 1 = verjetno lahko, 0 = profesor ni obveščen' }, 'J',
        select([['', '–'], ['1', '1'], ['0', '0']], h.jaka, v => save({ jaka: v === '' ? null : Number(v) }), { class: 'flag' })),
      el('label', { title: 'Opravičilo: ima opravičilo za to uro' }, checkbox(h.opravicilo === 1, v => save({ opravicilo: v ? 1 : null })), 'opr.'),
      el('label', { title: 'Pripravljen manjkati to uro — doda ga na vse predstavitve ob tej uri (odkljukaš = odstrani)' },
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
    const subj = input(blank ? '' : h.subject, v => { h.subject = v; saveHand(); }, { class: 'subj', placeholder: 'predmet', 'data-key': key + 's' });
    td.append(subj,
      input(h.teacher, v => { h.teacher = v; if (blank && !subj.value) h.subject = null; saveHand(); }, { list: 'teachers', placeholder: 'profesor', 'data-key': key + 't' }),
      flags(h, td));
    return td;
  };

  const fromSel = select(['', ...students.map(s => s.name).filter(n => n !== name)], '', () => {});
  editor.replaceChildren(
    el('h2', {}, `Urnik: ${name}`),
    el('p', {}, 'V vsako uro vpiši predmet in profesorja, ali pa urnik uvozi z v.sync.si. "/" = prosta ura (dijaku ni treba opravičila); pri uvoženem urniku prazna ura pomeni prosto. ' +
      'Pri skupinah izbereš skupino za vsako uro posebej ("nič — prosto" = dijak ni v nobeni skupini; "— izberi skupino —" izbiro pobriše) ali vpišeš katerikoli predmet in profesorja — ročni vnos ostane tudi ob ponovnem uvozu. ' +
      'Pri vsaki uri nastaviš J (Jaka), opr. (opravičilo) in manjkam (pripravljen manjkati: doda ga na vse predstavitve ob tej uri).'),
    el('div', { class: 'controls' },
      el('button', { disabled: !student.n_presentations, title: student.n_presentations ? '' : 'Dijak še ne predstavlja nikjer', onclick: async () => {
        toast(`Opravičenih ${(await api('POST', `${base}/excuse-presentations`)).hours} ur predstavitev`); render();
      } }, `Opraviči ure predstavitev (${student.n_presentations || 0})`),
      el('label', {}, 'Kopiraj urnik od dijaka', fromSel),
      el('button', { onclick: async () => {
        if (!fromSel.value || !confirm(`Zamenjam celoten urnik dijaka ${name} z urnikom dijaka ${fromSel.value}?`)) return;
        await api('POST', `${base}/copy-hours`, { from: fromSel.value }); render();
      } }, 'Kopiraj')),
    el('table', { class: 'grid timetable' },
      el('thead', {}, el('tr', {}, el('th', {}, 'Ura'), meta.days.map(d => el('th', {}, d.label)))),
      el('tbody', {}, periods().map(p => el('tr', {}, periodCell(p, 'th'), meta.days.map(d => hourCell(d.id, p)))))),
    legend([['c-green', 'Opravičeno (opr.) — zagotovo lahko'], ['c-yellow', 'Jaka = 1 — verjetno lahko'], ['c-lav', 'Jaka = 0 — profesor ni obveščen'],
      ['c-peach', 'Več skupin — izberi, v kateri je dijak'], ['willing', 'Pripravljen manjkati (manjkam)']]),
    el('p', {}, el('span', { class: 'pres' }, el('b', {}, '▶ G1A')), ' = dijak predstavlja ta oddelek ob tej uri; ',
      el('span', { class: 'pres' }, el('span', {}, 'G2B')), ' = ob tej uri je druga predstavitev.'));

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
    toast('Iščem razredne ure na v.sync.si …');
    let r;
    try { r = await api('POST', '/api/students/razredniki', {}); } catch { return; }
    if (r.differs.length && confirm(`${r.differs.length} dijakov ima vpisanega drugega razrednika, kot ga ima njihov oddelek na v.sync.si:\n\n` +
      r.differs.map(d => `${d.name}: ${d.razrednik} → ${d.detected}`).join('\n') + '\n\nJih zamenjam z zaznanimi?')) {
      const again = await api('POST', '/api/students/razredniki', { overwrite: true });
      r = { ...again, filled: [...r.filled, ...again.filled], addedTeachers: [...r.addedTeachers, ...again.addedTeachers] };
    }
    razrednikReport(r);
    reload();
  }

  // Razrednik, and who teaches RUR in the class's imported timetable when that is someone else (could be a substitute)
  const razrednikCell = s => el('td', {}, teacherInput(s.razrednik, v => patchStudent(s, { razrednik: v })),
    s.razrednik_rur && s.razrednik_rur !== s.razrednik
      ? el('small', { class: 'status', title: 'Profesor, ki ima razredno uro (RUR) v uvoženem urniku oddelka — lahko je tudi nadomeščanje' },
        `RUR v urniku: ${s.razrednik_rur} `,
        el('button', { class: 'mini', title: 'Vpiši ga za razrednika', onclick: async () => { await patchStudent(s, { razrednik: s.razrednik_rur }); reload(); } }, 'uporabi'))
      : null);

  const nName = el('input', { placeholder: 'Ime Priimek' }), nClass = el('input', { placeholder: 'npr. R3A', class: 'room' }),
    nRaz = el('input', { list: 'teachers', placeholder: 'prazno = samodejno' });
  const editor = el('div');
  root.replaceChildren(
    el('h2', {}, `Dijaki, ki predstavljajo (${students.length})`),
    el('div', { class: 'controls' },
      el('button', { onclick: () => importing('/api/students/import', 'Uvažam urnike vseh dijakov …') }, 'Uvozi urnike vseh dijakov z v.sync.si'),
      el('button', { title: 'Razrednik oddelka = profesor, ki ima razredno uro (RUR) na v.sync.si. Vpiše ga dijakom brez razrednika; ročno vpisanih ne spreminja.',
        onclick: detectRazredniki }, 'Zaznaj razrednike')),
    report,
    el('div', { class: 'controls' },
      el('label', {}, 'Ime Priimek', nName), el('label', {}, 'Oddelek', nClass), el('label', {}, 'Razrednik', nRaz),
      el('button', { onclick: async () => {
        await api('POST', '/api/students', { name: nName.value, student_class: nClass.value, razrednik: nRaz.value });
        open(nName.value.trim());   // an empty razrednik is detected from the class
      } }, 'Dodaj dijaka')),
    el('table', {},
      el('thead', {}, el('tr', {}, ['Ime Priimek', 'Oddelek', 'Razrednik', 'Urnik', 'v.sync.si', 'Predstavitev', ''].map(h => el('th', {}, h)))),
      el('tbody', {}, students.length ? students.map(s => el('tr', { class: s.name === selected ? 'chosen' : '' },
        el('td', {}, input(s.name, async v => { await patchStudent(s, { name: v }); if (selected === s.name) setPref('dijaki.sel', v.trim()); reload(); }, { class: 'wide' })),
        el('td', {}, input(s.student_class, async v => { const r = await patchStudent(s, { student_class: v }); if (r.razrednik !== s.razrednik) reload(); }, { class: 'room' })),
        razrednikCell(s),
        el('td', {}, el('button', { onclick: () => open(s.name) }, s.n_lessons ? `Uredi urnik (${s.n_lessons} ur)` : 'Vnesi urnik')),
        el('td', { class: s.n_unpicked ? 'c-peach' : '' },
          el('button', { disabled: !s.student_class, title: s.student_class ? '' : 'Najprej vpiši oddelek',
            onclick: () => importing(`/api/students/${enc(s.name)}/import`, 'Uvažam …', s.name) }, s.imported_at ? 'Uvozi znova' : 'Uvozi'),
          s.imported_at && el('small', { class: 'status' }, 'uvoženo ' + new Date(s.imported_at).toLocaleString('sl-SI')),
          s.n_unpicked ? el('small', { class: 'status' }, `${s.n_unpicked} ur brez izbrane skupine`) : null),
        el('td', { class: 'num' }, s.n_presentations),
        el('td', {}, el('button', { class: 'del', onclick: async () => {
          const extra = s.n_presentations ? ` Odstranjen bo tudi iz ${s.n_presentations} predstavitev.` : '';
          if (confirm(`Izbrišem dijaka ${s.name} in njegov urnik?${extra}`)) { await api('DELETE', `/api/students/${enc(s.name)}`); reload(); }
        } }, '✕'))))
        : el('tr', {}, el('td', { colspan: 7 }, 'Ni še dijakov — dodaj prvega zgoraj.')))),
    editor);
  const student = students.find(s => s.name === selected);
  if (student) timetable(editor, student, students);
}
