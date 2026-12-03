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

  // Trenutni termin: where it is, who presents and with which teacher
  const nowBlock = [el('h2', {}, 'Trenutno poteka'),
    current.length
      ? el('table', {}, el('thead', {}, el('tr', {}, ['Učilnica', 'Predavatelji', 'Učitelj', 'Oddelek', 'Predmet', 'Termin', 'Stanje'].map(h => el('th', {}, h)))),
          el('tbody', {}, current.map(r => {
            const stanje = el('td', {}, txt(r.stanje));
            paintColor(stanje, stanjeInfo(r.stanje)?.color);
            return el('tr', {}, el('th', {}, txt(r.room)), el('td', {}, r.presenters || el('small', { class: 'status' }, 'brez predavateljev')),
              el('td', {}, txt(r.teacher)), el('td', {}, r.code), el('td', {}, txt(r.subject)), el('td', {}, when(r)), stanje);
          })))
      : el('p', {}, 'Trenutno ne poteka nobena predstavitev.')];

  root.replaceChildren(
    ...nowBlock,
    el('h2', {}, `Minili termini (${open.length})`),
    el('p', {}, 'Predstavitve, katerih izbrani termin je že minil (po koncu ure — čase ur nastaviš v ',
      el('a', { href: '#nastavitve' }, 'Nastavitvah'), '). Ko je predstavitev opravljena, klikni Opravljeno.'),
    ...(hasDone ? [] : [el('p', { class: 'c-peach' }, 'Nobeno stanje ni označeno kot "Opravljeno" — označi ga v Nastavitvah → Stanja.')]),
    el('table', {}, head(''),
      el('tbody', {}, open.length ? open.map(r => el('tr', {}, cells(r), el('td', {}, doneButton(r))))
        : el('tr', {}, el('td', { colspan: 8 }, 'Ni minulih terminov, ki čakajo na potrditev.')))),
    ...(done.length ? [el('h2', {}, `Opravljeni (${done.length})`), el('table', {}, head(), el('tbody', {}, done.map(r => el('tr', {}, cells(r)))))] : []));
}
