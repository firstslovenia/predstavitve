// Emaili: e-mail templates for the three kinds of requests, a preview per teacher (copy into Gmail), and all e-mails as
// Thunderbird drafts (.zip of .eml files or one .mbox)
import { checkbox, copyRich, el, emailFrame, select, toast } from '../dom.js';
import { api, enc, get, pref, qs, request, setPref } from '../api.js';
import { P, T } from '../i18n.js';

const PLACEHOLDERS = [
  ['{profesor}', T('ime in priimek prejemnika')],
  ['{od}', T('prvi dan predstavitev (Nastavitve → Dnevi)')],
  ['{do}', T('zadnji dan predstavitev')],
  ['{tabela}', T('tabela (če je ni v besedilu, je dodana na konec)')],
];
// kind → the Checklist category with the same teachers, and how to open the page that holds the table
const LINKS = {
  predstavitev: { check: 'predstavitve', open: t => { setPref('prof.teacher', t); return '#profesor'; } },
  razrednik: { check: 'razredniki', open: t => { setPref('opr.who', 'Razrednik'); setPref('opr.teacher', t); return '#opravicevanje'; } },
  profesor: { check: 'ure', open: t => { setPref('opr.who', 'Profesor'); setPref('opr.teacher', t); return '#opravicevanje'; } },
};

// A file from the API (round header, errors as a toast) saved under the server's file name
async function download(url) {
  const res = await request(url);
  if (!res.ok) { const j = await res.json().catch(() => ({})); toast(j.error || T('Napaka {status}', { status: res.status }), true); return false; }
  const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '')?.[1] || 'emaili';
  const a = el('a', { href: URL.createObjectURL(await res.blob()), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  return true;
}

const emailov = n => P(n, '{n} email|{n} emaila|{n} emaili|{n} emailov');

export default async function pageEmaili(root) {
  const data = await get('/api/emails');
  const byKind = Object.fromEntries(data.templates.map(t => [t.kind, t]));
  // unsaved edits per kind: { subject, body }
  const edits = {};
  const s = {
    kind: byKind[pref('email.kind')] ? pref('email.kind') : 'predstavitev',
    kinds: new Set((pref('email.kinds') ?? Object.keys(byKind).join(',')).split(',').filter(k => byKind[k])),
    open: pref('email.open', '0') === '1',
  };
  const cur = () => edits[s.kind] ?? { subject: byKind[s.kind].subject, body: byKind[s.kind].body };
  const dirty = k => !!edits[k] && (edits[k].subject !== byKind[k].subject || edits[k].body !== byKind[k].body);

  // ---- template editor (kept while typing; only the parts around it re-render) ----
  const subject = el('input', { class: 'email-subject', 'data-key': 'email-subject', oninput: () => edited() });
  const body = el('textarea', { class: 'email-body', rows: 18, 'data-key': 'email-body', oninput: () => edited() });
  const state = el('span', { class: 'email-state' });
  const saveBtn = el('button', { type: 'button', onclick: () => save() }, T('Shrani predlogo'));
  const resetBtn = el('button', { type: 'button', onclick: () => reset() }, T('Ponastavi na privzeto'));
  const insert = ph => {
    const [a, b] = [body.selectionStart ?? body.value.length, body.selectionEnd ?? body.value.length];
    body.setRangeText(ph, a, b, 'end'); body.focus(); edited();
  };
  const chips = el('div', { class: 'email-ph' }, el('small', {}, T('Vstavi:')), PLACEHOLDERS.map(([ph, what]) =>
    el('button', { type: 'button', class: 'mini', title: what, onclick: () => insert(ph) }, ph)),
    el('small', {}, T('Zdaj: {od} = {a}, {do} = {b}', { a: data.vars.od, b: data.vars.do })));

  const showState = () => {
    const t = byKind[s.kind], d = dirty(s.kind);
    const isDefault = d ? (cur().subject === t.default_subject && cur().body === t.default_body) : !t.custom;
    state.textContent = d ? T('● Neshranjene spremembe') : isDefault ? T('Privzeto besedilo') : T('Lastno besedilo (shranjeno)');
    state.className = 'email-state' + (d ? ' dirty' : '');
    saveBtn.disabled = !d;
    resetBtn.disabled = !t.custom && isDefault;
  };
  let timer = null;
  function edited() {
    edits[s.kind] = { subject: subject.value, body: body.value };
    showState(); renderCats();
    clearTimeout(timer); timer = setTimeout(renderPreview, 350);
  }
  async function save(kind = s.kind) {
    const e = edits[kind];
    if (!e) return;
    const t = await api('PUT', `/api/emails/${kind}`, e);
    byKind[kind] = { ...byKind[kind], ...t };
    delete edits[kind];
    if (kind === s.kind) { showState(); renderCats(); }
  }
  async function reset() {
    if (!confirm(T('Ponastavim to predlogo na privzeto besedilo? Tvoje besedilo bo izgubljeno.'))) return;
    byKind[s.kind] = { ...byKind[s.kind], ...await api('DELETE', `/api/emails/${s.kind}`) };
    delete edits[s.kind];
    loadKind();
  }

  // ---- kind choice ----
  const cats = el('div', { class: 'check-cats' });
  function renderCats() {
    cats.replaceChildren(...data.templates.map(({ kind }) => el('label', { class: 'check-cat' + (kind === s.kind ? ' active' : '') },
      el('input', { type: 'radio', name: 'email-kind', value: kind, checked: kind === s.kind, onchange: () => { s.kind = kind; loadKind(); } }),
      byKind[kind].label, dirty(kind) ? ' ●' : '',
      el('span', { class: 'check-count', title: T('profesorjev s tabelo') }, data.recipients[kind].length))));
  }
  const hint = el('p', { class: 'check-hint' });

  // ---- preview of one teacher's e-mail ----
  const preview = el('div');
  let seq = 0;
  async function renderPreview() {
    const kind = s.kind, list = data.recipients[kind], n = ++seq;
    if (!list.length) {
      preview.replaceChildren(el('p', {}, T('Ni profesorjev s tabelo za ta email (ni predstavitev z izbranim terminom ali urnikov dijakov).')));
      return;
    }
    let teacher = pref(`email.teacher.${kind}`);
    if (!list.some(r => r.teacher === teacher)) teacher = (list.find(r => !r.checked) ?? list[0]).teacher;
    setPref(`email.teacher.${kind}`, teacher);
    const r = list.find(x => x.teacher === teacher);
    let mail;
    try { mail = await api('POST', '/api/emails/render', { kind, teacher, ...cur() }, { quiet: true }); } catch { return; }
    if (n !== seq) return;   // a newer preview is on its way
    const idx = list.indexOf(r);
    const go = d => { setPref(`email.teacher.${kind}`, list[(idx + d + list.length) % list.length].teacher); renderPreview(); };
    const box = el('div', { class: 'email-preview' }, emailFrame(mail.html));   // built and escaped by the server
    preview.replaceChildren(
      el('div', { class: 'table-tools' },
        el('label', { class: 'inline' }, T('Profesor'), select(list.map(x => [x.teacher, `${x.checked ? '✓ ' : ''}${x.teacher} (${x.rows})`]), teacher,
          v => { setPref(`email.teacher.${kind}`, v); renderPreview(); }, { 'data-key': 'email-teacher' })),
        el('button', { type: 'button', class: 'mini', title: T('Prejšnji profesor'), onclick: () => go(-1) }, '◀'),
        el('button', { type: 'button', class: 'mini', title: T('Naslednji profesor'), onclick: () => go(1) }, '▶'),
        el('label', { class: 'inline', title: T('Kljukica v Checklistu (profesor je obveščen)') },
          checkbox(r.checked, async v => {
            try { await api('PUT', `/api/checklist/${LINKS[kind].check}/${enc(teacher)}`, { checked: v }); r.checked = v; } catch { /* toast shown */ }
            renderPreview(); renderExport();
          }, { 'data-key': 'email-sent' }), T('Poslano (Checklist)')),
        el('a', { href: '#', onclick: e => { e.preventDefault(); location.hash = LINKS[kind].open(teacher); } }, T('Odpri {0}', { 0: byKind[kind].page }))),
      el('table', { class: 'email-head' }, el('tbody', {},
        el('tr', {}, el('th', {}, T('Za')), el('td', {}, mail.to || el('span', { class: 'missing' }, T('ni emaila — vpiši ga v Nastavitve → Profesorji')))),
        el('tr', {}, el('th', {}, T('Zadeva')), el('td', {}, mail.subject)))),
      box,
      el('div', { class: 'table-tools' },
        el('button', { type: 'button', title: T('Kopira besedilo s tabelo (za Gmail ali drug poštni program)'),
          onclick: async () => toast(await copyRich(mail.html, mail.text) ? T('Email je kopiran — prilepi ga v Gmail.') : T('Kopiranje ni uspelo.')) }, T('Kopiraj email')),
        el('button', { type: 'button', onclick: async () => toast(await copyRich(mail.subject.replace(/[&<>]/g, c => `&#${c.charCodeAt(0)};`), mail.subject) ? T('Zadeva je kopirana.') : T('Kopiranje ni uspelo.')) }, T('Kopiraj zadevo')),
        mail.to && el('button', { type: 'button', onclick: async () => toast(await copyRich(mail.to, mail.to) ? T('Naslov je kopiran.') : T('Kopiranje ni uspelo.')) }, T('Kopiraj naslov')),
        el('button', { type: 'button', title: T('En osnutek za Thunderbird'),
          onclick: async () => { if (dirty(kind)) await save(kind); download('/api/emails/eml?' + qs({ kind, teacher })); } }, T('Prenesi .eml')),
        dirty(kind) && el('small', {}, T('Predogled kaže neshranjeno besedilo; Prenesi ga najprej shrani.'))));
  }

  // ---- all e-mails for Thunderbird ----
  const exportBox = el('div');
  const from = el('input', { class: 'email-from', value: data.from, placeholder: T('Ime Priimek <ime.priimek@…> (neobvezno)'),
    onchange: async () => { try { data.from = (await api('PUT', '/api/email-from', { from: from.value })).from; } catch { /* toast shown */ } } });
  function renderExport() {
    setPref('email.kinds', [...s.kinds].join(',')); setPref('email.open', s.open ? '1' : '0');
    const chosen = data.templates.filter(t => s.kinds.has(t.kind))
      .flatMap(t => data.recipients[t.kind].filter(r => !s.open || !r.checked).map(r => ({ ...r, kind: t.kind })));
    const noEmail = [...new Set(chosen.filter(r => !r.email).map(r => r.teacher))];
    const unsaved = [...s.kinds].filter(dirty);
    const run = async format => {
      for (const k of unsaved) await save(k);
      if (await download('/api/emails/export?' + qs({ format, kinds: [...s.kinds].join(','), open: s.open ? '1' : '0' })))
        toast(T('Prenesenih: {0}', { 0: emailov(chosen.length) }));
      renderExport();
    };
    exportBox.replaceChildren(
      el('div', { class: 'table-tools' }, data.templates.map(t => el('label', { class: 'inline' },
        checkbox(s.kinds.has(t.kind), v => { v ? s.kinds.add(t.kind) : s.kinds.delete(t.kind); renderExport(); }, { 'data-key': `email-kind-${t.kind}` }),
        `${t.label} (${data.recipients[t.kind].filter(r => !s.open || !r.checked).length})`))),
      el('div', { class: 'table-tools' },
        el('label', { class: 'inline' }, checkbox(s.open, v => { s.open = v; renderExport(); }, { 'data-key': 'email-open' }), T('Izpusti profesorje, odkljukane v Checklistu')),
        el('label', { class: 'inline' }, T('Pošiljatelj (Od)'), from)),
      el('p', {}, T('Skupaj {0} (en na profesorja in vrsto, samo neprazne tabele).', { 0: emailov(chosen.length) }),
        noEmail.length ? el('span', { class: 'missing' }, T(' Brez emaila ({n}, polje Za bo prazno): {1}.', { n: noEmail.length, 1: noEmail.join(', ') })) : T(' Vsi imajo email.')),
      unsaved.length ? el('p', {}, el('small', {}, T('Neshranjene predloge bodo pred prenosom shranjene.'))) : '',
      el('div', { class: 'table-tools' },
        el('button', { type: 'button', disabled: !chosen.length, onclick: () => run('zip') }, T('Prenesi .zip (.eml osnutki)')),
        el('button', { type: 'button', disabled: !chosen.length, onclick: () => run('mbox') }, T('Prenesi .mbox'))),
      el('details', { class: 'email-help' }, el('summary', {}, T('Kako uvozim v Thunderbird?')),
        el('ol', {},
          el('li', {}, T('Prenesi .zip in ga razširi (v vsaki mapi so emaili ene vrste, ena datoteka .eml na profesorja).')),
          el('li', {}, T('V Thunderbirdu odpri mapo Osnutki (Drafts) svojega računa in vanjo povleci datoteke .eml.')),
          el('li', {}, T('Dvoklik na osnutek ga odpre za urejanje: preveri prejemnika (Za) in pošlji.'))),
        el('p', {}, T('Datoteka .mbox ima vse emaile v eni datoteki: uvoziš jo z dodatkom ImportExportTools NG (desni klik na mapo → ImportExportTools NG → Uvozi datoteko mbox). ') +
          T('Emaile brez Pošiljatelja Thunderbird pošlje z računa, v katerega mapo jih uvoziš.'))));
  }

  function loadKind() {
    setPref('email.kind', s.kind);
    subject.value = cur().subject; body.value = cur().body;
    hint.textContent = byKind[s.kind].hint;
    showState(); renderCats(); renderPreview();
  }

  root.replaceChildren(
    el('h2', {}, T('Emaili')),
    cats, hint,
    el('div', { class: 'email-cols' },
      el('section', {},
        el('h3', {}, T('Predloga')),
        el('label', { class: 'email-field' }, T('Zadeva'), subject),
        el('label', { class: 'email-field' }, T('Besedilo'), body),
        chips,
        el('div', { class: 'table-tools' }, saveBtn, resetBtn, state),
        el('p', {}, el('small', {}, T('Predloge se shranijo v bazo te runde in se prenesejo v novo rundo. '),
          data.signature ? T('Na koncu je tvoj podpis') : T('Podpisa ni'), ' (', el('a', { href: '#nastavitve/podpis' }, T('Nastavitve → Email podpis')), ').'))),
      el('section', {}, el('h3', {}, T('Predogled')), preview)),
    el('h3', {}, T('Vsi emaili za Thunderbird')),
    exportBox);
  loadKind();
  renderExport();
  unsaved = () => document.body.contains(body) && Object.keys(edits).some(dirty);
}

// Closing / reloading the tab with unsaved templates asks first
let unsaved = () => false;
window.addEventListener('beforeunload', e => { if (unsaved()) { e.preventDefault(); e.returnValue = ''; } });
