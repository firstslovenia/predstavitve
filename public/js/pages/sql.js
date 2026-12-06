// SQL (admins only): any SQL on the current round's database (POST /api/sql), with the tables / views and their columns.
// A statement that changes the database asks first; the server then saves a backup and runs it.
import { el, hideableTable } from '../dom.js';
import { get, pref, request, setPref } from '../api.js';
import { loadMeta, meta } from '../meta.js';

const EXAMPLES = [
  ['Predstavitve', 'SELECT * FROM v_class ORDER BY code'],
  ['Predavatelji', 'SELECT * FROM v_presenter ORDER BY class_code'],
  ['Termini', 'SELECT * FROM v_class_slot'],
  ['Število dijakov po oddelku', 'SELECT student_class AS oddelek, COUNT(*) AS dijakov\nFROM student\nGROUP BY student_class\nORDER BY student_class'],
];

const vrstic = n => (n % 100 === 1 ? 'vrstica' : n % 100 === 2 ? 'vrstici' : [3, 4].includes(n % 100) ? 'vrstice' : 'vrstic');
const cell = v => (v === null ? el('td', { class: 'sql-null', 'data-copy': '' }, 'NULL') : el('td', {}, String(v)));

export default async function pageSql(root) {
  if (!meta.admin) {
    root.replaceChildren(el('h2', {}, 'SQL'), el('p', {}, `SQL konzola je samo za admine${meta.user ? ` (prijavljen si kot ${meta.user})` : ''}.`));
    return;
  }
  const schema = await get('/api/sql/schema').catch(() => []);
  const area = el('textarea', { class: 'sql-input', spellcheck: 'false', rows: 8, placeholder: 'SELECT * FROM v_class' });
  area.value = pref('sql', '');
  const out = el('div', { class: 'sql-out' });

  const insert = s => {
    const { selectionStart: a, selectionEnd: b, value } = area;
    area.value = value.slice(0, a) + s + value.slice(b);
    area.focus(); area.selectionStart = area.selectionEnd = a + s.length;
  };

  const post = body => request('/api/sql', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  async function run() {
    const sql = area.value;
    setPref('sql', sql);
    out.replaceChildren(el('p', {}, 'Poganjam…'));
    try {
      let res = await post({ sql });
      let data = await res.json().catch(() => ({}));
      if (res.status === 409 && data.confirm) {
        if (!confirm(`${data.error}\n\nIzvedem ga na bazi runde "${meta.round.name}"? Prej se shrani kopija baze v data/backups/.\n\n${sql.trim().slice(0, 500)}`)) {
          out.replaceChildren(el('p', {}, 'Preklicano, baza ni spremenjena.')); return;
        }
        out.replaceChildren(el('p', {}, 'Shranjujem kopijo in izvajam…'));
        res = await post({ sql, confirmed: true });
        data = await res.json().catch(() => ({}));
      }
      if (!res.ok) { out.replaceChildren(el('pre', { class: 'sql-error' }, data.error || `Napaka ${res.status}`)); return; }
      const info = data.write
        ? el('p', { class: 'sql-info sql-write' }, `Baza spremenjena${data.changes != null ? ` · ${data.changes} ${vrstic(data.changes)}` : ''} · ${data.ms} ms · kopija prej: ${data.backup}`)
        : el('p', { class: 'sql-info' }, `${data.rows.length}${data.truncated ? '+' : ''} ${vrstic(data.rows.length)} · ${data.ms} ms`,
          data.truncated && el('b', {}, ` — prikazanih je samo prvih ${data.max}, dodaj LIMIT ali WHERE`));
      if (data.write) loadMeta().catch(() => {});   // the change may touch what the header / other pages show
      if (data.write && !data.columns.length) { out.replaceChildren(info); return; }
      const rows = data.rows.map(r => el('tr', {}, r.map(cell)));
      const empty = el('tr', {}, el('td', { colspan: Math.max(1, data.columns.length) }, 'Ni vrstic.'));
      out.replaceChildren(info, ...hideableTable(data.columns, rows, empty));
    } catch (e) { out.replaceChildren(el('pre', { class: 'sql-error' }, 'Ne morem doseči strežnika: ' + e.message)); }
  }
  area.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); run(); } });

  const tables = el('div', { class: 'sql-schema' }, el('h3', {}, 'Tabele in pogledi'),
    el('small', {}, 'Klik na ime ga vstavi v poizvedbo.'),
    schema.map(t => el('details', {},
      el('summary', {}, el('a', { href: '#sql', onclick: e => { e.preventDefault(); insert(t.name); } }, t.name), t.type === 'view' && el('small', {}, ' pogled')),
      el('ul', {}, t.columns.map(c => el('li', {},
        el('a', { href: '#sql', onclick: e => { e.preventDefault(); insert(c.name); } }, c.name), c.type && el('small', {}, ' ' + c.type)))))));

  root.replaceChildren(
    el('h2', {}, 'SQL'),
    el('p', {}, el('small', {}, 'Poizvedbe na bazi izbrane runde (samo admini). Branje se izvede samo za branje, prekine se po 5 s in prikaže največ 1000 vrstic. Stavek, ki spreminja bazo (UPDATE, INSERT, DELETE, ALTER …, ali več stavkov z ;), najprej vpraša za potrditev, nato se shrani kopija baze v data/backups/ in stavek se izvede.')),
    el('div', { class: 'sql-layout' },
      el('div', { class: 'sql-main' },
        area,
        el('div', { class: 'table-tools' },
          el('button', { type: 'button', onclick: run }, 'Zaženi (Ctrl+Enter)'),
          el('small', {}, 'Primeri: '),
          EXAMPLES.map(([label, sql]) => el('button', { type: 'button', onclick: () => { area.value = sql; run(); } }, label))),
        out),
      tables));
  if (area.value.trim()) run();
}
