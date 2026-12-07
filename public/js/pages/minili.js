// Minili termini — presentations whose chosen slot has ended, with an Opravljeno button
import { el, toast, txt } from '../dom.js';
import { api, enc, get } from '../api.js';
import { loadMeta, meta, paintColor, stanjeInfo } from '../meta.js';
import { T } from '../i18n.js';

export default async function pageMinili(root) {
  const [rows, current] = await Promise.all([get('/api/passed'), get('/api/current')]);
  const open = rows.filter(r => !r.done), done = rows.filter(r => r.done);
  const hasDone = meta.stanja.some(s => s.done);
  const when = r => T('{day_label}, {period}. ura', { day_label: r.day_label, period: r.period }) + (r.start_time ? ` (${r.start_time}–${r.end_time})` : '');
  const head = (...extra) => el('thead', {}, el('tr', {}, [T('Oddelek'), T('Termin'), T('Učilnica'), T('Predmet'), T('Učitelj'), T('Predavatelji'), T('Stanje'), ...extra].map(h => el('th', {}, h))));
  const cells = r => {
    const stanje = el('td', {}, txt(r.stanje));
    paintColor(stanje, stanjeInfo(r.stanje)?.color);
    return [el('th', {}, r.code), el('td', {}, when(r)), el('td', {}, txt(r.room)), el('td', {}, txt(r.subject)), el('td', {}, txt(r.teacher)),
      el('td', {}, r.presenters || el('small', { class: 'status' }, T('brez predavateljev'))), stanje];
  };
  const doneButton = r => el('button', { disabled: !hasDone, onclick: async () => {
    toast(`${r.code}: ${(await api('POST', `/api/classes/${enc(r.code)}/done`)).stanje}`);
    await loadMeta(); pageMinili(root);
  } }, T('✓ Opravljeno'));

  // Trenutni termin as big cards: 1 učilnica, 2 profesor, 3 predmet on top, 4 predavatelji below (class, slot, stanje small)
  const field = (cls, label, value) => el('div', { class: 'now-' + cls }, el('small', {}, label), el('div', {}, value));
  const nowBlock = [el('h2', {}, T('Trenutno poteka')),
    el('p', {}, T('Predstavitve, ki potekajo zdaj ali se začnejo v naslednjih 10 minutah.')),
    current.length
      ? el('div', { class: 'now-cards' }, current.map(r => {
          const stanje = el('span', { class: 'now-stanje' }, txt(r.stanje));
          paintColor(stanje, stanjeInfo(r.stanje)?.color);
          return el('div', { class: 'now-card' + (r.starts_in ? ' now-soon' : '') },
            ...(r.starts_in ? [el('div', { class: 'now-starts' }, T('Začne se čez {starts_in} min (ob {start_time})', { starts_in: r.starts_in, start_time: r.start_time }))] : []),
            el('div', { class: 'now-top' },
              field('room', T('Učilnica'), txt(r.room)), field('teacher', T('Profesor'), txt(r.teacher)), field('subject', T('Predmet'), txt(r.subject))),
            field('presenters', T('Predavatelji'), r.presenters || el('span', { class: 'status' }, T('brez predavateljev'))),
            ...(r.comment ? [el('div', { class: 'now-comment' + (/^\s*!/.test(r.comment) ? ' alert' : '') },
              /^\s*!/.test(r.comment) ? '❗ ' : '💬 ', r.comment.trim().replace(/^!\s*/, ''))] : []),
            el('div', { class: 'now-foot' }, `${r.code} · ${when(r)} `, r.stanje ? stanje : ''));
        }))
      : el('p', {}, T('Trenutno ne poteka nobena predstavitev.'))];

  root.replaceChildren(
    ...nowBlock,
    el('h2', {}, T('Minili termini ({n})', { n: open.length })),
    el('p', {}, T('Predstavitve, katerih izbrani termin je že minil (po koncu ure — čase ur nastaviš v '),
      el('a', { href: '#nastavitve/cas' }, T('Nastavitvah')), T('). Ko je predstavitev opravljena, klikni Opravljeno.')),
    ...(hasDone ? [] : [el('p', { class: 'c-peach' }, T('Nobeno stanje ni označeno kot "Opravljeno" — označi ga v Nastavitvah → Stanja.'))]),
    el('table', {}, head(''),
      el('tbody', {}, open.length ? open.map(r => el('tr', {}, cells(r), el('td', {}, doneButton(r))))
        : el('tr', {}, el('td', { colspan: 8 }, T('Ni minulih terminov, ki čakajo na potrditev.'))))),
    ...(done.length ? [el('h2', {}, T('Opravljeni ({n})', { n: done.length })), el('table', {}, head(), el('tbody', {}, done.map(r => el('tr', {}, cells(r)))))] : []));
}
