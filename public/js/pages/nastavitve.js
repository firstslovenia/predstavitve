// Nastavitve, split into sub-pages with a side menu: rounds + database file, days + limits + period times,
// classes + stanja, teachers, e-mail signature, Discord
import { checkbox, el, emailFrame, input, legend, toast } from '../dom.js';
import { api, clearPref, enc, get, now, pref, request, setPref } from '../api.js';
import { loadMeta, meta, paintColor } from '../meta.js';

// "G, E, R" / "1-4" / "A-D" → list of values (letters upper-cased)
function parseSpec(spec, kind) {
  const out = [];
  for (const tok of String(spec).toUpperCase().split(/[\s,;]+/).filter(Boolean)) {
    const m = tok.match(kind === 'num' ? /^(\d+)(?:-(\d+))?$/ : /^([A-ZČŠŽ])(?:-([A-ZČŠŽ]))?$/);
    if (!m) throw new Error(`"${tok}" ni ${kind === 'num' ? 'številka ali razpon (npr. 1-4)' : 'črka ali razpon (npr. A-D)'}`);
    if (!m[2]) { out.push(m[1]); continue; }
    if (kind === 'num') for (let i = Number(m[1]); i <= Number(m[2]); i++) out.push(String(i));
    else for (let i = m[1].charCodeAt(0); i <= m[2].charCodeAt(0); i++) out.push(String.fromCharCode(i));
  }
  return [...new Set(out)];
}

// Sub-pages (#nastavitve/<id>), listed in the side menu; #nastavitve alone opens the first one
const SUBPAGES = [
  ['splosno', 'Runde in baza'],
  ['cas', 'Dnevi in ure'],
  ['oddelki', 'Oddelki in stanja'],
  ['profesorji', 'Profesorji'],
  ['podpis', 'Email podpis'],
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
  const [rounds, classes, sig, discord, alerts] = await Promise.all([load('splosno', '/api/rounds'), load('oddelki', '/api/classes'),
    load('podpis', '/api/email-signature'), load('discord', '/api/discord'), load('discord', '/api/discord/alerts')]);
  const addForm = (label, onAdd) => {
    const i = el('input');
    return el('div', { class: 'controls' }, el('label', {}, label, i), el('button', { onclick: async () => { await onAdd(i.value); reload(); } }, 'Dodaj'));
  };

  // ---- rounds ----
  const rName = el('input', { placeholder: 'npr. Marec 2027' }), rStudents = el('input', { type: 'checkbox' });
  const roundsSection = () => [
    el('h2', {}, 'Runde predstavitev'),
    el('p', {}, 'Vsaka runda ima svoje oddelke, termine, predavatelje in dijake; med rundami preklapljaš zgoraj (Runda). ' +
      'Nova runda prenese vse iz Nastavitev trenutne runde (omejitve, čase ur, oddelke, profesorje z emaili, dneve, stanja, predloge emailov); termini, stanja oddelkov in predavatelji so prazni.'),
    el('div', { class: 'controls' },
      el('label', {}, 'Ime nove runde', rName),
      el('label', { class: 'inline' }, rStudents, ' prenesi tudi dijake (brez urnikov)'),
      el('button', { onclick: async () => {
        const r = await api('POST', '/api/rounds', { name: rName.value, students: rStudents.checked });
        setPref('round', r.id); toast(`Ustvarjena runda ${r.name}`); reload();
      } }, 'Ustvari novo rundo')),
    el('table', {}, el('thead', {}, el('tr', {}, ['Runda', 'Ustvarjena', ''].map(h => el('th', {}, h)))),
      el('tbody', {}, rounds.map(r => el('tr', { class: r.id === meta.round.id ? 'chosen' : '' },
        el('td', {}, input(r.name, async v => { await api('PATCH', `/api/rounds/${r.id}`, { name: v }); reload(); }, { class: 'wide' })),
        el('td', {}, new Date(r.created_at).toLocaleDateString('sl-SI')),
        el('td', {}, r.id === meta.round.id ? el('small', { class: 'status' }, 'trenutna') : el('button', { onclick: () => { setPref('round', r.id); reload(); } }, 'Odpri'),
          rounds.length > 1 && delButton(`Izbrišem rundo "${r.name}"? Njena baza se shrani v data/backups/.`, `/api/rounds/${r.id}`,
            () => { if (r.id === meta.round.id) clearPref('round'); reload(); })))))),
  ];

  // ---- database file of this round ----
  const dbSection = () => {
    const dbFile = el('input', { type: 'file', accept: '.db,.sqlite,.sqlite3' });
    const dbMsg = el('div', { class: 'report' }, sessionStorage.getItem('db.report') || '');
    sessionStorage.removeItem('db.report');
    const importDb = async () => {
      const f = dbFile.files[0];
      if (!f) { toast('Najprej izberi datoteko .db', true); return; }
      if (!confirm(`Uvozim "${f.name}" v rundo "${meta.round.name}"? Vsi podatki te runde bodo zamenjani s podatki iz te datoteke.\nTrenutna baza runde se prej shrani v data/backups/.`)) return;
      toast('Uvažam bazo …');
      const send = confirmed => request('/api/db/import' + (confirmed ? '?confirm=1' : ''),
        { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: f });
      let res = await send(false), data = await res.json().catch(() => ({}));
      // a file from another round (or an older one) needs a second yes
      if (res.status === 409 && data.confirm) {
        if (!confirm(`${data.error}\n\nSi res prepričan, da želiš s to datoteko zamenjati vse podatke runde "${meta.round.name}"?`)) { toast('Uvoz preklican'); return; }
        res = await send(true); data = await res.json().catch(() => ({}));
      }
      if (!res.ok) { toast(data.error || `Napaka ${res.status}`, true); dbMsg.textContent = '✗ ' + (data.error || `Napaka ${res.status}`); return; }
      sessionStorage.setItem('db.report', `✓ Uvoženo: ${data.counts.class} oddelkov, ${data.counts.student} dijakov, ${data.counts.presenter} predavateljev, ${data.counts.teacher} profesorjev.\nPrejšnja baza je shranjena v ${data.backup}`);
      toast('Baza uvožena'); reload();
  };
  return [
    el('h2', {}, `Baza podatkov — runda ${meta.round.name}`),
    el('p', {}, 'Podatki trenutne runde so v eni datoteki. Prenesi kopijo za varnost ali uvozi prej shranjeno kopijo (zamenja samo to rundo).'),
    el('div', { class: 'controls' },
      el('a', { href: `/api/db/export?round=${meta.round.id}`, download: '' }, el('button', { type: 'button' }, 'Prenesi kopijo baze')),
      el('label', {}, 'Uvozi bazo (.db)', dbFile),
      el('button', { onclick: importDb }, 'Uvozi')),
    dbMsg,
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
    return el('tr', {}, el('th', {}, `${p}. ura`),
      el('td', {}, input(t.start_time, v => save('start_time', v), { type: 'time' })),
      el('td', {}, input(t.end_time, v => save('end_time', v), { type: 'time' })));
  };
  const limitsSection = () => [
    el('h2', {}, 'Omejitve'),
    el('div', { class: 'controls' },
      limit('max_periods', 'Največ ur na dan', 'Koliko ur prikažejo urniki (1–20)'),
      limit('max_alternatives', 'Največ alternativ', 'Koliko alternativ poleg primarne opcije ima vsak oddelek (0–10)'),
      limit('max_presenters', 'Največ predavateljev', 'Koliko predavateljev lahko ima ena predstavitev (1–20)')),
    el('h2', {}, 'Časi ur'),
    el('p', {}, 'Začetek in konec vsake ure. Po koncu ure izbranega termina se predstavitev pokaže na strani ', el('a', { href: '#minili' }, 'Minili termini'), '.'),
    el('div', { class: 'controls' }, el('button', { onclick: async () => {
      if (!confirm('Zamenjam čase ur s časi z v.sync.si?')) return;
      toast(`Prebrani časi ${(await api('POST', '/api/period-times/import')).periods} ur`); reload();
    } }, 'Preberi čase z v.sync.si')),
    el('table', {}, el('thead', {}, el('tr', {}, ['Ura', 'Začetek', 'Konec'].map(h => el('th', {}, h)))),
      el('tbody', {}, Array.from({ length: meta.settings.max_periods + 1 }, (_, p) => periodRow(p)))),
  ];

  // ---- classes: generator, add, delete ----
  const classesSection = () => {
    const existing = new Set(classes.map(c => c.code)), checked = new Set();
    const delBtn = el('button', { disabled: true, onclick: async () => {
      if (!confirm(`Izbrišem ${checked.size} oddelkov (${[...checked].join(', ')}) z vsemi termini in predavatelji?`)) return;
      for (const code of checked) await api('DELETE', `/api/classes/${enc(code)}`);
      reload();
    } }, 'Izbriši izbrane');
    const toggle = (code, on) => {
      on ? checked.add(code) : checked.delete(code);
      delBtn.disabled = !checked.size; delBtn.textContent = checked.size ? `Izbriši izbrane (${checked.size})` : 'Izbriši izbrane';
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
          title: existing.has(c) ? 'Že obstaja — se preskoči' : 'Nov — bo ustvarjen' }, c))),
        el('div', {}, `${generated.length} kombinacij — novih: ${fresh}, že obstaja: ${generated.length - fresh}`),
        legend([['c-green', 'Že obstaja (se preskoči)'], ['c-red', 'Nov (bo ustvarjen)']]),
      ] : []));
    } catch (e) { generated = []; gPreview.textContent = '✗ ' + e.message; }
  };
  [gSmer, gLet, gOdd].forEach(i => i.addEventListener('input', preview));
  preview();
  const generate = async () => {
    const fresh = generated.filter(c => !existing.has(c));
    if (!fresh.length) { toast('Ni novih oddelkov', true); return; }
    setPref('gen.smer', gSmer.value); setPref('gen.let', gLet.value); setPref('gen.odd', gOdd.value);
    toast(`Dodanih ${(await api('POST', '/api/classes/bulk', { codes: fresh })).created.length} oddelkov`); reload();
  };
  const newCode = el('input', { placeholder: 'npr. G4A', class: 'room' });
  return [
    el('h2', {}, `Oddelki (${classes.length})`),
    el('p', {}, 'Generator ustvari vse kombinacije črka + številka + črka (npr. G, E, R × 1-4 × A-D → G1A … R4D). Obstoječi oddelki se preskočijo.'),
    el('div', { class: 'controls' },
      el('label', {}, 'Smeri (črke)', gSmer), el('label', {}, 'Letniki', gLet), el('label', {}, 'Oddelki (črke)', gOdd),
      el('button', { onclick: generate }, 'Ustvari oddelke')),
    gPreview,
    el('div', { class: 'controls' }, el('label', {}, 'En oddelek', newCode),
      el('button', { onclick: async () => { await api('POST', '/api/classes', { code: newCode.value }); reload(); } }, 'Dodaj'), delBtn),
    el('table', {}, el('tbody', {}, classes.map(c => el('tr', {},
      el('td', {}, checkbox(false, v => toggle(c.code, v))),
      el('td', {}, input(c.code, async v => { await api('PATCH', `/api/classes/${enc(c.code)}`, { code: v }); reload(); }, { class: 'room' })),
      el('td', {}, el('small', {}, c.presenters.length ? `${c.presenters.length} predav.` : '')),
      el('td', {}, delButton(`Izbrišem oddelek ${c.code} z vsemi termini in predavatelji?`, `/api/classes/${enc(c.code)}`, reload)))))),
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
        el('button', { class: 'mini', title: 'Brez barve', onclick: async () => { await patch({ color: null }); reload(); } }, '✕')),
      el('td', { class: 'center' }, checkbox(s.confirmed, v => patch({ confirmed: v }))),
      el('td', { class: 'center' }, checkbox(s.done, v => patch({ done: v }))),
      el('td', {}, delButton(`Izbrišem stanje "${s.label}"?`, `/api/stanja/${enc(s.label)}`, reload)));
  };
  // Many teachers' e-mails at once (pasted from a sheet, a mail's recipients …)
  const emailsImport = () => {
    const ta = el('textarea', { rows: 4, class: 'paste', placeholder: 'Ime Priimek <ime.priimek@sola.si>\nPriimek Ime; ime.priimek@sola.si' });
    const done = sessionStorage.getItem('teachers.report') || '';
    sessionStorage.removeItem('teachers.report');
    const report = el('div', { class: 'report' }, done);
    return el('details', { open: !!done }, el('summary', {}, 'Vnesi emaile več profesorjev naenkrat'),
      el('p', {}, 'En profesor na vrstico: ime in email v poljubni obliki (npr. kopirano iz preglednice ali seznama prejemnikov). ' +
        'Vrstni red imena in priimka ter šumniki niso pomembni; profesor mora že biti na seznamu.'),
      ta, el('div', {}, el('button', { type: 'button', onclick: async () => {
        const r = await api('POST', '/api/teachers/emails', { text: ta.value });
        await loadMeta();
        const lines = [`✓ Shranjenih emailov: ${r.set.length}`];
        if (r.unknown.length) lines.push(`Ni na seznamu profesorjev (${r.unknown.length}):`, ...r.unknown.map(l => `  ${l}`));
        if (r.invalid.length) lines.push(`Brez emaila (${r.invalid.length}):`, ...r.invalid.map(l => `  ${l}`));
        sessionStorage.setItem('teachers.report', lines.join('\n'));
        reload();
      } }, 'Shrani emaile')),
      report);
  };
  // E-mail signature (HTML or plain text) added to every e-mail of the Emaili page. The server cleans it; the preview
  // shows the cleaned version and what was removed.
  const signatureSection = () => {
    let saved = sig.source, seq = 0, timer = null;
    const ta = el('textarea', { class: 'signature-src', rows: 8, spellcheck: 'false', 'data-key': 'signature',
      placeholder: 'Jaka Novak\nFIRST Tech Challenge Slovenija\n\nali HTML, npr. <b>Jaka Novak</b><br><a href="https://…">…</a>', oninput: () => edited() });
    ta.value = sig.source;
    const box = el('div', { class: 'email-preview signature-preview' });
    let frame = null;
    const removed = el('div', { class: 'report' });
    const state = el('span', { class: 'email-state' });
    const saveBtn = el('button', { type: 'button', onclick: () => save(ta.value) }, 'Shrani podpis');
    const clearBtn = el('button', { type: 'button', onclick: () => { if (confirm('Odstranim podpis?')) save(''); } }, 'Odstrani podpis');
    const show = r => {
      if (r.html) { frame = emailFrame(r.html, frame); if (!box.contains(frame)) box.replaceChildren(frame); }   // sanitized by the server
      else box.replaceChildren(el('span', { class: 'missing' }, '(brez podpisa)'));
      removed.textContent = r.removed.length ? `Odstranjeno iz HTML-ja (ni dovoljeno v emailu): ${r.removed.join(', ')}` : '';
    };
    const showState = () => {
      const dirty = ta.value.trim() !== saved;
      state.textContent = dirty ? '● Neshranjene spremembe' : saved ? 'Shranjeno' : 'Ni podpisa';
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
        if (!html) { toast('V odložišču ni oblikovanega besedila — prilepi ga kar v polje HTML.', true); return; }
        ta.value = html.replace(/^[\s\S]*?<!--StartFragment-->|<!--EndFragment-->[\s\S]*$/g, '').replace(/^\s*<meta[^>]*>/i, '').trim();
        edited(); toast('Oblikovan podpis prilepljen kot HTML — preveri predogled in shrani.');
      },
      onkeydown: e => { if (e.key !== 'Tab' && !e.ctrlKey && !e.metaKey) e.preventDefault(); } }, 'Klikni sem in prilepi (Ctrl+V) oblikovan podpis');
    show(sig); showState();
    return [
      el('h2', {}, 'Email podpis'),
      el('p', {}, 'Podpis se doda na konec vseh emailov s strani ', el('a', { href: '#emaili' }, 'Emaili'),
        ' (predogled, Kopiraj email, .eml in .mbox osnutki), v vrstico pod besedilom. Vpiši navadno besedilo (vsaka vrstica ostane svoja) ali HTML. ' +
        'Če ima Gmail ali Thunderbird že svoj podpis, ga tam izklopi, sicer bo podpis dvakrat.'),
      el('p', {}, el('small', {}, 'Varnost: HTML se pred uporabo očisti. Ostanejo oblikovanje, tabele, povezave (https, mailto, tel) in slike (https ali vdelane data:image); ' +
        'skripte, slogi <style>, iframe, obrazci, atributi on… in povezave javascript: se odstranijo. Podpis velja za to rundo in se prenese v novo rundo.')),
      el('div', { class: 'email-cols' },
        el('section', {},
          el('label', { class: 'email-field' }, 'Podpis (besedilo ali HTML)', ta),
          pasteBox,
          el('div', { class: 'table-tools' }, saveBtn, clearBtn, state)),
        el('section', {}, el('div', { class: 'email-field' }, 'Predogled'), box, removed)),
    ];
  };

  // ---- Discord: daily message with the day's presentations ----
  const discordSection = () => {
    const checkOut = el('div', { class: 'muted' });
    const url = el('input', { id: 'discord-url', class: 'wide', type: 'url', placeholder: 'https://discord.com/api/webhooks/…', autocomplete: 'off' });
    const time = el('input', { type: 'time', value: discord.time });
    const today = now(meta.simulated).toLocaleDateString('sv-SE');   // local YYYY-MM-DD (simulated on staging with ?time=)
    const day = el('select', {}, el('option', { value: '' }, 'danes'),
      discord.days.map(d => el('option', { value: d.id }, d.label + (d.iso === today ? ' (danes)' : ''))));
    const current = discord.source === 'nastavitve' ? `nastavljen tukaj (${discord.hint})`
      : discord.source === 'env' ? `iz okolja, spremenljivka DISCORD_WEBHOOK_URL (${discord.hint})`
      : discord.staging ? 'ni nastavljen v okolju — staging ne pošilja sporočil' : 'ni nastavljen — sporočila se ne pošiljajo';
    const saveUrl = async v => { await api('PUT', '/api/discord', { url: v }); reload(); };
    return [
      el('h2', {}, 'Discord'),
      el('p', {}, `Vsak dan ob izbrani uri se na Discord pošljejo predstavitve tistega dne (dan iz Dnevi predstavitev) s predvidenimi dijaki. ` +
        'Nepotrjene (stanje ni Potrjeno ali Opravljeno) so oranžne in označene ⚠️ NEPOTRJENO. Na dan brez predstavitev se ne pošlje nič. ' +
        'Pred pošiljanjem se ure preverijo z v.sync.si: sporočilo našteje, kje se ne ujemajo (odpadla ura, druga učilnica, predmet, učitelj ali čas ure).'),
      el('p', {}, el('small', {}, 'Webhook naredi v Discordu: Nastavitve kanala → Integracije → Webhooki → Nov webhook → Kopiraj URL. ' +
        'URL je skrivnost (kdor ga ima, lahko piše v kanal), zato je tu prikazan le njegov konec. Velja za to rundo in se prenese v novo rundo; ' +
        'če ni vpisan, se uporabi spremenljivka DISCORD_WEBHOOK_URL (Portainer → stack → Environment variables).')),
      el('p', {}, 'Webhook: ', el('b', {}, current), discord.last_sent ? ` · nazadnje poslano ${discord.last_sent.split('-').reverse().map(Number).join('. ')}` : ''),
      discord.staging && el('p', {}, el('small', {},
        '🚧 Staging: sporočila gredo samo na webhook iz spremenljivke DISCORD_WEBHOOK_URL v staging stacku (Portainer → stack → ' +
        'Environment variables), npr. v ločen testni kanal, in so označena [STAGING]. Webhook, shranjen v bazi, se tu nikoli ne uporabi.',
        discord.ignored ? ' Ta baza ima shranjen webhook (verjetno uvožen iz produkcije) — prezrt.' : '')),
      discord.staging
        ? (discord.ignored && el('div', { class: 'controls' },
            el('button', { onclick: () => confirm('Odstranim webhook, shranjen v bazi?') && saveUrl('') }, 'Odstrani webhook iz baze')))
        : el('div', { class: 'controls' },
            el('label', {}, discord.source === 'nastavitve' ? 'Nov webhook URL' : 'Webhook URL', url),
            el('button', { onclick: () => saveUrl(url.value) }, 'Shrani'),
            discord.source === 'nastavitve' && el('button', { onclick: () => confirm('Odstranim webhook iz Nastavitev?') && saveUrl('') }, 'Odstrani')),
      el('div', { class: 'controls' },
        el('label', {}, 'Čas pošiljanja', time),
        el('button', { onclick: async () => { await api('PUT', '/api/discord', { time: time.value || '07:00' }); reload(); } }, 'Shrani čas')),
      el('div', { class: 'controls' },
        el('label', {}, 'Testno pošlji dan', day),
        el('button', { onclick: async e => {
          e.target.disabled = true;
          try {
            const r = await api('POST', '/api/discord/test', { day_id: day.value || null, url: (!discord.staging && url.value) || null }, { quiet: true });
            toast(r.presentations ? `Poslano na Discord: ${r.presentations} predstavitev (${r.unconfirmed} nepotrjenih)` : `Poslano na Discord: ${r.day} ni predstavitev`);
          } catch { /* toast shown */ } finally { e.target.disabled = false; }
        } }, 'Pošlji test zdaj'),
        el('button', { onclick: async e => {
          e.target.disabled = true;
          try {
            const r = await api('GET', `/api/discord/check${day.value ? `?day_id=${day.value}` : ''}`, undefined, { quiet: true });
            const issues = Object.entries(r.issues || {});
            checkOut.replaceChildren(
              el('b', {}, `${r.day}: `),
              r.error ? `preverjanje ni uspelo (${r.error})` : !r.presentations ? 'ni predstavitev'
                : issues.length ? `${issues.length} od ${r.presentations} se ne ujema z v.sync.si` : `vseh ${r.presentations} se ujema z v.sync.si ✅`,
              (issues.length || r.times?.length) ? el('ul', {}, [
                ...issues.map(([code, list]) => el('li', {}, el('b', {}, code), ': ', list.join(' · '))),
                ...(r.times || []).map(t => el('li', {}, 'čas ', t)),
              ]) : null);
          } catch { /* toast shown */ } finally { e.target.disabled = false; }
        } }, 'Preveri z v.sync.si')),
      checkOut,
      el('p', {}, el('small', {}, 'Test pošlje sporočilo takoj (označeno kot testno). ' + (discord.staging ? 'Na stagingu gre vedno na webhook iz okolja.' : 'Če je zgoraj vpisan nov URL, ga test preizkusi, ne da bi ga shranil.'))),
      ...alertSection(),
    ];
  };

  // ---- '!' comments: Discord alert 10 minutes before the presentation ----
  const alertSection = () => {
    const fmt = iso => `${Number(iso.slice(8, 10))}. ${Number(iso.slice(5, 7))}. ob ${iso.slice(11, 16)}`;
    const testAlerts = async (e, key) => {
      e.target.disabled = true;
      try {
        const r = await api('POST', '/api/discord/alerts/test', { key, url: (!discord.staging && document.querySelector('#discord-url')?.value) || null }, { quiet: true });
        toast(r.sent.length ? `Poslano testno opozorilo: ${r.sent.map(a => a.code).join(', ')}` : `Ob ${fmt(r.now)} ni nobeno opozorilo na vrsti`);
      } catch { /* toast shown */ } finally { e.target.disabled = false; }
    };
    const state = a => a.sent_at ? `✓ poslano ${fmt(a.sent_at)}` : a.due ? '⏰ na vrsti zdaj' : a.at < alerts.now ? 'zamujeno (ni bilo poslano)' : 'čaka';
    return [
      el('h3', {}, 'Opozorila 10 min pred predstavitvijo'),
      el('p', {}, 'Komentar izbrane opcije (Termini), ki se začne s klicajem (!), se na Discord pošlje še posebej 10 minut pred začetkom ' +
        'predstavitve (enkrat; če se komentar ali termin spremeni, se pošlje znova). Brez klicaja je komentar le v jutranjem sporočilu in na Trenutno poteka. ' +
        `Čas: ${fmt(alerts.now)}${meta.simulated ? ' (simuliran — pravo opozorilo vedno upošteva pravi čas)' : ''}.`),
      alerts.alerts.length
        ? el('table', {}, el('thead', {}, el('tr', {}, ['Oddelek', 'Termin', 'Pošlje se', 'Komentar', 'Stanje', ''].map(h => el('th', {}, h)))),
            el('tbody', {}, alerts.alerts.map(a => el('tr', { class: a.due && !a.sent_at ? 'chosen' : null },
              el('th', {}, a.code), el('td', {}, `${a.day_label}, ${a.period}. ura (${a.start_time}${a.end_time ? '–' + a.end_time : ''})`),
              el('td', {}, fmt(a.at)), el('td', {}, a.comment), el('td', {}, state(a)),
              el('td', {}, el('button', { class: 'mini', onclick: e => testAlerts(e, a.key) }, 'Pošlji test'))))))
        : el('p', { class: 'muted' }, 'Ni opozoril: nobena izbrana opcija na dnevu z datumom nima komentarja, ki se začne z !.'),
      el('div', { class: 'controls' }, el('button', { onclick: e => testAlerts(e, null),
        title: 'Pošlje (kot test) opozorila, ki so na vrsti ob trenutnem času — na stagingu ob simuliranem času (?time=)' }, 'Pošlji test opozoril, ki so na vrsti zdaj')),
    ];
  };

  // Teachers in as many side-by-side tables as fit the width (top to bottom, then the next column), so the long list
  // needs less scrolling. Split in JS: CSS columns don't break a table in Firefox. No header row: the placeholders say it.
  const teachersSection = () => {
    const teacherRows = meta.teachers.map(t => el('tr', {},
      el('td', {}, input(t, async v => { await api('PATCH', `/api/teachers/${enc(t)}`, { name: v }); reload(); }, { class: 'wide', placeholder: 'Ime Priimek' })),
      el('td', {}, input(meta.teacher_emails?.[t], async v => { await api('PATCH', `/api/teachers/${enc(t)}`, { email: v }); await loadMeta(); },
        { class: 'email', type: 'email', placeholder: 'ime.priimek@…' })),
      el('td', {}, delButton(`Izbrišem ${t}?`, `/api/teachers/${enc(t)}`, reload))));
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
      el('h2', {}, `Profesorji (${meta.teachers.length})`),
      addForm('Nov profesor', name => api('POST', '/api/teachers', { name })),
      el('p', {}, 'Email se vpiše v polje Za (To) emailov na strani Emaili; brez njega ostane polje prazno.'),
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
        if (confirm(`${data.message}\n\nShranim obdobje? Baza se prej shrani v data/backups/.`)) return saveRange(true);
        toast('Obdobje ni spremenjeno'); return;
      }
      toast([`Obdobje shranjeno`, data.added.length && `dodanih dni: ${data.added.length}`, data.removed.length && `odstranjenih: ${data.removed.join(', ')}`,
        data.backup && `kopija prej: ${data.backup}`].filter(Boolean).join(' · '));
      reload();
    };
    const fmt = iso => iso ? new Date(iso + 'T12:00').toLocaleDateString('sl-SI', { weekday: 'short', day: 'numeric', month: 'numeric', year: 'numeric' }) : '';
    const newDay = el('input', { type: 'date', min: range.start || null, max: range.end || null });
    const del = async d => {
      const use = await get(`/api/days/${d.id}/use`);
      const lost = [use.options && `termini: ${use.options}`, use.lessons && `ure v urnikih dijakov: ${use.lessons}`].filter(Boolean).join(', ');
      if (!confirm(`Izbrišem ${d.label}?${lost ? `\nIzbrisano bo tudi vse tega dne (${lost}).` : ''}`)) return;
      await api('DELETE', `/api/days/${d.id}`); reload();
    };
    return [
      el('h2', {}, 'Dnevi predstavitev'),
      el('p', {}, 'Izberi prvi in zadnji dan predstavitev: dnevi od ponedeljka do petka se ustvarijo sami. Če je obdobje znotraj enega tedna, ' +
        'so dnevi samo z imenom (SREDA), če traja več tednov, imajo zraven še datum (SREDA 2. 12.). Dan brez predstavitev (praznik …) izbriši spodaj; ' +
        'ostane izbrisan, dokler ga ne dodaš znova. Dnevi izven novega obdobja se izbrišejo z vsemi termini in urami dijakov tistega dne.'),
      el('div', { class: 'controls' },
        el('label', {}, 'Začetek', start), el('label', {}, 'Konec', end),
        el('button', { onclick: () => saveRange() }, 'Shrani obdobje'),
        range.start && el('small', { class: 'status' }, range.multi_week ? 'več tednov: dnevi z datumom' : 'en teden: dnevi brez datuma')),
      el('table', {}, el('thead', {}, el('tr', {}, el('th', {}, 'Dan'), el('th', {}, 'Datum'), el('th'))),
        el('tbody', {}, meta.days.map(d => el('tr', {},
          el('td', {}, d.label),
          el('td', {}, d.date
            ? input(d.date, async v => { await api('PATCH', `/api/days/${d.id}`, { date: v }); reload(); },
              { type: 'date', title: `${fmt(d.date)} — sprememba datuma prestavi tudi termine in ure dijakov tega dne`, min: range.start || null, max: range.end || null })
            : el('small', { class: 'status' }, 'brez datuma')),
          el('td', {}, el('button', { class: 'del', onclick: () => del(d) }, '✕')))))),
      el('div', { class: 'controls' }, el('label', {}, 'Dodaj dan', newDay),
        el('button', { onclick: async () => { await api('POST', '/api/days', { date: newDay.value }); reload(); } }, 'Dodaj')),
    ];
  };
  const stanjaSection = () => [
    el('h2', {}, 'Stanja'),
    addForm('Novo stanje', label => api('POST', '/api/stanja', { label })),
    el('p', {}, 'Barva pobarva celico Stanje na strani Termini. "Potrjeno" = izbrana opcija oddelka s tem stanjem je krepka. ' +
      '"Opravljeno" = to stanje dobi oddelek z gumbom Opravljeno na strani Minili termini.'),
    el('table', {}, el('thead', {}, el('tr', {}, ['Stanje', 'Barva', 'Potrjeno', 'Opravljeno', ''].map(h => el('th', {}, h)))),
      el('tbody', {}, meta.stanja.map(stanjeRow))),
  ];

  const content = {
    splosno: () => [...roundsSection(), ...dbSection()],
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
