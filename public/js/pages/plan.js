// Predlagaj razpored (on Termini): the server picks every class's slot among its options and its presenters from the
// students' timetables (J, manjkam) — see src/planner.js. A preview first; admins can apply it (backup first).
import { checkbox, el, toast } from '../dom.js';
import { api } from '../api.js';
import { meta, optionName, periodTime } from '../meta.js';
import { P, T } from '../i18n.js';

const slotText = s => (s ? `${s.day_label} ${s.period}.${periodTime(s.period) ? ` (${periodTime(s.period)})` : ''}` : '—');
const optText = s => (s ? optionName(s.option_no) : T('Rabimo najdit alternativo'));

export function planPanel(onApplied) {
  const max = meta.settings.max_presenters;
  const opts = { presenters: Math.min(2, max), moveConfirmed: false };
  const out = el('div', { class: 'plan-out' });
  const box = el('div', { class: 'plan', hidden: true },
    el('h3', {}, T('Predlagaj razpored')),
    el('p', {}, T('Za vsak oddelek izbere eno od vpisanih opcij (dan + ura) in predavatelje iz urnikov dijakov. Pravila po pomembnosti: ') +
      T('1) največ ena predstavitev na uro, 2) vsaj en dijak z J = 1 in manjkam (prosta ura šteje kot J = 1), ') +
      T('3) vsaj 2 predavatelja, kadar jih je ob tej uri dovolj, 4) čim manj čakanja pred poukom / po njem brez predstavitve, ') +
      T('nato čim prejšnja alternativa (primarna in alternativa 1 ne staneta nič, potem vsaka dvakrat več), ') +
      T('5) čim manj predavateljev, ki zamudijo pouk. Nič se ne shrani, dokler predloga ne uporabiš.')),
    el('div', { class: 'controls' },
      el('label', {}, T('Predavateljev na predstavitev'),
        el('input', { type: 'number', min: 1, max, value: opts.presenters, class: 'num', onchange: e => { opts.presenters = Number(e.target.value) || 1; } })),
      el('label', { class: 'inline', title: T('Oddelki s potrjenim ali opravljenim stanjem sicer ostanejo, kot so') },
        checkbox(false, v => { opts.moveConfirmed = v; }), T('Premakni tudi potrjene')),
      el('button', { onclick: () => run() }, T('Ustvari predlog'))),
    out);

  const run = async () => {
    out.replaceChildren(el('p', {}, T('Računam …')));
    let r;
    try { r = await api('POST', '/api/plan', opts, { quiet: true }); } catch { out.replaceChildren(); return; }
    show(r);
  };

  const show = r => {
    const t = r.totals;
    const problems = [];
    for (const c of r.classes) {
      if (c.locked) continue;
      if (c.clash_with.length) problems.push(T('{code}: ob isti uri tudi {0}', { code: c.code, 0: c.clash_with.join(', ') }));
      if (!c.presenters.length) problems.push(T('{code}: ob tej uri ni nobenega dijaka z J = 1 in manjkam', { code: c.code }));
      else if (c.presenters.length === 1 && r.target > 1) problems.push(T('{code}: samo en možen predavatelj', { code: c.code }));
    }
    for (const s of r.skipped) problems.push(s.reason === 'no-options'
      ? T('{code}: nima nobene opcije z dnevom in uro — ni v predlogu', { code: s.code })
      : T('{code}: potrjen, a brez izbranega termina — ni v predlogu', { code: s.code }));

    const summary = el('ul', { class: 'plan-sum' },
      el('li', { class: t.clash ? 'bad' : 'ok' }, t.clash ? P(t.clash, '{n} predstavitev preveč ob že zasedenih urah|{n} predstavitvi preveč ob že zasedenih urah|{n} predstavitve preveč ob že zasedenih urah|{n} predstavitev preveč ob že zasedenih urah') +
        (t.clash <= t.min_clash ? T(' (manj ni mogoče z vpisanimi opcijami — dodaj alternative)') : T(' (najmanj mogoče: {n})', { n: t.min_clash })) : T('✓ Največ ena predstavitev na uro')),
      el('li', { class: t.none ? 'bad' : 'ok' }, t.none ? P(t.none, '{n} predstavitev brez predavatelja|{n} predstavitvi brez predavatelja|{n} predstavitve brez predavatelja|{n} predstavitev brez predavatelja') : T('✓ Vsaka predstavitev ima vsaj enega dijaka z J = 1 in manjkam')),
      r.target > 1 && el('li', { class: t.single ? 'warn' : 'ok' }, t.single ? P(t.single, '{n} predstavitev s samo enim možnim predavateljem|{n} predstavitvi s samo enim možnim predavateljem|{n} predstavitve s samo enim možnim predavateljem|{n} predstavitev s samo enim možnim predavateljem') : T('✓ Povsod vsaj 2 predavatelja')),
      el('li', {}, T('Čakanje dijakov (ure brez pouka in predstavitve): {n}', { n: t.wait })),
      el('li', {}, T('Predavatelji med poukom: {n}', { n: t.lesson })),
      el('li', { title: T('Primarna opcija in alternativa 1 ne staneta nič, alternativa 2 stane 1, vsaka naslednja dvakrat več (3 → 2, 4 → 4, 5 → 8 …)') },
        T('Kazen za pozne alternative: {n}', { n: t.alt }) + (t.alt ? T(' (oddelki: {0})', { 0: r.classes.filter(c => c.alt_cost).map(c => `${c.code} +${c.alt_cost}`).join(', ') }) : '')),
      el('li', {}, T('Oddelkov v predlogu: {free}, nespremenjenih potrjenih: {fixed}, sprememb: {changed}', t)));

    const presCell = c => el('td', {}, c.presenters.length ? c.presenters.map((p, i) => [i ? ', ' : '',
      el('span', { title: p.free ? T('prosta ura') : T('pouk: {s}', { s: p.subject || '?' }) }, p.name,
        p.free ? el('small', {}, ' (/)') : '', p.wait > 0 ? el('small', { class: 'bad' }, T(' +{n} h čakanja', { n: p.wait })) : '')]) : el('span', { class: 'bad' }, T('nihče')));
    const rows = r.classes.map(c => el('tr', { class: c.locked ? 'plan-locked' : '' },
      el('th', {}, c.code),
      el('td', {}, c.stanje || ''),
      el('td', {}, optText(c.current), el('br'), el('small', {}, slotText(c.current))),
      el('td', { class: c.locked ? '' : c.option_changed ? 'c-yellow' : '' }, c.locked ? T('ostane (potrjeno)') : optText(c.proposed),
        c.alt_cost ? el('small', { class: 'warn', title: T('Kazen za pozno alternativo') }, ` +${c.alt_cost}`) : '', el('br'),
        el('small', {}, slotText(c.proposed)), c.clash_with.length ? el('span', { class: 'clash-label' }, T('⚠ hkrati z {0}', { 0: c.clash_with.join(', ') })) : ''),
      el('td', { class: 'num' }, c.willing_at_hour),
      el('td', {}, c.current_presenters.join(', ')),
      (() => { const td = presCell(c); if (!c.locked && c.presenters_changed) td.classList.add('c-yellow'); return td; })()));

    const apply = withPresenters => async () => {
      if (!confirm(T('Uporabim predlog? Spremeni se {n} oddelkov ({0}).\nTrenutna baza se prej shrani v data/backups/.',
        { n: t.changed, 0: withPresenters ? T('izbrane opcije in predavatelji') : T('samo izbrane opcije; premaknjeni oddelki dobijo dijake, ki so takrat pripravljeni manjkati') }))) return;
      let res;
      try { res = await api('POST', '/api/plan/apply', { fingerprint: r.fingerprint, presenters: r.target, moveConfirmed: r.moveConfirmed, withPresenters,
        classes: r.classes.filter(c => !c.locked).map(c => ({ code: c.code, option_no: c.proposed.option_no, presenters: c.presenters.map(p => p.name) })) }, { quiet: true }); } catch { return; }
      sessionStorage.setItem('rur.report', res.changed
        ? T('✓ Predlog uporabljen: spremenjenih {n} oddelkov ({0}). Prejšnja baza je shranjena v {backup}', { n: res.changed, 0: res.codes.join(', '), backup: res.backup })
        : T('Predlog je enak trenutnemu razporedu — nič se ni spremenilo.'));
      toast(T('Shranjeno'));
      onApplied();
    };

    out.replaceChildren(
      summary,
      problems.length ? el('div', { class: 'report' }, T('Ni izpolnjeno:') + '\n' + problems.join('\n')) : '',
      el('table', {},
        el('thead', {}, el('tr', {}, [T('Oddelek'), T('Stanje'), T('Zdaj'), T('Predlog'), T('Pripravljenih'), T('Predavatelji zdaj'), T('Predavatelji v predlogu')]
          .map(h => el('th', { title: h === T('Pripravljenih') ? T('Dijaki z J = 1 (ali prosto) in manjkam ob predlagani uri') : null }, h)))),
        el('tbody', {}, rows)),
      el('p', {}, el('small', {}, T('Rumeno = sprememba. Izračun: {ms} ms, {starts} poskusov.', r.stats))),
      meta.admin
        ? el('div', { class: 'controls' },
          el('button', { disabled: !t.changed, onclick: apply(true) }, T('Uporabi predlog (termini + predavatelji)')),
          el('button', { disabled: !t.changed, onclick: apply(false) }, T('Uporabi samo termine')))
        : el('p', {}, T('Predlog lahko uporabijo samo admini.')));
  };

  const toggle = el('button', { onclick: () => { box.hidden = !box.hidden; }, title: T('Predlaga termine in predavatelje iz urnikov dijakov (predogled, nič se ne shrani)') }, T('Predlagaj razpored'));
  return { toggle, box };
}
