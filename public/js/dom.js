// DOM helpers: el() builds elements, plus small form controls and the toast
import { P, T } from './i18n.js';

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

// E-mail HTML as the recipient sees it: in a sandboxed frame (no scripts, none of the page's styles), as tall as its
// content. Pass the frame back to show new HTML in it without a new element.
const FRAME_CSS = 'html,body{margin:0;background:#fff;color:#222;font-family:Arial,Helvetica,sans-serif;font-size:13px;line-height:1.4}img{max-width:100%}';
export function emailFrame(html, frame) {
  if (!frame) {
    frame = el('iframe', { class: 'email-frame', title: T('Predogled emaila'), sandbox: 'allow-same-origin allow-popups allow-popups-to-escape-sandbox' });
    const fit = () => { const d = frame.contentDocument; if (d?.body) frame.style.height = d.documentElement.scrollHeight + 'px'; };
    frame.addEventListener('load', () => { fit(); frame.contentDocument?.querySelectorAll('img').forEach(i => i.addEventListener('load', fit)); });
  }
  frame.srcdoc = `<!DOCTYPE html><html><head><meta charset="utf-8"><base target="_blank"><style>${FRAME_CSS}</style></head><body>${html}</body></html>`;
  return frame;
}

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
// Copying works like Google Sheets: plain cells (HTML table + tab-separated text), see copyTable / the copy listener below.
// A cell's data-copy attribute, if set, is copied instead of its text.
// rows: <tr> elements; empty: the <tr> shown when there are no rows. Returns [toolbar, table].
export function hideableTable(headers, rows, empty) {
  const tbody = el('tbody');
  const restore = el('button', { type: 'button', disabled: true, onclick: () => { tbody.replaceChildren(...rows); update(); } });
  const update = () => {
    const n = rows.length - tbody.children.length;
    restore.disabled = !n;
    restore.textContent = n ? T('Prikaži skrite vrstice ({n})', { n }) : T('Prikaži skrite vrstice');
  };
  for (const tr of rows)
    tr.append(el('td', { class: 'hide-cell' },
      el('button', { type: 'button', class: 'del', title: T('Skrij vrstico (samo v pogledu, za kopiranje)'), onclick: () => { tr.remove(); update(); } }, '✕')));
  tbody.replaceChildren(...(rows.length ? rows : [empty]));
  const table = el('table', { class: 'hideable' },
    el('thead', {}, el('tr', {}, headers.map(h => el('th', {}, h)), rows.length > 0 && el('th', { class: 'hide-cell', title: T('Skrij vrstico') }, ''))),
    tbody);
  update();
  const toolbar = rows.length > 0 && el('div', { class: 'table-tools' },
    el('button', { type: 'button', title: T('Kopira vidne vrstice z glavo, kot v Google Sheets (za email ali preglednico)'), onclick: () => copyTable(table) }, T('Kopiraj tabelo')),
    restore,
    el('small', {}, T('✕ skrije vrstico samo v pogledu (za kopiranje), v bazi se nič ne spremeni. Kopiraš lahko tudi označene celice (Ctrl+C).')));
  return toolbar ? [toolbar, table] : [table];
}

// --- Copying hideable tables like Google Sheets -------------------------------------------------------------------
// The clipboard gets a bare HTML table (black 1px borders, bold header, no page colours or classes) and the same cells
// as tab-separated text, so it pastes cleanly into Gmail / other mail (no empty line above), Sheets, Excel and Docs.

// The table's rows as arrays of cell texts ([{ head, cells }]); the ✕ column is left out
const tableRows = table => [...table.rows].map(tr => ({
  head: tr.parentNode.tagName === 'THEAD',
  cells: [...tr.cells].filter(c => !c.classList.contains('hide-cell')),
})).filter(r => r.cells.length);
const cellText = c => (c.dataset.copy ?? c.textContent).replace(/\s+/g, ' ').trim();
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// rows: [{ head, cells: [string] }] → { html, text }
function clipboardFormats(rows) {
  const td = 'border:1px solid #000000;padding:2px 6px;vertical-align:top;text-align:left;';
  const html = '<meta charset="utf-8"><table cellspacing="0" cellpadding="0" style="border-collapse:collapse;border:none;"><tbody>'
    + rows.map(r => '<tr>' + r.cells.map(v => `<td style="${td}${r.head ? 'font-weight:bold;' : ''}">${esc(v)}</td>`).join('') + '</tr>').join('')
    + '</tbody></table>';
  const text = rows.map(r => r.cells.map(v => v.replace(/\t/g, ' ')).join('\t')).join('\n');
  return { html, text };
}

// The cells a selection covers, as a rectangle (like a Sheets range): the rows it touches × the columns from the leftmost
// to the rightmost cell it touches. A cell counts only if the selection really enters its text (not just touches its edge).
function selectedRows(table, ranges) {
  const rows = tableRows(table), hit = new Set();
  let c0 = Infinity, c1 = -1;
  rows.forEach((r, i) => r.cells.forEach((c, j) => {
    const cr = document.createRange();
    cr.selectNodeContents(c);
    // END_TO_START compares the selection's start with the cell's end, START_TO_END its end with the cell's start
    if (ranges.some(rg => rg.compareBoundaryPoints(Range.END_TO_START, cr) < 0 && rg.compareBoundaryPoints(Range.START_TO_END, cr) > 0)) { hit.add(i); c0 = Math.min(c0, j); c1 = Math.max(c1, j); }
  }));
  return rows.filter((_, i) => hit.has(i)).map(r => ({ head: r.head, cells: r.cells.slice(c0, c1 + 1).map(cellText) }));
}

const vrstic = n => P(n, '{n} vrstica|{n} vrstici|{n} vrstice|{n} vrstic');
let pending = null;   // { html, text } that copyRich is copying, for the copy listener

// HTML + plain text to the clipboard (execCommand works outside a secure context too; then the async Clipboard API).
// Returns true when it worked.
export async function copyRich(html, text) {
  pending = { html, text };
  let ok = false;
  try { ok = document.execCommand('copy') && pending === null; } catch { ok = false; }
  pending = null;
  if (!ok && navigator.clipboard?.write && window.ClipboardItem) {
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([text], { type: 'text/plain' }) })]);
      ok = true;
    } catch { ok = false; }
  }
  return ok;
}

// Kopiraj tabelo: the header and all visible rows
async function copyTable(table) {
  const rows = tableRows(table).map(r => ({ head: r.head, cells: r.cells.map(cellText) }));
  const { html, text } = clipboardFormats(rows);
  const ok = await copyRich(html, text);
  toast(ok ? T('Tabela je kopirana ({0}).', { 0: vrstic(rows.length - 1) }) : T('Kopiranje ni uspelo — označi celice in pritisni Ctrl+C.'), !ok);
}

// Ctrl+C / Kopiraj tabelo. A selection inside one hideable table copies only the selected cells (as above). A selection
// that also covers other page content is copied by the browser, but without the ✕ column and with each period's time on
// the same line as its number.
document.addEventListener('copy', e => {
  if (pending) {
    const { html, text } = pending;
    e.clipboardData.setData('text/html', html);
    e.clipboardData.setData('text/plain', text);
    e.preventDefault();
    pending = null;
    return;
  }
  const sel = getSelection();
  if (!sel.rangeCount || sel.isCollapsed) return;
  const ranges = Array.from({ length: sel.rangeCount }, (_, i) => sel.getRangeAt(i));
  const tables = [...document.querySelectorAll('table.hideable')].filter(t => ranges.some(r => r.intersectsNode(t)));
  if (!tables.length) return;

  if (tables.length === 1 && ranges.every(r => tables[0].contains(r.commonAncestorContainer))) {
    const rows = selectedRows(tables[0], ranges);
    if (!rows.length) return;
    const { html, text } = clipboardFormats(rows);
    // One cell: just its text, like Sheets (pastes into a sentence without a table around it)
    if (rows.length === 1 && rows[0].cells.length === 1) e.clipboardData.setData('text/plain', text);
    else { e.clipboardData.setData('text/html', html); e.clipboardData.setData('text/plain', text); }
    e.preventDefault();
    return;
  }

  const cells = tables.flatMap(t => [...t.querySelectorAll('.hide-cell')]).filter(c => ranges.some(r => r.intersectsNode(c)));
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

// "G, E, R" / "1-4" / "A-D" → list of values (letters upper-cased)
export function parseSpec(spec, kind) {
  const out = [];
  for (const tok of String(spec).toUpperCase().split(/[\s,;]+/).filter(Boolean)) {
    const m = tok.match(kind === 'num' ? /^(\d+)(?:-(\d+))?$/ : /^([A-ZČŠŽ])(?:-([A-ZČŠŽ]))?$/);
    if (!m) throw new Error(T('"{tok}" ni {1}', { tok, 1: kind === 'num' ? T('številka ali razpon (npr. 1-4)') : T('črka ali razpon (npr. A-D)') }));
    if (!m[2]) { out.push(m[1]); continue; }
    if (kind === 'num') for (let i = Number(m[1]); i <= Number(m[2]); i++) out.push(String(i));
    else for (let i = m[1].charCodeAt(0); i <= m[2].charCodeAt(0); i++) out.push(String.fromCharCode(i));
  }
  return [...new Set(out)];
}
