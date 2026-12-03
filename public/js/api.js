// Talking to the server, and values remembered in the browser
import { toast } from './dom.js';

// Remembered between visits (localStorage)
export const pref = (key, def) => localStorage.getItem('pref.' + key) ?? def;
export const setPref = (key, v) => localStorage.setItem('pref.' + key, v);
export const clearPref = key => localStorage.removeItem('pref.' + key);

// Staging only: ?time=2026-12-03T14:52 in the page URL simulates that local date / time ("" = the real time). Quotes,
// a space instead of T, seconds and a bare date (= 00:00) are accepted. Production's server ignores it.
export const simTime = (() => {
  const v = (new URLSearchParams(location.search).get('time') || '').replace(/["']/g, '').trim().replace(' ', 'T');
  const m = v.match(/^(\d{4}-\d{2}-\d{2})(?:T(\d{1,2}):(\d{2}))?/);
  return m ? `${m[1]}T${(m[2] || '0').padStart(2, '0')}:${m[3] || '00'}` : v;
})();
// "Now" for the pages: the simulated time when the server accepted one (meta.simulated), otherwise the real time
export const now = (simulated = true) => (simulated && simTime ? new Date(simTime) : new Date());

// Every request goes to the selected round (the server uses the newest when none / an unknown one is sent),
// at the simulated time when the page has ?time=
export const roundHeaders = () => ({ ...(pref('round', '') ? { 'X-Round': pref('round', '') } : {}), ...(simTime ? { 'X-Sim-Now': simTime } : {}) });

// JSON request; an error shows a toast and throws, a change shows "Shranjeno" (unless quiet)
export async function api(method, url, body, { quiet = false } = {}) {
  const res = await fetch(url, { method, headers: { ...roundHeaders(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { toast(data.error || `Napaka ${res.status}`, true); throw new Error(data.error); }
  if (method !== 'GET' && !quiet) toast('Shranjeno');
  return data;
}
export const get = url => api('GET', url);
export const qs = o => new URLSearchParams(o).toString();
export const enc = encodeURIComponent;
