// UI language. The texts in the code are Slovenian (the default); English comes from the dictionary in i18n-en.js,
// keyed by the Slovenian text. A text missing there is shown in Slovenian. The language is kept per browser
// (pref.lang) and sent to the server as X-Lang, so its messages come back in the same language.
import EN from './i18n-en.js';

export const LANGS = [['sl', 'Slovenščina'], ['en', 'English']];
export const lang = localStorage.getItem('pref.lang') === 'en' ? 'en' : 'sl';
export const LOCALE = lang === 'en' ? 'en-GB' : 'sl-SI';
document.documentElement.lang = lang;

const fill = (s, vars) => (vars ? s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : s);
const missing = new Set();
const lookup = sl => {
  if (lang === 'sl') return sl;
  if (sl in EN) return EN[sl];
  if (!missing.has(sl)) { missing.add(sl); console.debug('[i18n] missing:', sl); }
  return sl;
};
// For finding untranslated texts in the browser console: i18nMissing()
window.i18nMissing = () => [...missing];

// T('Shranjeno'), T('Minili termini ({n})', { n: 3 }) — placeholders {name} are filled from vars
export const T = (sl, vars) => fill(lookup(sl), vars);

// Plurals: P(n, '{n} vrstica|{n} vrstici|{n} vrstice|{n} vrstic') — Slovenian has four forms (n % 100 = 1, 2, 3–4, other),
// the English entry two ('{n} row|{n} rows'). {n} and vars are filled in.
export function P(n, forms, vars) {
  const f = lookup(forms).split('|');
  const m = Math.abs(n) % 100;
  const i = f.length === 4 ? (m === 1 ? 0 : m === 2 ? 1 : m === 3 || m === 4 ? 2 : 3) : n === 1 ? 0 : f.length - 1;
  return fill(f[i], { n, ...vars });
}
