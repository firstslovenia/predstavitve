// Nastavitve, split into sub-pages with a side menu: rounds + database file, days + limits + period times,
// classes + stanja, teachers, e-mail signature, Discord
import { checkbox, el, emailFrame, input, legend, parseSpec, select, toast } from '../dom.js';
import { api, clearPref, enc, get, now, pref, request, setPref } from '../api.js';
import { loadMeta, meta, paintColor } from '../meta.js';
import { LANGS, LOCALE, T } from '../i18n.js';
import { roundWizard } from './roundwizard.js';

// Sub-pages (#nastavitve/<id>), listed in the side menu; #nastavitve alone opens the first one
const SUBPAGES = [
  ['splosno', T('Runde in baza')],
  ['cas', T('Dnevi in ure')],
  ['oddelki', T('Oddelki in stanja')],
  ['profesorji', T('Profesorji')],
  ['podpis', T('Email podpis')],
  ['discord', 'Discord'],
];
const subpage = () => {
  const id = location.hash.slice(1).split('?')[0].split('/')[1];
  return SUBPAGES.some(([s]) => s === id) ? id : SUBPAGES[0][0];
};

const delButton = (question, url, done) => el('button', { class: 'del', onclick: async () => { if (confirm(question)) { await api('DELETE', url); done(); } } }, '✕');

export default async function pageNastavitve(root) {
  const reload = async () => { await loadMeta(); pageNastavitve(root); };
  const sub = subpage();
  const load = (on, url) => (on === sub ? get(url) : null);   // only what the open sub-page shows
  const [rounds, classes, sig, discord, alerts, backups] = await Promise.all([load('splosno', '/api/rounds'), load('oddelki', '/api/classes'),
    load('podpis', '/api/email-signature'), load('discord', '/api/discord'), load('discord', '/api/discord/alerts'),
    meta.admin ? load('splosno', '/api/backups') : null]);
  const addForm = (label, onAdd) => {
    const i = el('input');
    return el('div', { class: 'controls' }, el('label', {}, label, i), el('button', { onclick: async () => { await onAdd(i.value); reload(); } }, T('Dodaj')));
  };

  // ---- the round's content language: Discord, day labels, default e-mails (the page's own language is in the header) ----
  const languageSection = () => [
    el('h2', {}, T('Jezik vsebine')),
    el('p', {}, T('V tem jeziku so sporočila na Discordu, imena dni, privzete predloge emailov in tabele v emailih te runde. ') +
      T('Jezik strani izbereš zgoraj desno (🌐), vsak brskalnik zase.')),
    el('div', { class: 'controls' }, el('label', {}, T('Jezik vsebine'),
      select(LANGS, meta.language, async v => { await api('PUT', '/api/language', { language: v }); reload(); }))),
  ];

  // ---- rounds ----
  const roundsSection = () => [
    el('h2', {}, T('Runde predstavitev')),
    el('p', {}, T('Vsaka runda ima svoje oddelke, termine, predavatelje in dijake; med rundami preklapljaš zgoraj (Runda). ') +
      T('Novo rundo ustvariš s čarovnikom: ime, obdobje in dnevi, nato izbereš, kaj prenese iz obstoječe runde (profesorje, oddelke, dijake …); termini in predavatelji so prazni.')),
    roundWizard(rounds, reload),
    el('table', {}, el('thead', {}, el('tr', {}, [T('Runda'), T('Ustvarjena'), ''].map(h => el('th', {}, h)))),
      el('tbody', {}, rounds.map(r => el('tr', { class: r.id === meta.round.id ? 'chosen' : '' },
        el('td', {}, input(r.name, async v => { await api('PATCH', `/api/rounds/${r.id}`, { name: v }); reload(); }, { class: 'wide' })),
        el('td', {}, new Date(r.created_at).toLocaleDateString(LOCALE)),
        el('td', {}, r.id === meta.round.id ? el('small', { class: 'status' }, T('trenutna')) : el('button', { onclick: () => { setPref('round', r.id); reload(); } }, T('Odpri')),
          rounds.length > 1 && delButton(T('Izbrišem rundo "{name}"? Njena baza se shrani v data/backups/.', { name: r.name }), `/api/rounds/${r.id}`,
            () => { if (r.id === meta.round.id) clearPref('round'); reload(); })))))),
  ];

  // ---- database file of this round ----
  const dbSection = () => {
    const dbFile = el('input', { type: 'file', accept: '.db,.sqlite,.sqlite3' });
    const dbMsg = el('div', { class: 'report' }, sessionStorage.getItem('db.report') || '');
    sessionStorage.removeItem('db.report');
    const importDb = async () => {
      const f = dbFile.files[0];
      if (!f) { toast(T('Najprej izberi datoteko .db'), true); return; }
      if (!confirm(T('Uvozim "{name}" v rundo "{name2}"? Vsi podatki te runde bodo zamenjani s podatki iz te datoteke.\nTrenutna baza runde se prej shrani v data/backups/.', { name: f.name, name2: meta.round.name }))) return;
      toast(T('Uvažam bazo …'));
      const send = confirmed => request('/api/db/import' + (confirmed ? '?confirm=1' : ''),
        { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: f });
      let res = await send(false), data = await res.json().catch(() => ({}));
      // a file from another round (or an older one) needs a second yes
      if (res.status === 409 && data.confirm) {
        if (!confirm(T('{error}\n\nSi res prepričan, da želiš s to datoteko zamenjati vse podatke runde "{name}"?', { error: data.error, name: meta.round.name }))) { toast(T('Uvoz preklican')); return; }
        res = await send(true); data = await res.json().catch(() => ({}));
      }
      if (!res.ok) { toast(data.error || T('Napaka {status}', { status: res.status }), true); dbMsg.textContent = '✗ ' + (data.error || T('Napaka {status}', { status: res.status })); return; }
      sessionStorage.setItem('db.report', T('✓ Uvoženo: {class} oddelkov, {student} dijakov, {presenter} predavateljev, {teacher} profesorjev.\nPrejšnja baza je shranjena v {backup}', { class: data.counts.class, student: data.counts.student, presenter: data.counts.presenter, teacher: data.counts.teacher, backup: data.backup }));
      toast(T('Baza uvožena')); reload();
  };
  return [
    el('h2', {}, T('Baza podatkov — runda {name}', { name: meta.round.name })),
    el('p', {}, T('Podatki trenutne runde so v eni datoteki. Prenesi kopijo za varnost ali uvozi prej shranjeno kopijo (zamenja samo to rundo).')),
    el('div', { class: 'controls' },
      el('a', { href: `/api/db/export?round=${meta.round.id}`, download: '' }, el('button', { type: 'button' }, T('Prenesi kopijo baze'))),
      // importing replaces the whole round: admins only (the server checks it too)
      ...(meta.admin ? [el('label', {}, T('Uvozi bazo (.db)'), dbFile), el('button', { onclick: importDb }, T('Uvozi'))]
        : [el('small', { class: 'status' }, T('Uvoz baze je samo za admine.'))])),
    dbMsg,
  ];
  };

  // ---- backups in data/backups/ (admins only): download or restore one into the current round ----
  const backupsSection = () => {
    if (!meta.admin || !backups) return [];
    const showAll = pref('backups.all', '') === '1';
    const shown = showAll ? backups : backups.filter(b => b.current);
    const size = n => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} kB`);
    const restore = async b => {
      if (!confirm(T('Obnovim rundo "{round}" iz kopije {name}?\nVsi trenutni podatki te runde bodo zamenjani s podatki iz kopije.\nTrenutna baza se prej shrani v data/backups/ (…-pred-restorom-…).', { round: meta.round.name, name: b.name }))) return;
      toast(T('Obnavljam bazo …'));
      const url = `/api/backups/${enc(b.name)}/restore`;
      const send = confirmed => request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirmed }) });
      let res = await send(false), data = await res.json().catch(() => ({}));
      if (res.status === 409 && data.confirm) {
        if (!confirm(T('{error}\n\nSi res prepričan, da želiš s to kopijo zamenjati vse podatke runde "{name}"?', { error: data.error, name: meta.round.name }))) { toast(T('Obnova preklicana')); return; }
        res = await send(true); data = await res.json().catch(() => ({}));
      }
      if (!res.ok) { toast(data.error || T('Napaka {status}', { status: res.status }), true); return; }
      sessionStorage.setItem('db.report', T('✓ Obnovljeno iz {name}: {class} oddelkov, {student} dijakov, {presenter} predavateljev, {teacher} profesorjev.\nPrejšnja baza je shranjena v {backup}', { name: data.restored, class: data.counts.class, student: data.counts.student, presenter: data.counts.presenter, teacher: data.counts.teacher, backup: data.backup }));
      toast(T('Baza obnovljena')); reload();
    };
    return [
      el('h2', {}, T('Varnostne kopije')),
      el('p', {}, T('Aplikacija sama shrani kopijo baze pred vsako večjo spremembo (migracija, uvoz, uvoz RUR, SQL, sprememba dni, obnova). ') +
        T('Obnovi zamenja podatke trenutne runde s kopijo; trenutna baza se prej shrani kot nova kopija, zato je obnovo mogoče razveljaviti.')),
      el('div', { class: 'controls' }, el('label', { class: 'inline' }, checkbox(showAll, v => { setPref('backups.all', v ? '1' : ''); reload(); }), T('Pokaži kopije vseh rund'))),
      shown.length
        ? el('table', {}, el('thead', {}, el('tr', {}, [T('Kopija'), T('Runda'), T('Ustvarjena'), T('Velikost'), ''].map(h => el('th', {}, h)))),
          el('tbody', {}, shown.map(b => el('tr', {},
            el('td', {}, el('code', {}, b.name)),
            el('td', {}, b.deleted ? T('izbrisana runda') : b.round || '—'),
            el('td', {}, new Date(b.mtime).toLocaleString(LOCALE)),
            el('td', {}, size(b.size)),
            el('td', {},
              el('a', { href: `/api/backups/${enc(b.name)}?round=${meta.round.id}`, download: b.name }, el('button', { type: 'button' }, T('Prenesi'))), ' ',
              el('button', { onclick: () => restore(b) }, T('Obnovi')))))))
        : el('p', {}, el('em', {}, showAll ? T('Ni varnostnih kopij.') : T('Ta runda še nima varnostnih kopij.'))),
    ];
  };

  // ---- limits and period times ----
  const limit = (key, label, help) => el('label', { title: help }, label,
    input(meta.settings[key], async v => { try { await api('PATCH', '/api/settings', { [key]: v }); } catch { /* toast shown */ } reload(); },
      { type: 'number', min: key === 'max_alternatives' ? 0 : 1, class: 'num' }));
  const periodRow = p => {
    const t = meta.period_times.find(x => x.period === p) || { period: p, start_time: null, end_time: null };
    const save = async (field, v) => {
      const prev = t[field]; t[field] = v || null;
      try { await api('PUT', `/api/period-times/${p}`, { start_time: t.start_time, end_time: t.end_time }); await loadMeta(); }
      catch { t[field] = prev; reload(); }
    };
    return el('tr', {}, el('th', {}, T('{p}. ura', { p })),
      el('td', {}, input(t.start_time, v => save('start_time', v), { type: 'time' })),
      el('td', {}, input(t.end_time, v => save('end_time', v), { type: 'time' })));
  };
  const limitsSection = () => [
    el('h2', {}, T('Omejitve')),
    el('div', { class: 'controls' },
      limit('max_periods', T('Največ ur na dan'), T('Koliko ur prikažejo urniki (1–20)')),
      limit('max_alternatives', T('Največ alternativ'), T('Koliko alternativ poleg primarne opcije ima vsak oddelek (0–10)')),
      limit('max_presenters', T('Največ predavateljev'), T('Koliko predavateljev lahko ima ena predstavitev (1–20)'))),
    el('h2', {}, T('Časi ur')),
    el('p', {}, T('Začetek in konec vsake ure. Po koncu ure izbranega termina se predstavitev pokaže na strani '), el('a', { href: '#minili' }, T('Minili termini')), '.'),
    el('div', { class: 'controls' }, el('button', { onclick: async () => {
      if (!confirm(T('Zamenjam čase ur s časi z v.sync.si?'))) return;
      toast(T('Prebrani časi {0} ur', { 0: (await api('POST', '/api/period-times/import')).periods })); reload();
    } }, T('Preberi čase z v.sync.si'))),
    el('table', {}, el('thead', {}, el('tr', {}, [T('Ura'), T('Začetek'), T('Konec')].map(h => el('th', {}, h)))),
      el('tbody', {}, Array.from({ length: meta.settings.max_periods + 1 }, (_, p) => periodRow(p)))),
  ];

  // ---- classes: generator, add, delete ----
  const classesSection = () => {
    const existing = new Set(classes.map(c => c.code)), checked = new Set();
    const delBtn = el('button', { disabled: true, onclick: async () => {
      if (!confirm(T('Izbrišem {size} oddelkov ({1}) z vsemi termini in predavatelji?', { size: checked.size, 1: [...checked].join(', ') }))) return;
      for (const code of checked) await api('DELETE', `/api/classes/${enc(code)}`);
      reload();
    } }, T('Izbriši izbrane'));
    const toggle = (code, on) => {
      on ? checked.add(code) : checked.delete(code);
      delBtn.disabled = !checked.size; delBtn.textContent = checked.size ? T('Izbriši izbrane ({size})', { size: checked.size }) : T('Izbriši izbrane');
  };
  const gSmer = el('input', { value: pref('gen.smer', 'G, E, R') }), gLet = el('input', { value: pref('gen.let', '1-4'), class: 'room' }),
    gOdd = el('input', { value: pref('gen.odd', 'A-D'), class: 'room' }), gPreview = el('div', { class: 'report' });
  let generated = [];
  // existing classes green (skipped), new ones red (created)
  const preview = () => {
    try {
      const sm = parseSpec(gSmer.value, 'letter'), le = parseSpec(gLet.value, 'num'), od = parseSpec(gOdd.value, 'letter');
      generated = sm.flatMap(a => le.flatMap(b => od.map(c => a + b + c)));
      const fresh = generated.filter(c => !existing.has(c)).length;
      gPreview.replaceChildren(...(generated.length ? [
        el('div', { class: 'chips' }, generated.map(c => el('span', { class: 'chip ' + (existing.has(c) ? 'c-green' : 'c-red'),
          title: existing.has(c) ? T('Že obstaja — se preskoči') : T('Nov — bo ustvarjen') }, c))),
        el('div', {}, T('{n} kombinacij — novih: {fresh}, že obstaja: {2}', { n: generated.length, fresh, 2: generated.length - fresh })),
        legend([['c-green', T('Že obstaja (se preskoči)')], ['c-red', T('Nov (bo ustvarjen)')]]),
      ] : []));
    } catch (e) { generated = []; gPreview.textContent = '✗ ' + e.message; }
  };
  [gSmer, gLet, gOdd].forEach(i => i.addEventListener('input', preview));
  preview();
  const generate = async () => {
    const fresh = generated.filter(c => !existing.has(c));
    if (!fresh.length) { toast(T('Ni novih oddelkov'), true); return; }
    setPref('gen.smer', gSmer.value); setPref('gen.let', gLet.value); setPref('gen.odd', gOdd.value);
    toast(T('Dodanih {0} oddelkov', { 0: (await api('POST', '/api/classes/bulk', { codes: fresh })).created.length })); reload();
  };
  const newCode = el('input', { placeholder: T('npr. G4A'), class: 'room' });
  return [
    el('h2', {}, T('Oddelki ({n})', { n: classes.length })),
    el('p', {}, T('Generator ustvari vse kombinacije črka + številka + črka (npr. G, E, R × 1-4 × A-D → G1A … R4D). Obstoječi oddelki se preskočijo.')),
    el('div', { class: 'controls' },
      el('label', {}, T('Smeri (črke)'), gSmer), el('label', {}, T('Letniki'), gLet), el('label', {}, T('Oddelki (črke)'), gOdd),
      el('button', { onclick: generate }, T('Ustvari oddelke'))),
    gPreview,
    el('div', { class: 'controls' }, el('label', {}, T('En oddelek'), newCode),
      el('button', { onclick: async () => { await api('POST', '/api/classes', { code: newCode.value }); reload(); } }, T('Dodaj')), delBtn),
    el('table', {}, el('tbody', {}, classes.map(c => el('tr', {},
      el('td', {}, checkbox(false, v => toggle(c.code, v))),
      el('td', {}, input(c.code, async v => { await api('PATCH', `/api/classes/${enc(c.code)}`, { code: v }); reload(); }, { class: 'room' })),
      el('td', {}, el('small', {}, c.presenters.length ? `${c.presenters.length} predav.` : '')),
      el('td', {}, delButton(T('Izbrišem oddelek {code} z vsemi termini in predavatelji?', { code: c.code }), `/api/classes/${enc(c.code)}`, reload)))))),
  ];
  };

  // ---- teachers, days, stanja ----
  const stanjeRow = s => {
    const label = el('td', {}, s.label);
    paintColor(label, s.color);
    const patch = async body => { await api('PATCH', `/api/stanja/${enc(s.label)}`, body); await loadMeta(); };
    return el('tr', {}, label,
      el('td', { class: 'nowrap' },
        el('input', { type: 'color', value: s.color || '#ffffff', class: 'swatch',
          onchange: async e => { s.color = e.target.value; paintColor(label, s.color); await patch({ color: s.color }); } }),
        el('button', { class: 'mini', title: T('Brez barve'), onclick: async () => { await patch({ color: null }); reload(); } }, '✕')),
      el('td', { class: 'center' }, checkbox(s.confirmed, v => patch({ confirmed: v }))),
      el('td', { class: 'center' }, checkbox(s.done, v => patch({ done: v }))),
      el('td', {}, delButton(T('Izbrišem stanje "{label}"?', { label: s.label }), `/api/stanja/${enc(s.label)}`, reload)));
  };
  // Many teachers' e-mails at once (pasted from a sheet, a mail's recipients …)
  const emailsImport = () => {
    const ta = el('textarea', { rows: 4, class: 'paste', placeholder: T('Ime Priimek <ime.priimek@sola.si>\nPriimek Ime; ime.priimek@sola.si') });
    const done = sessionStorage.getItem('teachers.report') || '';
    sessionStorage.removeItem('teachers.report');
    const report = el('div', { class: 'report' }, done);
    return el('details', { open: !!done }, el('summary', {}, T('Vnesi emaile več profesorjev naenkrat')),
      el('p', {}, T('En profesor na vrstico: ime in email v poljubni obliki (npr. kopirano iz preglednice ali seznama prejemnikov). ') +
        T('Vrstni red imena in priimka ter šumniki niso pomembni; profesor mora že biti na seznamu.')),
      ta, el('div', {}, el('button', { type: 'button', onclick: async () => {
        const r = await api('POST', '/api/teachers/emails', { text: ta.value });
        await loadMeta();
        const lines = [T('✓ Shranjenih emailov: {n}', { n: r.set.length })];
        if (r.unknown.length) lines.push(T('Ni na seznamu profesorjev ({n}):', { n: r.unknown.length }), ...r.unknown.map(l => `  ${l}`));
        if (r.invalid.length) lines.push(T('Brez emaila ({n}):', { n: r.invalid.length }), ...r.invalid.map(l => `  ${l}`));
        sessionStorage.setItem('teachers.report', lines.join('\n'));
        reload();
      } }, T('Shrani emaile'))),
      report);
  };
  // E-mail signature (HTML or plain text) added to every e-mail of the Emaili page. The server cleans it; the preview
  // shows the cleaned version and what was removed.
  const signatureSection = () => {
    let saved = sig.source, seq = 0, timer = null;
    const ta = el('textarea', { class: 'signature-src', rows: 8, spellcheck: 'false', 'data-key': 'signature',
      placeholder: T('Jaka Novak\nFIRST Tech Challenge Slovenija\n\nali HTML, npr. <b>Jaka Novak</b><br><a href="https://…">…</a>'), oninput: () => edited() });
    ta.value = sig.source;
    const box = el('div', { class: 'email-preview signature-preview' });
    let frame = null;
    const removed = el('div', { class: 'report' });
    const state = el('span', { class: 'email-state' });
    const saveBtn = el('button', { type: 'button', onclick: () => save(ta.value) }, T('Shrani podpis'));
    const clearBtn = el('button', { type: 'button', onclick: () => { if (confirm(T('Odstranim podpis?'))) save(''); } }, T('Odstrani podpis'));
    const show = r => {
      if (r.html) { frame = emailFrame(r.html, frame); if (!box.contains(frame)) box.replaceChildren(frame); }   // sanitized by the server
      else box.replaceChildren(el('span', { class: 'missing' }, T('(brez podpisa)')));
      removed.textContent = r.removed.length ? T('Odstranjeno iz HTML-ja (ni dovoljeno v emailu): {0}', { 0: r.removed.join(', ') }) : '';
    };
    const showState = () => {
      const dirty = ta.value.trim() !== saved;
      state.textContent = dirty ? T('● Neshranjene spremembe') : saved ? T('Shranjeno') : T('Ni podpisa');
      state.className = 'email-state' + (dirty ? ' dirty' : '');
      saveBtn.disabled = !dirty; clearBtn.disabled = !saved && !ta.value.trim();
    };
    const edited = () => {
      showState();
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const n = ++seq;
        try { const r = await api('POST', '/api/email-signature/preview', { source: ta.value }, { quiet: true }); if (n === seq) show(r); } catch { /* toast shown */ }
      }, 300);
    };
    async function save(source) {
      const r = await api('PUT', '/api/email-signature', { source });
      saved = r.source; ta.value = r.source; show(r); showState();
    }
    // Pasting formatted text (e.g. a signature copied from an e-mail in Gmail) takes its HTML instead of the plain text
    const pasteBox = el('div', { class: 'signature-paste', contenteditable: 'true', tabindex: 0,
      onpaste: e => {
        const html = e.clipboardData.getData('text/html');
        e.preventDefault();
        if (!html) { toast(T('V odložišču ni oblikovanega besedila — prilepi ga kar v polje HTML.'), true); return; }
        ta.value = html.replace(/^[\s\S]*?<!--StartFragment-->|<!--EndFragment-->[\s\S]*$/g, '').replace(/^\s*<meta[^>]*>/i, '').trim();
        edited(); toast(T('Oblikovan podpis prilepljen kot HTML — preveri predogled in shrani.'));
      },
      onkeydown: e => { if (e.key !== 'Tab' && !e.ctrlKey && !e.metaKey) e.preventDefault(); } }, T('Klikni sem in prilepi (Ctrl+V) oblikovan podpis'));
    show(sig); showState();
    return [
      el('h2', {}, T('Email podpis')),
      el('p', {}, T('Podpis se doda na konec vseh emailov s strani '), el('a', { href: '#emaili' }, T('Emaili')),
        T(' (predogled, Kopiraj email, .eml in .mbox osnutki), v vrstico pod besedilom. Vpiši navadno besedilo (vsaka vrstica ostane svoja) ali HTML. ') +
        T('Če ima Gmail ali Thunderbird že svoj podpis, ga tam izklopi, sicer bo podpis dvakrat.')),
      el('p', {}, el('small', {}, T('Varnost: HTML se pred uporabo očisti. Ostanejo oblikovanje, tabele, povezave (https, mailto, tel) in slike (https ali vdelane data:image); ') +
        T('skripte, slogi <style>, iframe, obrazci, atributi on… in povezave javascript: se odstranijo. Podpis velja za to rundo in se prenese v novo rundo.'))),
      el('div', { class: 'email-cols' },
        el('section', {},
          el('label', { class: 'email-field' }, T('Podpis (besedilo ali HTML)'), ta),
          pasteBox,
          el('div', { class: 'table-tools' }, saveBtn, clearBtn, state)),
        el('section', {}, el('div', { class: 'email-field' }, T('Predogled')), box, removed)),
    ];
  };

  // ---- Discord: daily message with the day's presentations ----
  const discordSection = () => {
    const checkOut = el('div', { class: 'muted' });
    const url = el('input', { id: 'discord-url', class: 'wide', type: 'url', placeholder: 'https://discord.com/api/webhooks/…', autocomplete: 'off' });
    const time = el('input', { type: 'time', value: discord.time });
    const today = now(meta.simulated).toLocaleDateString('sv-SE');   // local YYYY-MM-DD (simulated on staging with ?time=)
    const day = el('select', {}, el('option', { value: '' }, T('danes')),
      discord.days.map(d => el('option', { value: d.id }, d.label + (d.iso === today ? T(' (danes)') : ''))));
    const current = discord.source === 'nastavitve' ? T('nastavljen tukaj')
      : discord.source === 'env' ? T('iz okolja, spremenljivka DISCORD_WEBHOOK_URL')
      : discord.staging ? T('ni nastavljen v okolju — staging ne pošilja sporočil') : T('ni nastavljen — sporočila se ne pošiljajo');
    // Where it posts (server, channel, webhook name), asked from Discord after the page is shown
    const target = el('p', { class: 'muted' }, T('Preverjam pri Discordu …'));
    if (discord.source) get('/api/discord/webhook').then(w => {
      if (w.error) return target.replaceChildren(T('⚠️ Podatkov o webhooku ni bilo mogoče dobiti: {error}', { error: w.error }));
      const named = (name, id) => name ? el('b', {}, name) : el('span', { title: T('Discord imena ne pove') }, T('id {id}', { id }));
      target.classList.remove('muted');
      target.replaceChildren(el('span', {}, T('Pošilja na: '),
        T('strežnik '), named(w.guild_name, w.guild_id), ' · ',
        T('kanal '), w.channel_name ? el('b', {}, '#' + w.channel_name) : named(null, w.channel_id),
        w.channel_url ? [' (', el('a', { href: w.channel_url, target: '_blank', rel: 'noopener' }, T('odpri v Discordu')), ')'] : '',
        w.name ? [' · ', T('ime webhooka '), el('b', {}, w.name)] : '',
        (!w.guild_name || !w.channel_name) ? el('div', {}, el('small', { class: 'muted' },
          T('Webhook od Discorda dobi le id-je, ne imen. ') +
          (!w.guild_name ? T('Ime strežnika se pokaže, če ima strežnik vklopljen Widget (Nastavitve strežnika → Widget). ') : '') +
          (!w.channel_name ? T('Kanal odpre povezava »odpri v Discordu«.') : ''))) : ''));
    }).catch(() => target.replaceChildren(T('⚠️ Podatkov o webhooku ni bilo mogoče dobiti.')));
    const saveUrl = async v => { await api('PUT', '/api/discord', { url: v }); reload(); };
    return [
      el('h2', {}, 'Discord'),
      el('p', {}, T('Vsak dan ob izbrani uri se na Discord pošljejo predstavitve tistega dne (dan iz Dnevi predstavitev) s predvidenimi dijaki. ') +
        T('Nepotrjene (stanje ni Potrjeno ali Opravljeno) so oranžne in označene ⚠️ NEPOTRJENO. Na dan brez predstavitev se ne pošlje nič. ') +
        T('Pred pošiljanjem se ure preverijo z v.sync.si: sporočilo našteje, kje se ne ujemajo (odpadla ura, druga učilnica, predmet, učitelj ali čas ure).')),
      el('p', {}, el('small', {}, T('Webhook naredi v Discordu: Nastavitve kanala → Integracije → Webhooki → Nov webhook → Kopiraj URL. ') +
        T('URL je skrivnost (kdor ga ima, lahko piše v kanal), zato je tu prikazan le strežnik in kanal, kamor pošilja. Velja za to rundo in se prenese v novo rundo; ') +
        T('če ni vpisan, se uporabi spremenljivka DISCORD_WEBHOOK_URL (Portainer → stack → Environment variables).'))),
      el('p', {}, 'Webhook: ', el('b', { title: discord.hint || '' }, current), discord.last_sent ? T(' · nazadnje poslano {0}', { 0: discord.last_sent.split('-').reverse().map(Number).join('. ') }) : ''),
      discord.source && target,
      discord.staging && el('p', {}, el('small', {},
        T('🚧 Staging: sporočila gredo samo na webhook iz spremenljivke DISCORD_WEBHOOK_URL v staging stacku (Portainer → stack → ') +
        T('Environment variables), npr. v ločen testni kanal, in so označena [STAGING]. Webhook, shranjen v bazi, se tu nikoli ne uporabi.'),
        discord.ignored ? T(' Ta baza ima shranjen webhook (verjetno uvožen iz produkcije) — prezrt.') : '')),
      discord.staging
        ? (discord.ignored && el('div', { class: 'controls' },
            el('button', { onclick: () => confirm(T('Odstranim webhook, shranjen v bazi?')) && saveUrl('') }, T('Odstrani webhook iz baze'))))
        : el('div', { class: 'controls' },
            el('label', {}, discord.source === 'nastavitve' ? T('Nov webhook URL') : T('Webhook URL'), url),
            el('button', { onclick: () => saveUrl(url.value) }, T('Shrani')),
            discord.source === 'nastavitve' && el('button', { onclick: () => confirm(T('Odstranim webhook iz Nastavitev?')) && saveUrl('') }, T('Odstrani'))),
      el('div', { class: 'controls' },
        el('label', {}, T('Čas pošiljanja'), time),
        el('button', { onclick: async () => { await api('PUT', '/api/discord', { time: time.value || '07:00' }); reload(); } }, T('Shrani čas'))),
      el('div', { class: 'controls' },
        el('label', {}, T('Testno pošlji dan'), day),
        el('button', { onclick: async e => {
          e.target.disabled = true;
          try {
            const r = await api('POST', '/api/discord/test', { day_id: day.value || null, url: (!discord.staging && url.value) || null }, { quiet: true });
            toast(r.presentations ? T('Poslano na Discord: {presentations} predstavitev ({unconfirmed} nepotrjenih)', { presentations: r.presentations, unconfirmed: r.unconfirmed }) : T('Poslano na Discord: {day} ni predstavitev', { day: r.day }));
          } catch { /* toast shown */ } finally { e.target.disabled = false; }
        } }, T('Pošlji test zdaj')),
        el('button', { onclick: async e => {
          e.target.disabled = true;
          try {
            const r = await api('GET', `/api/discord/check${day.value ? `?day_id=${day.value}` : ''}`, undefined, { quiet: true });
            const issues = Object.entries(r.issues || {});
            checkOut.replaceChildren(
              el('b', {}, `${r.day}: `),
              r.error ? T('preverjanje ni uspelo ({error})', { error: r.error }) : !r.presentations ? T('ni predstavitev')
                : issues.length ? T('{n} od {presentations} se ne ujema z v.sync.si', { n: issues.length, presentations: r.presentations }) : T('vseh {presentations} se ujema z v.sync.si ✅', { presentations: r.presentations }),
              (issues.length || r.times?.length) ? el('ul', {}, [
                ...issues.map(([code, list]) => el('li', {}, el('b', {}, code), ': ', list.join(' · '))),
                ...(r.times || []).map(t => el('li', {}, T('čas '), t)),
              ]) : null);
          } catch { /* toast shown */ } finally { e.target.disabled = false; }
        } }, T('Preveri z v.sync.si'))),
      checkOut,
      el('p', {}, el('small', {}, T('Test pošlje sporočilo takoj (označeno kot testno). ') + (discord.staging ? T('Na stagingu gre vedno na webhook iz okolja.') : T('Če je zgoraj vpisan nov URL, ga test preizkusi, ne da bi ga shranil.')))),
      ...alertSection(),
    ];
  };

  // ---- '!' comments: Discord alert 10 minutes before the presentation ----
  const alertSection = () => {
    const fmt = iso => T('{0}. {1}. ob {2}', { 0: Number(iso.slice(8, 10)), 1: Number(iso.slice(5, 7)), 2: iso.slice(11, 16) });
    const testAlerts = async (e, key) => {
      e.target.disabled = true;
      try {
        const r = await api('POST', '/api/discord/alerts/test', { key, url: (!discord.staging && document.querySelector('#discord-url')?.value) || null }, { quiet: true });
        toast(r.sent.length ? T('Poslano testno opozorilo: {0}', { 0: r.sent.map(a => a.code).join(', ') }) : T('Ob {0} ni nobeno opozorilo na vrsti', { 0: fmt(r.now) }));
      } catch { /* toast shown */ } finally { e.target.disabled = false; }
    };
    const state = a => a.sent_at ? T('✓ poslano {0}', { 0: fmt(a.sent_at) }) : a.due ? T('⏰ na vrsti zdaj') : a.at < alerts.now ? T('zamujeno (ni bilo poslano)') : T('čaka');
    return [
      el('h3', {}, T('Opozorila 10 min pred predstavitvijo')),
      el('p', {}, T('Komentar izbrane opcije (Termini), ki se začne s klicajem (!), se na Discord pošlje še posebej 10 minut pred začetkom ') +
        T('predstavitve (enkrat; če se komentar ali termin spremeni, se pošlje znova). Brez klicaja je komentar le v jutranjem sporočilu in na Trenutno poteka. ') +
        T('Čas: {0}{1}.', { 0: fmt(alerts.now), 1: meta.simulated ? T(' (simuliran — pravo opozorilo vedno upošteva pravi čas)') : '' })),
      alerts.alerts.length
        ? el('table', {}, el('thead', {}, el('tr', {}, [T('Oddelek'), T('Termin'), T('Pošlje se'), T('Komentar'), T('Stanje'), ''].map(h => el('th', {}, h)))),
            el('tbody', {}, alerts.alerts.map(a => el('tr', { class: a.due && !a.sent_at ? 'chosen' : null },
              el('th', {}, a.code), el('td', {}, T('{day_label}, {period}. ura ({start_time}{3})', { day_label: a.day_label, period: a.period, start_time: a.start_time, 3: a.end_time ? '–' + a.end_time : '' })),
              el('td', {}, fmt(a.at)), el('td', {}, a.comment), el('td', {}, state(a)),
              el('td', {}, el('button', { class: 'mini', onclick: e => testAlerts(e, a.key) }, T('Pošlji test')))))))
        : el('p', { class: 'muted' }, T('Ni opozoril: nobena izbrana opcija na dnevu z datumom nima komentarja, ki se začne z !.')),
      el('div', { class: 'controls' }, el('button', { onclick: e => testAlerts(e, null),
        title: T('Pošlje (kot test) opozorila, ki so na vrsti ob trenutnem času — na stagingu ob simuliranem času (?time=)') }, T('Pošlji test opozoril, ki so na vrsti zdaj'))),
    ];
  };

  // Teachers in as many side-by-side tables as fit the width (top to bottom, then the next column), so the long list
  // needs less scrolling. Split in JS: CSS columns don't break a table in Firefox. No header row: the placeholders say it.
  const teachersSection = () => {
    const teacherRows = meta.teachers.map(t => el('tr', {},
      el('td', {}, input(t, async v => { await api('PATCH', `/api/teachers/${enc(t)}`, { name: v }); reload(); }, { class: 'wide', placeholder: T('Ime Priimek') })),
      el('td', {}, input(meta.teacher_emails?.[t], async v => { await api('PATCH', `/api/teachers/${enc(t)}`, { email: v }); await loadMeta(); },
        { class: 'email', type: 'email', placeholder: T('ime.priimek@…') })),
      el('td', {}, delButton(T('Izbrišem {t}?', { t }), `/api/teachers/${enc(t)}`, reload))));
    const teacherCols = el('div', { class: 'teacher-cols' });
    let teacherColCount = 0;
    const teacherObserver = new ResizeObserver(() => {
      if (!teacherCols.isConnected) { teacherObserver.disconnect(); return; }
      const colWidth = 32 * parseFloat(getComputedStyle(teacherCols).fontSize), gap = 24;   // keep in sync with style.css
      const n = Math.max(1, Math.min(teacherRows.length, Math.floor((teacherCols.clientWidth + gap) / (colWidth + gap))));
      if (n === teacherColCount) return;
      teacherColCount = n;
      const per = Math.ceil(teacherRows.length / n);
      teacherCols.style.gridTemplateColumns = `repeat(${n}, minmax(0, 1fr))`;
      teacherCols.replaceChildren(...Array.from({ length: Math.ceil(teacherRows.length / per) },
        (_, i) => el('table', {}, el('tbody', {}, teacherRows.slice(i * per, (i + 1) * per)))));
    });
    teacherObserver.observe(teacherCols);
    return [
      el('h2', {}, T('Profesorji ({n})', { n: meta.teachers.length })),
      addForm(T('Nov profesor'), name => api('POST', '/api/teachers', { name })),
      el('p', {}, T('Email se vpiše v polje Za (To) emailov na strani Emaili; brez njega ostane polje prazno.')),
      teacherCols,
      emailsImport(),
    ];
  };
  // Period of the presentations (start / end date): Monday–Friday days are generated from it. Labels are just the
  // weekday within one week, weekday + date when the period spans more weeks.
  const daysSection = () => {
    const range = meta.day_range || {};
    const start = el('input', { type: 'date', value: range.start || '' }), end = el('input', { type: 'date', value: range.end || '' });
    const saveRange = async (confirmed = false) => {
      const data = await api('PUT', '/api/day-range', { start: start.value, end: end.value, confirmed }, { quiet: true });
      if (data.confirm) {
        if (confirm(T('{message}\n\nShranim obdobje? Baza se prej shrani v data/backups/.', { message: data.message }))) return saveRange(true);
        toast(T('Obdobje ni spremenjeno')); return;
      }
      toast([T('Obdobje shranjeno'), data.added.length && T('dodanih dni: {n}', { n: data.added.length }), data.removed.length && T('odstranjenih: {0}', { 0: data.removed.join(', ') }),
        data.backup && T('kopija prej: {backup}', { backup: data.backup })].filter(Boolean).join(' · '));
      reload();
    };
    const fmt = iso => iso ? new Date(iso + 'T12:00').toLocaleDateString(LOCALE, { weekday: 'short', day: 'numeric', month: 'numeric', year: 'numeric' }) : '';
    const newDay = el('input', { type: 'date', min: range.start || null, max: range.end || null });
    const del = async d => {
      const use = await get(`/api/days/${d.id}/use`);
      const lost = [use.options && T('termini: {options}', { options: use.options }), use.lessons && T('ure v urnikih dijakov: {lessons}', { lessons: use.lessons })].filter(Boolean).join(', ');
      if (!confirm(T('Izbrišem {label}?{1}', { label: d.label, 1: lost ? T('\nIzbrisano bo tudi vse tega dne ({lost}).', { lost }) : '' }))) return;
      await api('DELETE', `/api/days/${d.id}`); reload();
    };
    return [
      el('h2', {}, T('Dnevi predstavitev')),
      el('p', {}, T('Izberi prvi in zadnji dan predstavitev: dnevi od ponedeljka do petka se ustvarijo sami. Če je obdobje znotraj enega tedna, ') +
        T('so dnevi samo z imenom (SREDA), če traja več tednov, imajo zraven še datum (SREDA 2. 12.). Dan brez predstavitev (praznik …) izbriši spodaj; ') +
        T('ostane izbrisan, dokler ga ne dodaš znova. Dnevi izven novega obdobja se izbrišejo z vsemi termini in urami dijakov tistega dne.')),
      el('div', { class: 'controls' },
        el('label', {}, T('Začetek'), start), el('label', {}, T('Konec'), end),
        el('button', { onclick: () => saveRange() }, T('Shrani obdobje')),
        range.start && el('small', { class: 'status' }, range.multi_week ? T('več tednov: dnevi z datumom') : T('en teden: dnevi brez datuma'))),
      el('table', {}, el('thead', {}, el('tr', {}, el('th', {}, T('Dan')), el('th', {}, T('Datum')), el('th'))),
        el('tbody', {}, meta.days.map(d => el('tr', {},
          el('td', {}, d.label),
          el('td', {}, d.date
            ? input(d.date, async v => { await api('PATCH', `/api/days/${d.id}`, { date: v }); reload(); },
              { type: 'date', title: T('{0} — sprememba datuma prestavi tudi termine in ure dijakov tega dne', { 0: fmt(d.date) }), min: range.start || null, max: range.end || null })
            : el('small', { class: 'status' }, T('brez datuma'))),
          el('td', {}, el('button', { class: 'del', onclick: () => del(d) }, '✕')))))),
      el('div', { class: 'controls' }, el('label', {}, T('Dodaj dan'), newDay),
        el('button', { onclick: async () => { await api('POST', '/api/days', { date: newDay.value }); reload(); } }, T('Dodaj'))),
    ];
  };
  const stanjaSection = () => [
    el('h2', {}, T('Stanja')),
    addForm(T('Novo stanje'), label => api('POST', '/api/stanja', { label })),
    el('p', {}, T('Barva pobarva celico Stanje na strani Termini. "Potrjeno" = izbrana opcija oddelka s tem stanjem je krepka. ') +
      T('"Opravljeno" = to stanje dobi oddelek z gumbom Opravljeno na strani Minili termini.')),
    el('table', {}, el('thead', {}, el('tr', {}, [T('Stanje'), T('Barva'), T('Potrjeno'), T('Opravljeno'), ''].map(h => el('th', {}, h)))),
      el('tbody', {}, meta.stanja.map(stanjeRow))),
  ];

  const content = {
    splosno: () => [...roundsSection(), ...languageSection(), ...dbSection(), ...backupsSection()],
    cas: () => [...daysSection(), ...limitsSection()],
    oddelki: () => [...classesSection(), ...stanjaSection()],
    profesorji: teachersSection,
    podpis: signatureSection,
    discord: discordSection,
  }[sub]();
  const menu = el('nav', { class: 'subnav' }, SUBPAGES.map(([id, label]) =>
    el('a', { href: `#nastavitve/${id}`, class: id === sub ? 'active' : null }, label)));
  root.replaceChildren(el('div', { class: 'settings' }, menu, el('div', { class: 'settings-body' }, ...content)));
}
