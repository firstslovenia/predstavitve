// Server texts in Slovenian (the default, written in the code) or English (src/i18n-en.js, keyed by the Slovenian text).
// Two languages are in play:
// - the request's language (X-Lang from the page, the browser's choice): error messages and texts the pages show;
// - the round's content language (setting.language, Nastavitve → Runde in baza): what is written for others and stored —
//   day labels, the Discord messages, default e-mail templates and the e-mail tables. Code that writes such content
//   runs inside inContentLang(…).
import { AsyncLocalStorage } from 'node:async_hooks';
import EN from './i18n-en.js';

export const LANGS = ['sl', 'en'];
const norm = l => (l === 'en' ? 'en' : 'sl');
const als = new AsyncLocalStorage();
export const withLang = (lang, fn) => als.run(norm(lang), fn);
export const currentLang = () => als.getStore() || 'sl';

// The round's content language from a connection (default sl)
export const contentLangOf = conn => norm(conn.prepare("SELECT value FROM setting WHERE key = 'language'").get()?.value);

const fill = (s, vars) => (vars ? s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : s);
const lookup = (sl, lang) => (lang === 'en' && sl in EN ? EN[sl] : sl);

// T('Dan ne obstaja'), T('Ni profesorja {name}', { name }) — in the current language
export const T = (sl, vars) => fill(lookup(sl, currentLang()), vars);
// Plurals: P(n, '{n} predstavitev|{n} predstavitvi|{n} predstavitve|{n} predstavitev') — Slovenian four forms
// (n % 100 = 1, 2, 3–4, other), the English entry two ('{n} presentation|{n} presentations')
export function P(n, forms, vars) {
  const f = lookup(forms, currentLang()).split('|');
  const m = Math.abs(n) % 100;
  const i = f.length === 4 ? (m === 1 ? 0 : m === 2 ? 1 : m === 3 || m === 4 ? 2 : 3) : n === 1 ? 0 : f.length - 1;
  return fill(f[i], { n, ...vars });
}
