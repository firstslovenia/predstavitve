// Predstavitve po razredih — vanilla JS frontend (ES modules, no framework, no build step)
import { el } from './dom.js';
import { pref, setPref } from './api.js';
import { loadMeta } from './meta.js';
import pageTermini from './pages/termini.js';
import pageMinili from './pages/minili.js';
import pagePredstavitve from './pages/predstavitve.js';
import { pageDijak, pageManjkajoca, pageOpravicevanje, pageProfesor, pageUrnik } from './pages/reports.js';
import pageManjkam from './pages/manjkam.js';
import pageChecklist from './pages/checklist.js';
import pageEmaili from './pages/emaili.js';
import pageDijaki from './pages/dijaki.js';
import pageNastavitve from './pages/nastavitve.js';
import pageSql from './pages/sql.js';
import { LANGS, T, lang } from './i18n.js';

// #hash → page (the nav in index.html links to these)
const pages = {
  termini: pageTermini, minili: pageMinili, predstavitve: pagePredstavitve, urnik: pageUrnik, manjkam: pageManjkam, dijak: pageDijak,
  opravicevanje: pageOpravicevanje, profesor: pageProfesor, manjkajoca: pageManjkajoca, checklist: pageChecklist, emaili: pageEmaili, dijaki: pageDijaki, nastavitve: pageNastavitve, sql: pageSql,
};
const app = document.getElementById('app');

async function route() {
  // #minili?time=… (staging: simulated time, see api.js); #nastavitve/discord = a page's sub-page (the page reads it)
  const hash = location.hash.slice(1).split('?')[0].split('/')[0];
  const name = pages[hash] ? hash : 'termini';
  document.querySelectorAll('header nav a').forEach(a => a.classList.toggle('active', a.getAttribute('href') === '#' + name));
  // every navigation renders into a fresh container, so a slow page can't overwrite a newer one
  const root = el('div', {}, T('Nalagam…'));
  app.replaceChildren(root);
  try { await pages[name](root); } catch (e) { root.replaceChildren(el('p', {}, T('Napaka: ') + e.message)); }
}
const refresh = async () => { await loadMeta(); route(); };

// Static texts of index.html in the chosen language; Jezik (language) switcher, kept per browser — reloads the page
document.querySelectorAll('[data-t]').forEach(e => { e.textContent = T(e.textContent); });
document.title = T('Predstavitve po razredih');
const langSel = document.getElementById('lang');
langSel.replaceChildren(...LANGS.map(([v, l]) => el('option', { value: v, selected: v === lang }, l)));
langSel.addEventListener('change', () => { setPref('lang', langSel.value); location.reload(); });

// Tema: Samodejno (system) / Svetla / Temna / Aurora — applied before the first paint by index.html
const theme = document.getElementById('theme');
theme.value = pref('theme', '');
theme.addEventListener('change', () => {
  setPref('theme', theme.value);
  if (theme.value) document.documentElement.dataset.theme = theme.value;
  else delete document.documentElement.dataset.theme;
});
document.getElementById('round').addEventListener('change', e => { setPref('round', e.target.value); refresh(); });
window.addEventListener('hashchange', refresh);
refresh().catch(e => (app.textContent = T('Ne morem doseči strežnika: ') + e.message));
