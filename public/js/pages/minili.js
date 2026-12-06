// Minili termini — presentations whose chosen slot has ended, with an Opravljeno button
import { el, toast, txt } from '../dom.js';
import { api, enc, get } from '../api.js';
import { loadMeta, meta, paintColor, stanjeInfo } from '../meta.js';

export default async function pageMinili(root) {
  const [rows, current] = await Promise.all([get('/api/passed'), get('/api/current')]);
  const open = rows.filter(r => !r.done), done = rows.filter(r => r.done);
  const hasDone = meta.stanja.some(s => s.done);
  const when = r => `${r.day_label}, ${r.period}. ura` + (r.start_time ? ` (${r.start_time}–${r.end_time})` : '');
  const head = (...extra) => el('thead', {}, el('tr', {}, ['Oddelek', 'Termin', 'Učilnica', 'Predmet', 'Učitelj', 'Predavatelji', 'Stanje', ...extra].map(h => el('th', {}, h))));
  const cells = r => {
    const stanje = el('td', {}, txt(r.stanje));
    paintColor(stanje, stanjeInfo(r.stanje)?.color);
    return [el('th', {}, r.code), el('td', {}, when(r)), el('td', {}, txt(r.room)), el('td', {}, txt(r.subject)), el('td', {}, txt(r.teacher)),
      el('td', {}, r.presenters || el('small', { class: 'status' }, 'brez predavateljev')), stanje];
  };
  const doneButton = r => el('button', { disabled: !hasDone, onclick: async () => {
    toast(`${r.code}: ${(await api('POST', `/api/classes/${enc(r.code)}/done`)).stanje}`);
    await loadMeta(); pageMinili(root);
  } }, '✓ Opravljeno');

  // Trenutni termin as big cards: 1 učilnica, 2 profesor, 3 predmet on top, 4 predavatelji below (class, slot, stanje small)
  const field = (cls, label, value) => el('div', { class: 'now-' + cls }, el('small', {}, label), el('div', {}, value));
  const nowBlock = [el('h2', {}, 'Trenutno poteka'),
    el('p', {}, 'Predstavitve, ki potekajo zdaj ali se začnejo v naslednjih 10 minutah.'),
    current.length
      ? el('div', { class: 'now-cards' }, current.map(r => {
          const stanje = el('span', { class: 'now-stanje' }, txt(r.stanje));
          paintColor(stanje, stanjeInfo(r.stanje)?.color);
          return el('div', { class: 'now-card' + (r.starts_in ? ' now-soon' : '') },
            ...(r.starts_in ? [el('div', { class: 'now-starts' }, `Začne se čez ${r.starts_in} min (ob ${r.start_time})`)] : []),
            el('div', { class: 'now-top' },
              field('room', 'Učilnica', txt(r.room)), field('teacher', 'Profesor', txt(r.teacher)), field('subject', 'Predmet', txt(r.subject))),
            field('presenters', 'Predavatelji', r.presenters || el('span', { class: 'status' }, 'brez predavateljev')),
            ...(r.comment ? [el('div', { class: 'now-comment' + (/^\s*!/.test(r.comment) ? ' alert' : '') },
              /^\s*!/.test(r.comment) ? '❗ ' : '💬 ', r.comment.trim().replace(/^!\s*/, ''))] : []),
            el('div', { class: 'now-foot' }, `${r.code} · ${when(r)} `, r.stanje ? stanje : ''));
        }))
      : el('p', {}, 'Trenutno ne poteka nobena predstavitev.')];

  root.replaceChildren(
    ...nowBlock,
    el('h2', {}, `Minili termini (${open.length})`),
    el('p', {}, 'Predstavitve, katerih izbrani termin je že minil (po koncu ure — čase ur nastaviš v ',
      el('a', { href: '#nastavitve/cas' }, 'Nastavitvah'), '). Ko je predstavitev opravljena, klikni Opravljeno.'),
    ...(hasDone ? [] : [el('p', { class: 'c-peach' }, 'Nobeno stanje ni označeno kot "Opravljeno" — označi ga v Nastavitvah → Stanja.')]),
    el('table', {}, head(''),
      el('tbody', {}, open.length ? open.map(r => el('tr', {}, cells(r), el('td', {}, doneButton(r))))
        : el('tr', {}, el('td', { colspan: 8 }, 'Ni minulih terminov, ki čakajo na potrditev.')))),
    ...(done.length ? [el('h2', {}, `Opravljeni (${done.length})`), el('table', {}, head(), el('tbody', {}, done.map(r => el('tr', {}, cells(r)))))] : []));
}
