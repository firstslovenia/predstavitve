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
