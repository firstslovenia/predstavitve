// Termini — sheet "Profesorji(editstanje)": every class's options (day, hour, room, subject, teacher), chosen option, stanje
import { el, input, legend, select, teacherInput, toast, txt } from '../dom.js';
import { api, enc, get } from '../api.js';
import { loadMeta, meta, optionLabels, optionName, paintColor, stanjeInfo, stanjeLabels, willingText, willingToast } from '../meta.js';

const COMMENT_HINT = 'Komentar: v jutranjem Discord sporočilu in na Trenutno poteka. Začni z ! in pošlje se na Discord še 10 min pred predstavitvijo.';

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
      toast(`${c.code}: berem urnik z v.sync.si …`);
      let r;
      try { r = await api('POST', `${url}/options/${n}/fill`); } catch { if (note) setTimeout(() => toast(note), 6000); return; }
      Object.assign(c.options[n], r);
      for (const f of ['room', 'subject', 'teacher']) inputs[n][f].value = txt(r[f]);
      toast(`${c.code}: ` + (r.free ? 'oddelek ima to uro prosto' : `${r.subject}${r.room ? ' v ' + r.room : ''}${r.teacher ? ', ' + r.teacher : ''}`) +
        (r.groups ? ` — ${r.groups} skupine, učitelja vpiši sam` : '') +
        (r.addedTeachers.length ? ` — dodani profesorji: ${r.addedTeachers.join(', ')}` : '') +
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
        }, { class: 'comment' + (/^\s*!/.test(o.comment || '') ? ' alert' : ''), placeholder: 'komentar', title: o.comment || COMMENT_HINT }),
      };
      const cells = [
        el('td', {}, select(dayOpts, o.day_id, v => save(n, 'day_id', v))),
        el('td', { class: 'nowrap' }, input(o.period, v => save(n, 'period', v), { class: 'num', type: 'number', min: 0, max: meta.settings.max_periods }),
          el('button', { class: 'mini', title: 'Učilnico, predmet in učitelja preberi iz urnika oddelka na v.sync.si',
            onclick: () => (o.day_id && o.period !== null && o.period !== undefined ? fill(n) : toast('Najprej izberi dan in uro')) }, '↻')),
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
    if (!confirm('Za vsak oddelek poiščem razredne ure (RUR) na dnevih predstavitev in jih vpišem v prve prazne opcije ' +
      '(primarna, nato alternative). Izpolnjenih opcij ne spreminjam.\nTrenutna baza se prej shrani v data/backups/.')) return;
    toast('Berem razredne ure z v.sync.si …');
    let r;
    try { r = await api('POST', '/api/classes/import-rur'); } catch { return; }
    const lines = [`✓ Vpisanih ${r.added.length} razrednih ur v ${new Set(r.added.map(a => a.code)).size} oddelkov` +
      (r.existing ? ` (${r.existing} jih je že bilo v opcijah)` : '') + '.'];
    if (r.full.length) lines.push(`Ni prazne opcije (povečaj Največ alternativ v Nastavitvah): ${r.full.join(', ')}`);
    if (r.tooLate.length) lines.push(`Po zadnji uri dneva (Največ ur na dan): ${r.tooLate.join(', ')}`);
    if (r.noRur.length) lines.push(`Brez razredne ure na dnevih predstavitev: ${r.noRur.join(', ')}`);
    if (r.unknownClasses.length) lines.push(`Oddelki na v.sync.si, ki jih ni na seznamu: ${r.unknownClasses.join(', ')}`);
    if (r.unknownDays.length) lines.push(`Dnevi brez datuma na v.sync.si: ${r.unknownDays.join(', ')}`);
    if (r.addedTeachers.length) lines.push(`Dodani profesorji (preimenuj jih v Nastavitvah): ${r.addedTeachers.join(', ')}`);
    if (r.willing.length) lines.push(`Dodani dijaki, pripravljeni manjkati: ${r.willing.join(', ')}`);
    lines.push(`Prejšnja baza je shranjena v ${r.backup}`);
    sessionStorage.setItem('rur.report', lines.join('\n'));
    if (r.addedTeachers.length) await loadMeta();
    pageTermini(root);
  };

  root.replaceChildren(
    el('h2', {}, 'Termini po oddelkih'),
    el('p', {}, 'Oddelke dodajaš in brišeš v ', el('a', { href: '#nastavitve' }, 'Nastavitvah'), '; tam nastaviš tudi število alternativ, ure in barve stanj. ' +
      'Ko izbereš dan in uro, se učilnica, predmet in učitelj izpolnijo iz urnika oddelka na v.sync.si (↻ jih prebere znova). ' +
      'Komentar izbrane opcije je v jutranjem Discord sporočilu in na Trenutno poteka; če se začne z ! (rdeč), se na Discord pošlje še 10 minut pred predstavitvijo.'),
    el('div', { class: 'controls' }, el('button', { onclick: importRur,
      title: 'Razredne ure vseh oddelkov na dnevih predstavitev vpiše v prve prazne opcije' }, 'Vnesi razredne ure (RUR) z v.sync.si')),
    report,
    el('table', {},
      el('thead', {},
        el('tr', {}, el('th', { rowspan: 2 }, 'Oddelek'), el('th', { rowspan: 2 }, 'Stanje'), el('th', { rowspan: 2 }, 'Izbrana opcija'),
          groupHead.map(h => el('th', { colspan: 6 }, h))),
        el('tr', {}, groupHead.map(() => ['Dan', 'Ura', 'Učilnica', 'Predmet to uro', 'Učitelj', 'Komentar'].map(h => el('th', {}, h))))),
      el('tbody', {}, classes.map(row))),
    legend([['chosen', 'Izbrana opcija (ta termin velja)'], ['chosen confirmed', 'Izbrana opcija, stanje je potrjeno (krepko)'],
      ['opt-primary', 'Izbrana: primarna opcija'], ['opt-alt', 'Izbrana: alternativa'], ['opt-none', 'Rabimo najdit alternativo']]));
}
