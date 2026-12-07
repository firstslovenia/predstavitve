// Talking to the server, and values remembered in the browser
import { toast } from './dom.js';
import { T, lang } from './i18n.js';

// Remembered between visits (localStorage)
export const pref = (key, def) => localStorage.getItem('pref.' + key) ?? def;
export const setPref = (key, v) => localStorage.setItem('pref.' + key, v);
export const clearPref = key => localStorage.removeItem('pref.' + key);

// Staging only: a simulated local date / time from the page URL, ?time=2026-12-03T14:52#minili or #minili?time=…
// ("" = the real time). Quotes, a space instead of T, seconds and a bare date (= 00:00) are accepted. It is remembered
// in this tab (sessionStorage), so the nav links (#termini …) keep it; time= with no value or "Nazaj na pravi čas"
// ends it. Production's server ignores it.
const normTime = raw => {
  const v = (raw || '').replace(/["']/g, '').trim().replace(' ', 'T');
  const m = v.match(/^(\d{4}-\d{2}-\d{2})(?:T(\d{1,2}):(\d{2}))?/);
  return m ? `${m[1]}T${(m[2] || '0').padStart(2, '0')}:${m[3] || '00'}` : v;
};
export const hashParams = () => new URLSearchParams(location.hash.includes('?') ? location.hash.slice(location.hash.indexOf('?') + 1) : '');
export function simTime() {
  for (const p of [hashParams(), new URLSearchParams(location.search)]) {
    if (!p.has('time')) continue;
    const v = normTime(p.get('time'));
    if (v) sessionStorage.setItem('simTime', v); else sessionStorage.removeItem('simTime');
    return v;
  }
  return sessionStorage.getItem('simTime') || '';
}
// Back to the real time: forget it and drop time= from the URL
export function clearSimTime() {
  sessionStorage.removeItem('simTime');
  history.replaceState(null, '', location.pathname + location.hash.split('?')[0]);
  location.reload();
}
// Staging only: ?admin=false (in the URL or after the hash, like time=) makes the server treat this tab as a non-admin
// (X-Sim-Admin: false), to see the app as others do. Remembered in this tab; admin= with any other value or
// "Nazaj na admina" ends it. Production's server ignores it.
export function simNonAdmin() {
  for (const p of [hashParams(), new URLSearchParams(location.search)]) {
    if (!p.has('admin')) continue;
    const on = /^(false|0|no)$/i.test(p.get('admin').trim());
    if (on) sessionStorage.setItem('simNonAdmin', '1'); else sessionStorage.removeItem('simNonAdmin');
    return on;
  }
  return sessionStorage.getItem('simNonAdmin') === '1';
}
export function clearSimNonAdmin() {
  sessionStorage.removeItem('simNonAdmin');
  const search = new URLSearchParams(location.search); search.delete('admin');
  const [h, hq] = location.hash.split('?'), hp = new URLSearchParams(hq || ''); hp.delete('admin');
  history.replaceState(null, '', location.pathname + (search.size ? '?' + search : '') + h + (hp.size ? '?' + hp : ''));
  location.reload();
}

// "Now" for the pages: the simulated time when the server accepted one (meta.simulated), otherwise the real time
export const now = (simulated = true) => (simulated && simTime() ? new Date(simTime()) : new Date());

// Every request goes to the selected round (the server uses the newest when none / an unknown one is sent), in the UI language (X-Lang:
// the server's messages follow it),
// at the simulated time when the page has ?time=, as a non-admin when it has ?admin=false
export const roundHeaders = () => ({ ...(pref('round', '') ? { 'X-Round': pref('round', '') } : {}), ...(simTime() ? { 'X-Sim-Now': simTime() } : {}),
  ...(simNonAdmin() ? { 'X-Sim-Admin': 'false' } : {}), 'X-Lang': lang });

// Opened as https://user:password@host/ (e.g. staging behind Basic Auth), fetch() refuses relative URLs, since they would
// inherit those credentials ("… is an url with embedded credentials"), and the address bar can't drop them. So requests
// go to location.origin (never has them), with the same login as an Authorization header.
const page = new URL(location.href);
const login = page.username || page.password
  ? { Authorization: 'Basic ' + btoa(String.fromCharCode(...new TextEncoder().encode(`${decodeURIComponent(page.username)}:${decodeURIComponent(page.password)}`))) }
  : {};
// fetch() for our server: the selected round, the simulated time and the login above are sent with every request
export const request = (url, init = {}) =>
  fetch(new URL(url, location.origin + location.pathname), { ...init, headers: { ...login, ...roundHeaders(), ...init.headers } });

// JSON request; an error shows a toast and throws, a change shows "Shranjeno" (unless quiet)
export async function api(method, url, body, { quiet = false } = {}) {
  const res = await request(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { toast(data.error || T('Napaka {status}', { status: res.status }), true); throw new Error(data.error); }
  if (method !== 'GET' && !quiet) toast(T('Shranjeno'));
  return data;
}
export const get = url => api('GET', url);
export const qs = o => new URLSearchParams(o).toString();
export const enc = encodeURIComponent;
