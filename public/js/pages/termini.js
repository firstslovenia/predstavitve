// Termini — sheet "Profesorji(editstanje)": every class's options (day, hour, room, subject, teacher), chosen option, stanje
import { checkbox, el, input, legend, select, teacherInput, toast, txt } from '../dom.js';
import { api, enc, get, pref, setPref } from '../api.js';
import { loadMeta, meta, optionLabels, optionName, paintColor, stanjeInfo, stanjeLabels, willingText, willingToast } from '../meta.js';
import { P, T } from '../i18n.js';
import { planPanel } from './plan.js';

const COMMENT_HINT = T('Komentar: v jutranjem Discord sporočilu in na Trenutno poteka. Začni z ! in pošlje se na Discord še 10 min pred predstavitvijo.');

export default async function pageTermini(root) {
  const classes = await get('/api/classes');
  const dayOpts = [['', ''], ...meta.days.map(d => [d.id, d.label])];
  const groupHead = Array.from({ length: meta.settings.max_alternatives + 1 }, (_, n) => optionName(n));

  const row = c => {
    const url = `/api/classes/${enc(c.code)}`;
    const stanjeTd = el('td'), optTd = el('td'), optCells = [], inputs = [];
    // Stanje cell in its colour; Izbrana opcija primarna / alternativa / rabimo najdit; chosen option green (bold when potrjeno)
    const paint = () => {
      const st = stanjeInfo(c.stanje);
      optCells.forEach((cells, n) => cells.forEach(td => {
        const on = txt(c.chosen_option) === String(n);
        td.classList.toggle('chosen', on);
        td.classList.toggle('confirmed', on && !!st?.confirmed);
      }));
      paintColor(stanjeTd, st?.color);
      optTd.className = c.chosen_option === null ? 'opt-none' : c.chosen_option === 0 ? 'opt-primary' : 'opt-alt';
    };
    // day + hour set → room, subject and teacher from the class's timetable on v.sync.si
    // note: the presenters taken off / put on by the same change, shown again after the timetable (one toast at a time)
    const fill = async (n, note = '') => {
      toast(T('{code}: berem urnik z v.sync.si …', { code: c.code }));
      let r;
      try { r = await api('POST', `${url}/options/${n}/fill`); } catch { if (note) setTimeout(() => toast(note), 6000); return; }
      Object.assign(c.options[n], r);
      for (const f of ['room', 'subject', 'teacher']) inputs[n][f].value = txt(r[f]);
      toast(`${c.code}: ` + (r.free ? T('oddelek ima to uro prosto') : `${r.subject}${r.room ? T(' v {room}', { room: r.room }) : ''}${r.teacher ? ', ' + r.teacher : ''}`) +
        (r.groups ? T(' — {groups} skupine, učitelja vpiši sam', { groups: r.groups }) : '') +
        (r.addedTeachers.length ? T(' — dodani profesorji: {0}', { 0: r.addedTeachers.join(', ') }) : '') +
        (note ? `\n${note}` : ''));
      if (r.addedTeachers.length) loadMeta();
    };
    const save = async (n, field, value) => {
      const o = c.options[n];
      o[field] = value;
      const r = await api('PUT', `${url}/options/${n}`, { day_id: o.day_id, period: o.period, room: o.room, subject: o.subject, teacher: o.teacher, comment: o.comment });
      const note = willingText(c.code, r.willing);
      delete r.willing;
      Object.assign(o, r);
      if ((field === 'day_id' || field === 'period') && o.day_id !== null && o.period !== null) fill(n, note);
      else if (note) toast(note);
    };

    stanjeTd.append(select(['', ...stanjeLabels()], c.stanje, async v => { await api('PATCH', url, { stanje: v }); c.stanje = v || null; paint(); }));
    optTd.append(select(optionLabels(), c.chosen_option, async v => {
      willingToast(c.code, (await api('PATCH', url, { chosen_option: v })).willing);
      c.chosen_option = v === '' ? null : Number(v); paint();
    }));
    const tr = el('tr', {}, el('th', {}, c.code), stanjeTd, optTd);
    c.options.forEach((o, n) => {
      const f = inputs[n] = {
        room: input(o.room, v => save(n, 'room', v), { class: 'room' }),
        subject: input(o.subject, v => save(n, 'subject', v), { class: 'subj' }),
        teacher: teacherInput(o.teacher, v => save(n, 'teacher', v)),
        comment: input(o.comment, v => {
          f.comment.classList.toggle('alert', /^\s*!/.test(v)); f.comment.title = v.trim() || COMMENT_HINT;
          return save(n, 'comment', v);
        }, { class: 'comment' + (/^\s*!/.test(o.comment || '') ? ' alert' : ''), placeholder: T('komentar'), title: o.comment || COMMENT_HINT }),
      };
      const cells = [
        el('td', {}, select(dayOpts, o.day_id, v => save(n, 'day_id', v))),
        el('td', { class: 'nowrap' }, input(o.period, v => save(n, 'period', v), { class: 'num', type: 'number', min: 0, max: meta.settings.max_periods }),
          el('button', { class: 'mini', title: T('Učilnico, predmet in učitelja preberi iz urnika oddelka na v.sync.si'),
            onclick: () => (o.day_id && o.period !== null && o.period !== undefined ? fill(n) : toast(T('Najprej izberi dan in uro'))) }, '↻')),
        el('td', {}, f.room), el('td', {}, f.subject), el('td', {}, f.teacher), el('td', {}, f.comment),
      ];
      optCells.push(cells); tr.append(...cells);
    });
    paint();
    return tr;
  };

  // Razredne ure (RUR) of all classes from v.sync.si into the first empty options, plus (optionally) the lessons of ticked
  // subjects as extra alternatives: subject menu → preview → write. The report survives the re-render.
  const report = el('div', { class: 'report' }, sessionStorage.getItem('rur.report') || '');
  sessionStorage.removeItem('rur.report');
  const panel = el('div', { class: 'wizard rur-import' });
  const close = () => panel.replaceChildren();
  const some = (a, max = 25) => a.slice(0, max).join(', ') + (a.length > max ? T(' … (še {n})', { n: a.length - max }) : '');
  const reportLines = r => {
    const rurN = r.added.filter(a => a.rur).length, extraN = r.added.length - rurN;
    const lines = [T('✓ Vpisanih {n} razrednih ur v {1} oddelkov', { n: rurN, 1: new Set(r.added.filter(a => a.rur).map(a => a.code)).size }) +
      (r.existing ? T(' ({existing} jih je že bilo v opcijah)', { existing: r.existing }) : '') + '.'];
    if (extraN) lines.push(T('✓ Dodanih {n} ur drugih predmetov kot alternative v {1} oddelkov.', { n: extraN, 1: new Set(r.added.filter(a => !a.rur).map(a => a.code)).size }));
    if (r.raised) lines.push(T('Največ alternativ je zdaj {n}.', { n: r.raised }));
    if (r.full.length) lines.push(T('Ni prazne opcije (povečaj Največ alternativ v Nastavitvah): {0}', { 0: some(r.full) }));
    if (r.tooLate.length) lines.push(T('Po zadnji uri dneva (Največ ur na dan): {0}', { 0: some(r.tooLate) }));
    if (r.noRur.length) lines.push(T('Brez razredne ure na dnevih predstavitev: {0}', { 0: r.noRur.join(', ') }));
    if (r.unknownClasses.length) lines.push(T('Oddelki na v.sync.si, ki jih ni na seznamu: {0}', { 0: r.unknownClasses.join(', ') }));
    if (r.unknownDays.length) lines.push(T('Dnevi brez datuma na v.sync.si: {0}', { 0: r.unknownDays.join(', ') }));
    if (r.addedTeachers?.length) lines.push(T('Dodani profesorji (preimenuj jih v Nastavitvah): {0}', { 0: r.addedTeachers.join(', ') }));
    if (r.willing?.length) lines.push(T('Dodani dijaki, pripravljeni manjkati: {0}', { 0: some(r.willing, 60) }));
    if (r.backup) lines.push(T('Prejšnja baza je shranjena v {backup}', { backup: r.backup }));
    return lines;
  };
  const openImport = async () => {
    toast(T('Berem predmete z v.sync.si …'));
    let r;
    try { r = await get('/api/classes/rur-subjects'); } catch { return; }
    let saved = [];
    try { saved = JSON.parse(pref('rurSubjects', '[]')); } catch { /* old / broken value */ }
    const chosen = new Set(r.subjects.map(s => s.subject).filter(s => saved.includes(s)));
    let filter = '', raise = pref('rurRaise', '1') === '1';
    const list = el('div', { class: 'rur-subjects' }), result = el('div'), count = el('span', { class: 'muted' });
    const remember = () => { setPref('rurSubjects', JSON.stringify([...chosen])); result.replaceChildren(); drawCount(); };
    const drawCount = () => (count.textContent = T('Označenih: {n} od {total}', { n: chosen.size, total: r.subjects.length }));
    const shown = () => r.subjects.filter(s => !filter || `${s.subject} ${s.long}`.toLowerCase().includes(filter));
    const drawList = () => list.replaceChildren(...shown().map(s => el('label', { title: s.long || s.subject },
      checkbox(chosen.has(s.subject), on => { on ? chosen.add(s.subject) : chosen.delete(s.subject); remember(); }),
      el('span', {}, el('b', {}, s.subject), s.long && ` ${s.long}`,
        el('small', { class: 'muted' }, ` · ${P(s.classes, '{n} oddelek|{n} oddelka|{n} oddelki|{n} oddelkov')}, ${P(s.slots, '{n} ura|{n} uri|{n} ure|{n} ur')}`)))));
    const setAll = on => { for (const s of shown()) on ? chosen.add(s.subject) : chosen.delete(s.subject); drawList(); remember(); };
    const body = () => ({ subjects: [...chosen], raise });

    const preview = async () => {
      let p;
      try { p = await api('POST', '/api/classes/import-rur', { ...body(), preview: true }); } catch { return; }
      const byClass = new Map();
      for (const a of p.added) (byClass.get(a.code) || byClass.set(a.code, []).get(a.code)).push(a);
      const extraN = p.added.filter(a => !a.rur).length;
      result.replaceChildren(...[
        el('h4', {}, T('Predogled')),
        el('p', {}, T('Vpisal bi {rur} razrednih ur in {extra} ur drugih predmetov v {classes} oddelkov.', { rur: p.added.length - extraN, extra: extraN, classes: byClass.size }),
          p.existing ? T(' {n} terminov je že v opcijah (preskočim).', { n: p.existing }) : ''),
        p.raised && el('p', {}, T('Največ alternativ bi povečal z {from} na {to}.', { from: meta.settings.max_alternatives, to: p.raised })),
        p.full.length > 0 && el('details', {}, el('summary', { class: 'alert-text' },
          P(p.full.length, '{n} termin ne gre v opcije|{n} termina ne gresta v opcije|{n} termini ne gredo v opcije|{n} terminov ne gre v opcije') + ' — ' +
          (p.need > 10 ? T('rabil bi več kot 10 alternativ (največ, kar gre)') : T('rabil bi {need} alternativ (zdaj {max})', { need: p.need, max: p.max_alternatives }))),
          el('div', { class: 'report' }, p.full.join('\n'))),
        p.tooLate.length > 0 && el('p', {}, T('Po zadnji uri dneva (Največ ur na dan): {0}', { 0: some(p.tooLate) })),
        p.unknownDays.length > 0 && el('p', {}, T('Dnevi brez datuma na v.sync.si: {0}', { 0: p.unknownDays.join(', ') })),
        byClass.size > 0 && el('table', { class: 'rur-preview' },
          el('thead', {}, el('tr', {}, [T('Oddelek'), T('Novih'), T('Nove opcije')].map(h => el('th', {}, h)))),
          el('tbody', {}, [...byClass].map(([code, rows]) => el('tr', {},
            el('th', {}, code), el('td', { class: 'num' }, rows.length),
            el('td', {}, rows.map(a => el('span', { class: 'rur-slot' + (a.rur ? ' rur' : ''),
              title: [a.room, a.teacher || a.apiTeacher].filter(Boolean).join(', ') },
              `${optionName(a.option_no)}: ${a.day} ${a.period}. ${a.subject}`))))))),
        el('div', { class: 'wizard-nav' },
          el('button', { class: 'primary', disabled: !p.added.length, onclick: () => write(p) }, T('Vnesi v opcije')),
          el('button', { onclick: close }, T('Prekliči')))].filter(Boolean));
    };
    const write = async p => {
      if (!confirm(P(p.added.length, 'V prazne opcije vpišem {n} termin.|V prazne opcije vpišem {n} termina.|V prazne opcije vpišem {n} termine.|V prazne opcije vpišem {n} terminov.') +
        ' ' + T('Izpolnjenih opcij ne spreminjam.\nTrenutna baza se prej shrani v data/backups/.'))) return;
      let w;
      try { w = await api('POST', '/api/classes/import-rur', body()); } catch { return; }
      sessionStorage.setItem('rur.report', reportLines(w).join('\n'));
      if (w.addedTeachers.length || w.raised) await loadMeta();
      pageTermini(root);
    };

    drawList(); drawCount();
    panel.replaceChildren(...[
      el('h3', {}, T('Uvoz razrednih ur (RUR) z v.sync.si')),
      el('p', {}, T('Razredne ure se vpišejo v prve prazne opcije (primarna, nato alternative). ') +
        T('Označi še predmete, pri katerih se lahko gre predstavljat: njihove ure na dnevih predstavitev se dodajo kot dodatne alternative (za razrednimi urami, po vrsti). ') +
        T('Izpolnjenih opcij ne spreminjam. Izbira predmetov se zapomni v tem brskalniku.')),
      r.unknownDays.length > 0 && el('p', {}, T('Dnevi brez datuma na v.sync.si: {0}', { 0: r.unknownDays.join(', ') })),
      el('div', { class: 'controls' },
        el('label', {}, T('Išči predmet'), el('input', { type: 'search', oninput: e => { filter = e.target.value.trim().toLowerCase(); drawList(); } })),
        el('button', { onclick: () => setAll(true) }, T('Označi vse (prikazane)')),
        el('button', { onclick: () => setAll(false) }, T('Počisti (prikazane)')),
        count),
      r.subjects.length ? list : el('p', {}, T('Na dnevih predstavitev ni drugih predmetov.')),
      el('label', { class: 'rur-raise' }, checkbox(raise, on => { raise = on; setPref('rurRaise', on ? '1' : '0'); result.replaceChildren(); }),
        ' ' + T('Po potrebi povečaj Največ alternativ (zdaj {n}, največ 10)', { n: meta.settings.max_alternatives })),
      el('div', { class: 'wizard-nav' },
        el('button', { class: 'primary', onclick: preview }, T('Predogled')),
        el('button', { onclick: close }, T('Prekliči'))),
      result].filter(Boolean));
    panel.scrollIntoView({ block: 'nearest' });
  };

  const plan = planPanel(() => pageTermini(root));
  root.replaceChildren(
    el('h2', {}, T('Termini po oddelkih')),
    el('p', {}, T('Oddelke dodajaš in brišeš v '), el('a', { href: '#nastavitve' }, T('Nastavitvah')), T('; tam nastaviš tudi število alternativ, ure in barve stanj. ') +
      T('Ko izbereš dan in uro, se učilnica, predmet in učitelj izpolnijo iz urnika oddelka na v.sync.si (↻ jih prebere znova). ') +
      T('Komentar izbrane opcije je v jutranjem Discord sporočilu in na Trenutno poteka; če se začne z ! (rdeč), se na Discord pošlje še 10 minut pred predstavitvijo.')),
    el('div', { class: 'controls' }, el('button', { onclick: openImport,
      title: T('Razredne ure vseh oddelkov (in ure izbranih predmetov) na dnevih predstavitev vpiše v prve prazne opcije') }, T('Vnesi razredne ure (RUR) z v.sync.si')), plan.toggle),
    plan.box,
    report, panel,
    el('table', {},
      el('thead', {},
        el('tr', {}, el('th', { rowspan: 2 }, T('Oddelek')), el('th', { rowspan: 2 }, T('Stanje')), el('th', { rowspan: 2 }, T('Izbrana opcija')),
          groupHead.map(h => el('th', { colspan: 6 }, h))),
        el('tr', {}, groupHead.map(() => [T('Dan'), T('Ura'), T('Učilnica'), T('Predmet to uro'), T('Učitelj'), T('Komentar')].map(h => el('th', {}, h))))),
      el('tbody', {}, classes.map(row))),
    legend([['chosen', T('Izbrana opcija (ta termin velja)')], ['chosen confirmed', T('Izbrana opcija, stanje je potrjeno (krepko)')],
      ['opt-primary', T('Izbrana: primarna opcija')], ['opt-alt', T('Izbrana: alternativa')], ['opt-none', T('Rabimo najdit alternativo')]]));
}
