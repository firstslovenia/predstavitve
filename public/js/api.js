// Talking to the server, and values remembered in the browser
import { toast } from './dom.js';

// Remembered between visits (localStorage)
export const pref = (key, def) => localStorage.getItem('pref.' + key) ?? def;
export const setPref = (key, v) => localStorage.setItem('pref.' + key, v);
export const clearPref = key => localStorage.removeItem('pref.' + key);

// Every request goes to the selected round (the server uses the newest when none / an unknown one is sent)
export const roundHeaders = () => (pref('round', '') ? { 'X-Round': pref('round', '') } : {});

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
