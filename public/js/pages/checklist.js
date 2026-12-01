// Checklist profesorjev: who to write to, in three categories, with a tick per teacher (saved in the round's database)
import { checkbox, el, keepFocus, select, toast, txt } from '../dom.js';
import { api, enc, get, pref, setPref } from '../api.js';

// key, label, the page that holds the e-mail's table (prefs set before opening it), how an item is described
const CATEGORIES = [
  { key: 'predstavitve', email: 'predstavitev', label: 'Profesorji, pri katerih bodo predstavitve',
    hint: 'Profesorji, v katerih urah bodo predstavitve (izbrana opcija na Termini).',
    page: 'Urnik profesorja', open: t => { setPref('prof.teacher', t); return '#profesor'; },
    item: i => `${i.class_code}: ${when(i)}${i.subject ? `, ${i.subject}` : ''}` },
  { key: 'razredniki', email: 'razrednik', label: 'Razredniki dijakov, ki predstavljajo',
    hint: 'Razredniki dijakov, ki predstavljajo (dijaki s prosto uro ne potrebujejo opravičila, zato niso šteti).',
    page: 'Opravičevanje', open: t => { setPref('opr.who', 'Razrednik'); setPref('opr.teacher', t); return '#opravicevanje'; },
    item: i => `${i.student}${i.student_class ? ` (${i.student_class})` : ''}: ${when(i)}${i.subject ? `, ${i.subject}` : ''} → predstavlja v ${i.class_code}` },
  { key: 'ure', email: 'profesor', label: 'Profesorji, pri katerih imajo dijaki takrat uro',
    hint: 'Profesorji, pri katerih imajo dijaki uro ob času, ko predstavljajo (iz urnikov na strani Dijaki).',
    page: 'Opravičevanje', open: t => { setPref('opr.who', 'Profesor'); setPref('opr.teacher', t); return '#opravicevanje'; },
    item: i => `${i.student}${i.student_class ? ` (${i.student_class})` : ''}: ${when(i)}${i.subject ? `, ${i.subject}` : ''} → predstavlja v ${i.class_code}` },
];
const when = i => `${txt(i.day_label)}, ${txt(i.period)}. ura`;

// Plain text to the clipboard (falls back to a hidden textarea + execCommand outside a secure context)
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fallback below */ }
  const ta = el('textarea', { style: 'position:fixed;opacity:0' });
  ta.value = text;
  document.body.append(ta); ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove();
  return ok;
}

export default async function pageChecklist(root) {
  const data = await get('/api/checklist');
  const s = {
    cat: CATEGORIES.some(c => c.key === pref('check.cat')) ? pref('check.cat') : 'predstavitve',
    sep: pref('check.sep', 'nl'), which: pref('check.which', 'open'), hide: pref('check.hide', '0') === '1',
  };
  const save = () => { setPref('check.cat', s.cat); setPref('check.sep', s.sep); setPref('check.which', s.which); setPref('check.hide', s.hide ? '1' : '0'); };
  const choice = el('div', { class: 'check-cats' }), out = el('div');
  const count = list => `${list.filter(t => t.checked).length} / ${list.length}`;

  const render = () => keepFocus(async () => {
    save();
    const cat = CATEGORIES.find(c => c.key === s.cat), list = data[cat.key];
    choice.replaceChildren(...CATEGORIES.map(c => el('label', { class: 'check-cat' + (c.key === s.cat ? ' active' : '') },
      el('input', { type: 'radio', name: 'check-cat', value: c.key, checked: c.key === s.cat, onchange: () => { s.cat = c.key; render(); } }),
      c.label, el('span', { class: 'check-count', title: 'odkljukanih / vseh' }, count(data[c.key])))));

    const names = () => list.filter(t => s.which === 'all' || !t.checked).map(t => t.teacher);
    const shown = list.filter(t => !s.hide || !t.checked);
    const tools = el('div', { class: 'table-tools' },
      el('button', { type: 'button', disabled: !list.length, title: 'Kopira imena profesorjev (za polje Za / Prejemniki ali preglednico)',
        onclick: async () => {
          const n = names();
          if (!n.length) { toast('Ni imen za kopiranje — vsi so odkljukani.'); return; }
          const ok = await copyText(n.join(s.sep === 'comma' ? ', ' : '\n'));
          toast(ok ? `Kopiranih imen: ${n.length}` : 'Kopiranje ni uspelo.', !ok);
        } }, 'Kopiraj imena'),
      el('label', { class: 'inline' }, 'Kateri', select([['open', 'neodkljukani'], ['all', 'vsi']], s.which, v => { s.which = v; render(); })),
      el('label', { class: 'inline' }, 'Ločilo', select([['nl', 'nova vrstica'], ['comma', 'vejica']], s.sep, v => { s.sep = v; render(); })),
      el('label', { class: 'inline' }, checkbox(s.hide, v => { s.hide = v; render(); }, { 'data-key': 'check-hide' }), 'Skrij odkljukane'),
      el('button', { type: 'button', disabled: !list.some(t => t.checked), title: 'Odkljuka vse profesorje te kategorije',
        onclick: async () => {
          if (!confirm(`Odstranim vse kljukice v kategoriji "${cat.label}"?`)) return;
          await api('DELETE', `/api/checklist/${cat.key}`);
          list.forEach(t => (t.checked = false));
          render();
        } }, 'Ponastavi kljukice'));

    const row = t => el('tr', { class: t.checked ? 'checked' : '' },
      el('td', { class: 'center' }, checkbox(t.checked, async v => {
        try { await api('PUT', `/api/checklist/${cat.key}/${enc(t.teacher)}`, { checked: v }); t.checked = v; } catch { /* toast shown */ }
        render();
      }, { 'data-key': `check-${cat.key}-${t.teacher}`, title: 'Odkljukaj, ko je profesor obveščen' })),
      el('td', { class: 'nowrap teacher' }, t.teacher),
      el('td', { class: 'check-items' }, t.items.map(i => el('div', {}, cat.item(i)))),
      el('td', { class: 'nowrap' }, el('a', { href: '#', title: `Odpri ${cat.page} za tega profesorja (tabela za email)`,
        onclick: e => { e.preventDefault(); location.hash = cat.open(t.teacher); } }, cat.page),
        ' · ', el('a', { href: '#emaili', title: 'Email za tega profesorja (predloga s tabelo)',
          onclick: () => { setPref('email.kind', cat.email); setPref(`email.teacher.${cat.email}`, t.teacher); } }, 'Email')));

    out.replaceChildren(
      el('p', { class: 'check-hint' }, cat.hint),
      tools,
      el('table', { class: 'checklist' },
        el('thead', {}, el('tr', {}, el('th', { title: 'Obveščen' }, '✓'), el('th', {}, 'Profesor'), el('th', {}, 'Zakaj'), el('th', {}, 'Tabela za email'))),
        el('tbody', {}, shown.length ? shown.map(row) : el('tr', {}, el('td', { colspan: 4 },
          list.length ? 'Vsi profesorji so odkljukani.' : 'Ni profesorjev v tej kategoriji (ni predstavitev z izbranim terminom ali urnikov dijakov).')))),
      el('p', {}, el('small', {}, 'Kljukice se shranijo v bazo te runde (vidne v vseh brskalnikih); nova runda začne s praznim checklistom.')));
  });

  root.replaceChildren(el('h2', {}, 'Checklist profesorjev'), choice, out);
  render();
}
