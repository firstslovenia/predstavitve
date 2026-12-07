// Nova runda: a step-by-step wizard in Nastavitve → Runde in baza. 1 name, source round and content language,
// 2 period and days (Monday–Friday, holidays unticked), 3 what is copied from the source round, 4 review → POST /api/rounds,
// then the next steps in the new round. The state lives in this module, so it survives the page's re-render.
import { el, parseSpec, toast } from '../dom.js';
import { api, get, pref, setPref } from '../api.js';
import { loadMeta, meta } from '../meta.js';
import { LANGS, LOCALE, P, T } from '../i18n.js';

const STEPS = [T('Osnovno'), T('Dnevi'), T('Kaj prenesem'), T('Pregled')];
const maxDays = () => meta.day_range?.max_days ?? 120;   // longest period (server: MAX_SPAN_DAYS in src/days.js)
let wiz = null;   // { step, name, source, summary, language, start, end, off: Set, teachers, templates, signature, sender, discord, students, classes: Set, created }

const utc = iso => new Date(iso + 'T12:00:00Z');
const addDays = (iso, n) => new Date(utc(iso).getTime() + n * 86400e3).toISOString().slice(0, 10);
const weekdays = (start, end) => {
  const out = [];
  if (!start || !end || end < start || (utc(end) - utc(start)) / 86400e3 > maxDays()) return out;
  for (let d = start; d <= end; d = addDays(d, 1)) if (utc(d).getUTCDay() % 6 !== 0) out.push(d);
  return out;
};
const fmtDay = iso => utc(iso).toLocaleDateString(LOCALE, { weekday: 'long', day: 'numeric', month: 'numeric', timeZone: 'UTC' });
const fmtDate = iso => utc(iso).toLocaleDateString(LOCALE, { day: 'numeric', month: 'numeric', year: 'numeric', timeZone: 'UTC' });
const chosenDays = () => weekdays(wiz.start, wiz.end).filter(d => !wiz.off.has(d));

async function useSource(id) {
  const s = await get(`/api/rounds/${id}/summary`);
  Object.assign(wiz, {
    source: s.id, summary: s, language: s.language,
    teachers: s.teachers > 0, templates: true, signature: true, sender: true, discord: true, students: false, classes: new Set(s.classes), extra: [],
  });
}

async function start(rerender) {
  wiz = { step: 0, name: '', start: '', end: '', off: new Set() };
  await useSource(meta.round.id);
  rerender();
}

// What step n still needs (null = ready)
function problem(n) {
  if (n === 0 && !wiz.name.trim()) return T('Vpiši ime nove runde');
  if (n === 1) {
    if (!wiz.start || !wiz.end) return T('Izberi začetek in konec');
    if (wiz.end < wiz.start) return T('Konec mora biti na ali po začetku');
    if ((utc(wiz.end) - utc(wiz.start)) / 86400e3 > maxDays()) return T('Obdobje je lahko dolgo največ {n} dni', { n: maxDays() });
    if (!chosenDays().length) return T('Izberi vsaj en dan');
  }
  return null;
}

export function roundWizard(rounds, reload) {
  const box = el('div', { class: 'wizard' });
  // re-render, keeping the keyboard focus on the same control (data-key)
  const rerender = () => {
    const key = document.activeElement?.dataset?.key;
    box.replaceChildren(...render());
    if (key) box.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus();
  };
  // live: re-render on change (dates: the list of days), not on every key
  const field = (key, { live, ...attrs } = {}) => el('input', { value: wiz[key], ...attrs,
    oninput: e => { wiz[key] = e.target.value; }, onchange: live ? () => rerender() : null });
  const check = (on, label, onchange, attrs = {}) =>
    el('label', { class: 'inline' }, el('input', { type: 'checkbox', checked: on, 'data-key': 'w:' + label, ...attrs, onchange: e => { onchange(e.target.checked); rerender(); } }), label);

  function render() {
    if (!wiz) return [el('button', { class: 'primary', onclick: () => start(rerender) }, T('Nova runda …'))];
    if (wiz.created) return doneStep();
    const s = wiz.summary;
    const head = el('ol', { class: 'wizard-steps' }, STEPS.map((label, i) =>
      el('li', { class: i === wiz.step ? 'active' : i < wiz.step ? 'done' : null }, label)));
    const body = [step0, step1, step2, step3][wiz.step](s);
    const err = problem(wiz.step);
    const nav = el('div', { class: 'wizard-nav' },
      el('button', { onclick: () => { wiz = null; rerender(); } }, T('Prekliči')),
      wiz.step > 0 && el('button', { onclick: () => { wiz.step--; rerender(); } }, T('← Nazaj')),
      wiz.step < 3
        ? el('button', { class: 'primary', onclick: () => { const p = problem(wiz.step); if (p) { toast(p, true); return; } wiz.step++; rerender(); } }, T('Naprej →'))
        : el('button', { class: 'primary', onclick: create }, T('Ustvari rundo')),
      err && wiz.step === 1 && el('small', { class: 'wizard-hint' }, err));
    return [el('h3', {}, T('Nova runda')), head, ...body, nav];
  }

  // 1: name, the round to copy from, content language
  function step0(s) {
    return [el('div', { class: 'controls' },
      el('label', {}, T('Ime nove runde'), field('name', { placeholder: T('npr. Marec 2027'), autofocus: true })),
      el('label', {}, T('Kopiraj iz runde'), el('select', { onchange: async e => { await useSource(e.target.value); rerender(); } },
        rounds.map(r => el('option', { value: r.id, selected: r.id === s.id }, r.name)))),
      el('label', {}, T('Jezik vsebine'), el('select', { onchange: e => { wiz.language = e.target.value; } },
        LANGS.map(([v, l]) => el('option', { value: v, selected: v === wiz.language }, l))))),
    el('p', { class: 'muted' }, T('Iz izbrane runde se prenesejo nastavitve (omejitve, časi ur, stanja) in kar izbereš v 3. koraku. Obstoječe runde se ne spremenijo. ') +
      T('Jezik vsebine velja za Discord, imena dni in privzete emaile.'))];
  }

  // 2: period and days
  function step1() {
    const all = weekdays(wiz.start, wiz.end);
    return [
      el('div', { class: 'controls' },
        el('label', {}, T('Začetek'), field('start', { type: 'date', live: true })),
        el('label', {}, T('Konec'), field('end', { type: 'date', live: true, min: wiz.start || null }))),
      el('p', { class: 'muted' }, T('Dnevi od ponedeljka do petka se ustvarijo sami. Odkljukaj dneve brez predstavitev (praznik, ekskurzija …). Dneve lahko kasneje urejaš v Nastavitve → Dnevi in ure.')),
      all.length > 0 && el('div', { class: 'wizard-days' }, all.map(d =>
        check(!wiz.off.has(d), fmtDay(d), on => (on ? wiz.off.delete(d) : wiz.off.add(d))))),
      all.length > 0 && el('p', {}, P(chosenDays().length, '{n} dan predstavitev|{n} dneva predstavitev|{n} dnevi predstavitev|{n} dni predstavitev')),
    ];
  }

  // 3: what to copy
  function step2(s) {
    const cls = [...s.classes, ...wiz.extra];
    return [
      el('p', {}, T('Vedno se prenese: omejitve, časi ur in stanja ({n}).', { n: s.stanja })),
      el('div', { class: 'wizard-copy' },
        check(wiz.teachers, T('Profesorji ({n}, {e} z emaili)', { n: s.teachers, e: s.teacher_emails }), v => { wiz.teachers = v; }, { disabled: !s.teachers }),
        check(wiz.templates, T('Predloge emailov ({n})', { n: s.templates }), v => { wiz.templates = v; }),
        s.signature && check(wiz.signature, T('Email podpis'), v => { wiz.signature = v; }),
        s.sender && check(wiz.sender, T('Pošiljatelj ({email})', { email: s.sender }), v => { wiz.sender = v; }),
        (s.discord.webhook || s.discord.time) && check(wiz.discord, T('Discord (webhook in čas pošiljanja)'), v => { wiz.discord = v; }),
        check(wiz.students, T('Dijaki ({n}): ime, oddelek, razrednik — brez urnikov', { n: s.students }), v => { wiz.students = v; }, { disabled: !s.students }),
        wiz.students && !wiz.teachers && el('small', { class: 'wizard-hint' }, T('Brez profesorjev dijaki nimajo razrednika (Dijaki → Zaznaj razrednike).'))),
      el('h4', {}, T('Oddelki ({n} od {m})', { n: wiz.classes.size, m: cls.length }),
        el('button', { class: 'mini', onclick: () => { wiz.classes = new Set(cls); rerender(); } }, T('vsi')),
        el('button', { class: 'mini', onclick: () => { wiz.classes = new Set(); rerender(); } }, T('noben'))),
      cls.length ? el('div', { class: 'wizard-classes' }, cls.map(c => check(wiz.classes.has(c), c, on => (on ? wiz.classes.add(c) : wiz.classes.delete(c)),
        wiz.extra.includes(c) ? { title: T('Nov oddelek (generator)') } : {})))
        : el('p', { class: 'muted' }, T('Runda nima oddelkov.')),
      generator(s),
      el('p', { class: 'muted' }, T('Oddelki začnejo s prvim stanjem, brez terminov in predavateljev.')),
    ];
  }

  // Generator: letter + number + letter (as in Nastavitve → Oddelki); new codes are added to the list and ticked
  function generator(s) {
    wiz.gen ||= { smer: pref('gen.smer', 'G, E, R'), let: pref('gen.let', '1-4'), odd: pref('gen.odd', 'A-D') };
    const g = wiz.gen, out = el('small', { class: 'wizard-hint' });
    const codes = () => {
      try {
        const sm = parseSpec(g.smer, 'letter'), le = parseSpec(g.let, 'num'), od = parseSpec(g.odd, 'letter');
        return sm.flatMap(a => le.flatMap(b => od.map(c => a + b + c)));
      } catch (e) { out.textContent = '✗ ' + e.message; return null; }
    };
    const show = () => {
      const list = codes();
      if (!list) return;
      const known = new Set([...s.classes, ...wiz.extra]), fresh = list.filter(c => !known.has(c)).length;
      out.textContent = T('{n} kombinacij — novih: {fresh}, že obstaja: {2}', { n: list.length, fresh, 2: list.length - fresh });
    };
    const inp = (key, attrs = {}) => el('input', { value: g[key], ...attrs, oninput: e => { g[key] = e.target.value; show(); } });
    const apply = only => {
      const list = codes();
      if (!list?.length) return;
      setPref('gen.smer', g.smer); setPref('gen.let', g.let); setPref('gen.odd', g.odd);
      wiz.extra.push(...list.filter(c => !s.classes.includes(c) && !wiz.extra.includes(c)));
      if (only) wiz.classes = new Set(list); else list.forEach(c => wiz.classes.add(c));
      rerender();
    };
    show();
    return el('details', { class: 'wizard-gen', open: wiz.extra.length > 0 || !s.classes.length },
      el('summary', {}, T('Generiraj oddelke')),
      el('p', { class: 'muted' }, T('Vse kombinacije črka + številka + črka (npr. G, E, R × 1-4 × A-D → G1A … R4D).')),
      el('div', { class: 'controls' },
        el('label', {}, T('Smeri (črke)'), inp('smer')), el('label', {}, T('Letniki'), inp('let', { class: 'room' })),
        el('label', {}, T('Oddelki (črke)'), inp('odd', { class: 'room' })),
        el('button', { onclick: () => apply(false) }, T('Dodaj k izbranim')),
        el('button', { onclick: () => apply(true) }, T('Izberi samo te'))),
      out);
  }

  // 4: review
  function step3(s) {
    const days = chosenDays(), lang = LANGS.find(([v]) => v === wiz.language)?.[1];
    const yes = (on, text) => el('li', { class: on ? null : 'muted' }, (on ? '✓ ' : '✗ ') + text);
    return [el('ul', { class: 'wizard-review' },
      el('li', {}, el('b', {}, wiz.name.trim()), T(' — kopija iz runde "{name}", jezik vsebine: {lang}', { name: s.name, lang })),
      el('li', {}, T('Obdobje {start} – {end}: ', { start: fmtDate(wiz.start), end: fmtDate(wiz.end) }),
        P(days.length, '{n} dan|{n} dneva|{n} dnevi|{n} dni'), wiz.off.size > 0 && T(' (brez: {days})', { days: [...wiz.off].sort().filter(d => d >= wiz.start && d <= wiz.end).map(fmtDay).join(', ') })),
      yes(true, T('Omejitve, časi ur, stanja')),
      yes(wiz.teachers, T('Profesorji ({n})', { n: s.teachers })),
      yes(wiz.templates, T('Predloge emailov ({n})', { n: s.templates })),
      s.signature && yes(wiz.signature, T('Email podpis')),
      s.sender && yes(wiz.sender, T('Pošiljatelj ({email})', { email: s.sender })),
      (s.discord.webhook || s.discord.time) && yes(wiz.discord, 'Discord'),
      yes(wiz.classes.size > 0, T('Oddelki: {n} od {m}', { n: [...wiz.classes].filter(c => s.classes.includes(c)).length, m: s.classes.length })
        + (wiz.extra.some(c => wiz.classes.has(c)) ? T(', novi: {codes}', { codes: wiz.extra.filter(c => wiz.classes.has(c)).join(', ') }) : '')),
      yes(wiz.students, T('Dijaki ({n}, brez urnikov)', { n: s.students }))),
    el('p', { class: 'muted' }, T('Po ustvarjanju se odpre nova runda.'))];
  }

  async function create() {
    const s = wiz.summary;
    const r = await api('POST', '/api/rounds', {
      name: wiz.name.trim(), source: s.id, language: wiz.language, start: wiz.start, end: wiz.end, days: chosenDays(),
      teachers: wiz.teachers, templates: wiz.templates, signature: wiz.signature, sender: wiz.sender, discord: wiz.discord, students: wiz.students,
      classes: wiz.classes.size === s.classes.length && s.classes.every(c => wiz.classes.has(c)) ? true : [...s.classes, ...wiz.extra].filter(c => wiz.classes.has(c)),
    }, { quiet: true });
    wiz.created = { ...r, students: wiz.students };
    setPref('round', r.id);
    toast(T('Ustvarjena runda {name}', { name: r.name }));
    await loadMeta();
    reload();
  }

  // After creating: the new round is open; what usually comes next
  function doneStep() {
    const c = wiz.created;
    const next = [
      [c.students ? T('Dijaki: Uvozi urnike vseh dijakov z v.sync.si') : T('Dijaki: dodaj dijake in uvozi njihove urnike z v.sync.si'), '#dijaki'],
      [T('Termini: Vnesi razredne ure (RUR) z v.sync.si in izberi termine'), '#termini'],
      [T('Dnevi in ure: preveri dneve in čase ur'), '#nastavitve/cas'],
      [T('Profesorji: dopolni emaile'), '#nastavitve/profesorji'],
    ];
    return [el('h3', {}, T('✓ Runda "{name}" je ustvarjena in odprta', { name: c.name })),
      el('p', {}, T('Naslednji koraki:')),
      el('ol', {}, next.map(([text, href]) => el('li', {}, el('a', { href, onclick: () => { wiz = null; } }, text)))),
      el('button', { onclick: () => { wiz = null; rerender(); } }, T('Zapri'))];
  }

  rerender();
  return box;
}
