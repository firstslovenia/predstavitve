// Termini — sheet "Profesorji(editstanje)": every class's options (day, hour, room, subject, teacher), chosen option, stanje
import { el, input, legend, select, teacherInput, toast, txt } from '../dom.js';
import { api, enc, get } from '../api.js';
import { loadMeta, meta, optionLabels, optionName, paintColor, stanjeInfo, stanjeLabels, willingText, willingToast } from '../meta.js';
import { T } from '../i18n.js';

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

  // Razredne ure (RUR) of all classes from v.sync.si into the first empty options; the report survives the re-render
  const report = el('div', { class: 'report' }, sessionStorage.getItem('rur.report') || '');
  sessionStorage.removeItem('rur.report');
  const importRur = async () => {
    if (!confirm(T('Za vsak oddelek poiščem razredne ure (RUR) na dnevih predstavitev in jih vpišem v prve prazne opcije ') +
      T('(primarna, nato alternative). Izpolnjenih opcij ne spreminjam.\nTrenutna baza se prej shrani v data/backups/.'))) return;
    toast(T('Berem razredne ure z v.sync.si …'));
    let r;
    try { r = await api('POST', '/api/classes/import-rur'); } catch { return; }
    const lines = [T('✓ Vpisanih {n} razrednih ur v {1} oddelkov', { n: r.added.length, 1: new Set(r.added.map(a => a.code)).size }) +
      (r.existing ? T(' ({existing} jih je že bilo v opcijah)', { existing: r.existing }) : '') + '.'];
    if (r.full.length) lines.push(T('Ni prazne opcije (povečaj Največ alternativ v Nastavitvah): {0}', { 0: r.full.join(', ') }));
    if (r.tooLate.length) lines.push(T('Po zadnji uri dneva (Največ ur na dan): {0}', { 0: r.tooLate.join(', ') }));
    if (r.noRur.length) lines.push(T('Brez razredne ure na dnevih predstavitev: {0}', { 0: r.noRur.join(', ') }));
    if (r.unknownClasses.length) lines.push(T('Oddelki na v.sync.si, ki jih ni na seznamu: {0}', { 0: r.unknownClasses.join(', ') }));
    if (r.unknownDays.length) lines.push(T('Dnevi brez datuma na v.sync.si: {0}', { 0: r.unknownDays.join(', ') }));
    if (r.addedTeachers.length) lines.push(T('Dodani profesorji (preimenuj jih v Nastavitvah): {0}', { 0: r.addedTeachers.join(', ') }));
    if (r.willing.length) lines.push(T('Dodani dijaki, pripravljeni manjkati: {0}', { 0: r.willing.join(', ') }));
    lines.push(T('Prejšnja baza je shranjena v {backup}', { backup: r.backup }));
    sessionStorage.setItem('rur.report', lines.join('\n'));
    if (r.addedTeachers.length) await loadMeta();
    pageTermini(root);
  };

  root.replaceChildren(
    el('h2', {}, T('Termini po oddelkih')),
    el('p', {}, T('Oddelke dodajaš in brišeš v '), el('a', { href: '#nastavitve' }, T('Nastavitvah')), T('; tam nastaviš tudi število alternativ, ure in barve stanj. ') +
      T('Ko izbereš dan in uro, se učilnica, predmet in učitelj izpolnijo iz urnika oddelka na v.sync.si (↻ jih prebere znova). ') +
      T('Komentar izbrane opcije je v jutranjem Discord sporočilu in na Trenutno poteka; če se začne z ! (rdeč), se na Discord pošlje še 10 minut pred predstavitvijo.')),
    el('div', { class: 'controls' }, el('button', { onclick: importRur,
      title: T('Razredne ure vseh oddelkov na dnevih predstavitev vpiše v prve prazne opcije') }, T('Vnesi razredne ure (RUR) z v.sync.si'))),
    report,
    el('table', {},
      el('thead', {},
        el('tr', {}, el('th', { rowspan: 2 }, T('Oddelek')), el('th', { rowspan: 2 }, T('Stanje')), el('th', { rowspan: 2 }, T('Izbrana opcija')),
          groupHead.map(h => el('th', { colspan: 6 }, h))),
        el('tr', {}, groupHead.map(() => [T('Dan'), T('Ura'), T('Učilnica'), T('Predmet to uro'), T('Učitelj'), T('Komentar')].map(h => el('th', {}, h))))),
      el('tbody', {}, classes.map(row))),
    legend([['chosen', T('Izbrana opcija (ta termin velja)')], ['chosen confirmed', T('Izbrana opcija, stanje je potrjeno (krepko)')],
      ['opt-primary', T('Izbrana: primarna opcija')], ['opt-alt', T('Izbrana: alternativa')], ['opt-none', T('Rabimo najdit alternativo')]]));
}
