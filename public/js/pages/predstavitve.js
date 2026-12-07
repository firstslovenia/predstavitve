// Predstavitve — sheet "Predstavitve(editdijaki)": each class's slot, its presenters and the status
import { el, keepFocus, legend, select, txt } from '../dom.js';
import { api, enc, get, setPref } from '../api.js';
import { meta, optionLabel, stanjeLabels, statusClass } from '../meta.js';
import { T } from '../i18n.js';

// Presenter colours, in the sheet's priority order
function presenterClass(c, p) {
  if (c.status === 'Ni problemov' && p.opravicilo === 1) return 'c-green';
  if (c.zagotovo === 1 && p.opravicilo === 1) return 'c-orange';
  if (c.zagotovo < 2 && p.jaka === 1) return 'c-yellow';
  if (p.jaka === 0) return 'c-lav';
  return '';
}

export default async function pagePredstavitve(root) {
  const bodies = new Map();   // class code → its <tbody>
  const refresh = async code => {
    const c = (await get('/api/classes')).find(x => x.code === code);
    await keepFocus(() => { const tb = renderClass(c); bodies.get(code).replaceWith(tb); bodies.set(code, tb); });
  };

  function renderClass(c) {
    const span = c.presenters.length + 1;
    const cell = (v, attrs = {}) => el('td', { rowspan: span, ...attrs }, v);
    const classCells = [
      el('th', { rowspan: span }, c.code),
      cell(select(['', ...stanjeLabels()], c.stanje, v => api('PATCH', `/api/classes/${enc(c.code)}`, { stanje: v }))),
      cell(optionLabel(c.chosen_option)), cell(txt(c.day_label)), cell(txt(c.period), { class: 'num' }),
      cell(txt(c.room)), cell(txt(c.subject)), cell(txt(c.teacher)),
    ];
    const statusCells = [cell(c.zagotovo, { class: 'num' }), cell(c.verjetno, { class: 'num' }), cell(T(c.status), { class: statusClass(c.status) + ' wide' })];

    const rows = c.presenters.map((p, i) => {
      const cls = presenterClass(c, p);
      // Jaka / Opravičilo come from that hour of the student's timetable: the link opens it on the Dijaki page
      const openHour = e => { e.preventDefault(); setPref('dijaki.sel', p.name); setPref('dijaki.focus', `${p.day_id}-${p.period}`); location.hash = 'dijaki'; };
      const flag = v => el('td', { class: cls + ' num', title: T('Iz urnika dijaka — klikni za urejanje') }, p.name ? el('a', { href: '#dijaki', onclick: openHour }, v) : '');
      return el('tr', {}, i === 0 ? classCells : null,
        el('td', { class: cls }, select(['', ...meta.students], p.name, async v => { await api('PATCH', `/api/presenters/${p.id}`, { student_name: v }); refresh(c.code); },
          { 'data-key': `p${p.id}-name`, class: 'wide' })),
        el('td', { class: cls }, txt(p.student_class)),
        el('td', { class: cls, title: p.name && !p.subject_at_hour ? T('Dijak nima vnesenega urnika za to uro (Dijaki → Uredi urnik)') : T('"/" = prosta ura') },
          p.name && !p.subject_at_hour ? '?' : txt(p.subject_at_hour)),
        flag(p.jaka === null ? '–' : String(p.jaka)),
        flag(p.opravicilo === 1 ? '✓' : '–'),
        el('td', { class: cls }, txt(p.razrednik)),
        el('td', { class: cls }, txt(p.profesor)),
        el('td', {}, el('button', { class: 'del', title: T('Odstrani predavatelja'), onclick: async () => { await api('DELETE', `/api/presenters/${p.id}`); refresh(c.code); } }, '✕')),
        i === 0 ? statusCells : null);
    });
    const full = c.presenters.length >= meta.settings.max_presenters;
    const addRow = el('tr', {}, c.presenters.length === 0 ? classCells : null,
      el('td', { colspan: 8 }, full
        ? el('small', {}, T('Največ {max_presenters} predavateljev (spremeniš v Nastavitvah)', { max_presenters: meta.settings.max_presenters }))
        : el('button', { 'data-key': `add-${c.code}`, onclick: async () => { await api('POST', '/api/presenters', { class_code: c.code }); refresh(c.code); } }, T('+ predavatelj'))),
      c.presenters.length === 0 ? statusCells : null);
    return el('tbody', { class: 'cls' }, rows, addRow);
  }

  const classes = await get('/api/classes');
  root.replaceChildren(
    el('h2', {}, T('Predstavitve in predavatelji')),
    el('p', {}, T('Predavatelje izbereš s seznama dijakov. Oddelek, razrednik, predmet, profesor, Jaka in Opravičilo ob tej uri se vzamejo iz urnika dijaka ('),
      el('a', { href: '#dijaki' }, T('Dijaki')), T('). Prosta ura šteje kot opravičena.')),
    el('table', {},
      el('thead', {},
        el('tr', {}, el('th', { colspan: 8 }, T('Predstavitev')), el('th', { colspan: 8 }, T('Predavatelji')), el('th', { colspan: 3 }, T('Stanje predavateljev'))),
        el('tr', {}, [T('Oddelek'), T('Stanje'), T('Opcija'), T('Dan'), T('Ura'), T('Učilnica'), T('Predmet'), T('Profesor'),
          T('Ime Priimek'), T('Oddelek'), T('Predmet to uro'), T('Jaka'), T('Opravičilo'), T('Razrednik'), T('Profesor'), '',
          T('Zagotovo lahko'), T('Verjetno lahko'), T('Status')].map(h => el('th', {}, h)))),
      classes.map(c => { const tb = renderClass(c); bodies.set(c.code, tb); return tb; })),
    el('h2', {}, T('Legenda')),
    legend([['c-green', T('Vse je kul')], ['c-orange', T('1 potrjen predavatelj')], ['c-yellow', T('Bi bilo zelo dobro da si sam urediš dovoljenje')], ['c-lav', T('Profesor ni obveščen (Jaka = 0)')]]),
    legend([['c-green', T('Status: Ni problemov')], ['c-orange', T('Status: Samo en predavatelj …')], ['c-rose', T('Status: Noben predavatelj ni zagotovo')], ['c-red', T('Status: Ni predavateljev')]]));
}
