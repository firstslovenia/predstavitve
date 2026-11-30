// DOM helpers: el() builds elements, plus small form controls and the toast

// el('td', { class: 'x', onclick: fn, checked: 1 }, child, [children], 'text') — null / false children and attributes are skipped
export function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if ((k === 'checked' || k === 'disabled' || k === 'selected') && !v) continue;   // SQLite booleans arrive as 0 / 1
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else if (k === 'value') e.value = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) if (c !== null && c !== undefined && c !== false) e.append(c.nodeType ? c : String(c));
  return e;
}
export const txt = v => (v === null || v === undefined ? '' : String(v));

// options: strings or [value, label]
export function select(options, value, onchange, attrs = {}) {
  return el('select', { ...attrs, onchange: e => onchange(e.target.value, e) },
    options.map(o => { const [v, l] = Array.isArray(o) ? o : [o, o]; return el('option', { value: v, selected: String(v) === txt(value) }, l); }));
}
export const input = (value, onchange, attrs = {}) => el('input', { value: txt(value), ...attrs, onchange: e => onchange(e.target.value, e) });
export const teacherInput = (value, onchange) => input(value, onchange, { list: 'teachers', class: 'wide' });
export const checkbox = (checked, onchange, attrs = {}) => el('input', { type: 'checkbox', checked, ...attrs, onchange: e => onchange(e.target.checked, e) });

// legend([[cssClass, label], …])
export const legend = rows =>
  el('table', { class: 'legend' }, el('tbody', {}, rows.map(([cls, label]) => el('tr', {}, el('td', { class: cls }, ' '), el('td', {}, label)))));

export function toast(msg, isErr = false) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.className = isErr ? 'err' : ''; t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), isErr ? 6000 : Math.max(1200, msg.length * 60));
}

// Re-render part of the page and put the cursor back into the control it was in (by data-key)
export async function keepFocus(fn) {
  const key = document.activeElement?.dataset?.key;
  await fn();
  if (key) document.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus();
}

// A table whose rows can be hidden from view, e.g. to copy it without some rows. Only the page changes (nothing is saved):
// the rows come back with "Prikaži skrite vrstice", a reload or a new render. The ✕ column is never copied.
// rows: <tr> elements; empty: the <tr> shown when there are no rows. Returns [toolbar, table].
export function hideableTable(headers, rows, empty) {
  const tbody = el('tbody');
  const restore = el('button', { type: 'button', disabled: true, onclick: () => { tbody.replaceChildren(...rows); update(); } });
  const update = () => {
    const n = rows.length - tbody.children.length;
    restore.disabled = !n;
    restore.textContent = n ? `Prikaži skrite vrstice (${n})` : 'Prikaži skrite vrstice';
  };
  for (const tr of rows)
    tr.append(el('td', { class: 'hide-cell' },
      el('button', { type: 'button', class: 'del', title: 'Skrij vrstico (samo v pogledu, za kopiranje)', onclick: () => { tr.remove(); update(); } }, '✕')));
  tbody.replaceChildren(...(rows.length ? rows : [empty]));
  const table = el('table', { class: 'hideable' },
    el('thead', {}, el('tr', {}, headers.map(h => el('th', {}, h)), rows.length > 0 && el('th', { class: 'hide-cell', title: 'Skrij vrstico' }, ''))),
    tbody);
  update();
  const toolbar = rows.length > 0 && el('div', { class: 'table-tools' },
    el('button', { type: 'button', title: 'Kopira vidne vrstice tabele (brez stolpca ✕)', onclick: () => copyTable(table) }, 'Kopiraj tabelo'),
    restore,
    el('small', {}, '✕ skrije vrstico samo v pogledu (za kopiranje), v bazi se nič ne spremeni.'));
  return toolbar ? [toolbar, table] : [table];
}

// Copy a whole table the way the browser copies a selection (with its formatting)
function copyTable(table) {
  const sel = getSelection(), range = document.createRange();
  range.selectNodeContents(table);
  sel.removeAllRanges(); sel.addRange(range);
  const ok = document.execCommand('copy');
  sel.removeAllRanges();
  toast(ok ? 'Tabela je kopirana.' : 'Kopiranje ni uspelo — označi tabelo in pritisni Ctrl+C.', !ok);
}

// While copying a hideable table: take the ✕ column out, so it isn't pasted (not even as an empty column), and put each
// period's time on the same line as its number, so a pasted row stays one row
document.addEventListener('copy', () => {
  const sel = getSelection();
  if (!sel.rangeCount) return;
  const range = sel.getRangeAt(0);
  const tables = [...document.querySelectorAll('table.hideable')].filter(t => range.intersectsNode(t));
  if (!tables.length) return;
  const cells = tables.flatMap(t => [...t.querySelectorAll('.hide-cell')]).filter(c => range.intersectsNode(c));
  const back = cells.map(c => [c, c.parentNode, c.nextSibling]);
  cells.forEach(c => c.remove());
  const spaces = tables.flatMap(t => [...t.querySelectorAll('small.time')]).map(s => { const sp = document.createTextNode(' '); s.before(sp); return sp; });
  tables.forEach(t => t.classList.add('copying'));
  setTimeout(() => {
    back.forEach(([c, parent, next]) => parent.insertBefore(c, next));
    spaces.forEach(sp => sp.remove());
    tables.forEach(t => t.classList.remove('copying'));
  });
});
