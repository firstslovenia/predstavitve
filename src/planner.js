// Predlagaj razpored (Termini): picks each class's slot among its options (primarna / alternative with a day and a period)
// and its presenters, from the students' timetables (J, manjkam). Nothing is saved until the plan is applied.
//
// A presentation = one class (oddelek) presented in one of its own slots; its presenters are students who are willing to
// miss that hour (manjkam = 1) and may (J = 1, or a free hour '/', which counts as J = 1, as in v_presenter_base).
// Goals, most important first (a weighted sum whose weights keep them in this order):
//   1. at most one presentation per hour                               (W.clash per extra presentation in an hour)
//   2. every presentation has at least one such student                (W.none)
//   3. at least 2 presenters when the hour has 2+ such students; an hour with only one counts as worse (W.single)
//   4. least waiting: hours a presenter spends at school with neither a lesson nor a presentation, compared with their
//      day without presentations (an hour before the first / after the last lesson adds waiting, a free hour between
//      lessons used for a presentation removes it)                     (W.wait per hour)
//   5. fewest presenters missing a lesson (presenting in a free hour is best) (W.lesson per presenter)
//   + the earliest alternative: primarna (0) and alternativa 1 cost nothing, alternativa n ≥ 2 costs 2^(n-2) units
//      (altCost; W.alt per unit): alternativa 2 or 3 costs less than an hour of waiting, from alternativa 6 on more;
//      the three rules above stay stronger than any alternative cost
//   and, last, the current choice when all else is equal.
// Classes whose stanje is potrjeno / opravljeno keep their slot and presenters (unless moveConfirmed); they still take
// their hour and their presenters' time. Search: hill climbing (one class at a time, then chains of moves of up to 3
// classes) from several seeded starts (the first a largest matching of classes to hours, so the fewest clashes
// possible) within a time limit.
import { createHash } from 'node:crypto';
import { HttpError } from './http.js';
import { addWilling } from './presenters.js';
import { backupCurrent } from './rounds.js';
import { q, settings, tx } from './store.js';
import { T } from './i18n.js';

const W = { clash: 1e9, none: 1e7, single: 1e6, wait: 100, alt: 10, lesson: 1, change: 0.001 };
// Cost of choosing option n (0 = primarna): the first two are free, then it doubles with every later alternative
export const altCost = n => (n < 2 ? 0 : 2 ** (n - 2));
const TIME_LIMIT = 2500, MAX_STARTS = 300;

const hourKey = (day, period) => `${day}:${period}`;
const isFree = l => !l || l.subject === '/';
const isLesson = l => !!l && !!l.subject && l.subject !== '/';
// Willing and allowed: manjkam = 1 and (J = 1 or a free hour)
const eligible = l => !!l && l.willing === 1 && (l.jaka === 1 || l.subject === '/');

// Everything the plan depends on, read from the round's database
function load({ moveConfirmed, presenters }) {
  const { max_periods, max_presenters } = settings();
  const target = Math.max(1, Math.min(max_presenters, presenters || 2));
  const days = q('SELECT id, label, date, sort_order FROM day ORDER BY sort_order, date, id');
  const dayOrder = new Map(days.map((d, i) => [d.id, i]));
  const classes = q(`SELECT c.code, c.sort_order, c.stanje, c.chosen_option,
      COALESCE(s.confirmed, 0) AS confirmed, COALESCE(s.done, 0) AS done
    FROM class c LEFT JOIN stanje s ON s.label = c.stanje ORDER BY c.sort_order, c.code`);
  const options = q(`SELECT class_code, option_no, day_id, period, room, subject, teacher FROM slot_option
    WHERE day_id IS NOT NULL AND period IS NOT NULL AND period BETWEEN 0 AND $1 ORDER BY class_code, option_no`, [max_periods])
    .filter(o => dayOrder.has(o.day_id));
  const lessons = q('SELECT student_name, day_id, period, subject, jaka, willing FROM student_lesson ORDER BY student_name, day_id, period');
  const current = q('SELECT class_code, student_name FROM presenter WHERE student_name IS NOT NULL ORDER BY class_code, position, id');
  const times = new Map(q('SELECT period, start_time, end_time FROM period_time').map(t => [t.period, t]));

  const lesson = new Map();                     // name → "day:period" → row
  for (const l of lessons) {
    if (!lesson.has(l.student_name)) lesson.set(l.student_name, new Map());
    lesson.get(l.student_name).set(hourKey(l.day_id, l.period), l);
  }
  const at = (name, day, period) => lesson.get(name)?.get(hourKey(day, period));
  const lessonMask = new Map();                 // name → day → bit mask of the periods with a lesson
  for (const l of lessons) if (isLesson(l)) {
    if (!lessonMask.has(l.student_name)) lessonMask.set(l.student_name, new Map());
    const m = lessonMask.get(l.student_name);
    m.set(l.day_id, (m.get(l.day_id) || 0) | bit(l.period));
  }
  const willingAt = new Map();                  // "day:period" → [names], sorted
  for (const l of lessons) if (eligible(l)) {
    const k = hourKey(l.day_id, l.period);
    if (!willingAt.has(k)) willingAt.set(k, []);
    willingAt.get(k).push(l.student_name);
  }
  const presentersOf = new Map();
  for (const p of current) { if (!presentersOf.has(p.class_code)) presentersOf.set(p.class_code, []); presentersOf.get(p.class_code).push(p.student_name); }

  for (const o of options) { o.key = hourKey(o.day_id, o.period); o.ord = dayOrder.get(o.day_id) * 1000 + o.period; }
  for (const c of classes) {
    c.options = options.filter(o => o.class_code === c.code);
    c.locked = !moveConfirmed && (c.confirmed === 1 || c.done === 1);
    c.presenters = presentersOf.get(c.code) || [];
  }
  const fingerprint = createHash('sha1').update(JSON.stringify([classes, lessons, target, moveConfirmed])).digest('hex').slice(0, 16);
  return { days, dayOrder, classes, at, lessonMask, willingAt, times, target, fingerprint };
}

// Periods as bits of an integer (periods 0–20). Waiting hours of one student on one day: hours between their first and
// last hour at school (lessons + presentations) with neither, minus the same without the presentations.
const bit = p => 1 << p;
function gaps(mask) {
  if (!mask) return 0;
  let n = 0;
  for (let m = mask; m; m &= m - 1) n++;
  const hi = 31 - Math.clz32(mask), lo = 31 - Math.clz32(mask & -mask);
  return hi - lo + 1 - n;
}

// One plan: choice[i] = option index of free class i → presentations with presenters, and the score
function evaluate(ctx, fixed, free, choice, detail = false) {
  const { at, lessonMask, willingAt, target } = ctx;
  const pres = [];
  for (const c of fixed) pres.push({ c, o: c.slot, presenters: c.presenters, fixed: true });
  free.forEach((c, i) => pres.push({ c, o: c.options[choice[i]], presenters: null, fixed: false }));
  pres.sort((a, b) => a.o.ord - b.o.ord || (a.fixed ? -1 : 0) - (b.fixed ? -1 : 0) || a.c.sort_order - b.c.sort_order);

  const byHour = new Map();
  for (const p of pres) { const k = p.o.key; if (!byHour.has(k)) byHour.set(k, []); byHour.get(k).push(p); }
  const busy = new Map();                         // name → day → bit mask of their presentations
  const busyOf = (name, day) => busy.get(name)?.get(day) || 0;
  const addBusy = (name, day, period) => {
    if (!busy.has(name)) busy.set(name, new Map());
    const m = busy.get(name); m.set(day, (m.get(day) || 0) | bit(period));
  };
  const lessonsOf = (name, day) => lessonMask.get(name)?.get(day) || 0;
  const load = new Map();
  for (const p of pres) if (p.fixed) for (const n of p.presenters) { addBusy(n, p.o.day_id, p.o.period); load.set(n, (load.get(n) || 0) + 1); }

  // Presenters, hour by hour: the students willing then, best first (least added waiting, a free hour, fewest
  // presentations so far), at most `target`; nobody presents twice in one hour
  for (const [k, list] of byHour) {
    const used = new Set(list.filter(p => p.fixed).flatMap(p => p.presenters));
    for (const p of list) {
      if (p.fixed) continue;
      const { day_id: day, period } = p.o;
      const cands = [];
      for (const n of willingAt.get(k) || []) {
        if (used.has(n)) continue;
        const before = lessonsOf(n, day) | busyOf(n, day);
        cands.push({ n, cost: (gaps(before | bit(period)) - gaps(before)) * W.wait + (isLesson(at(n, day, period)) ? W.lesson : 0) + (load.get(n) || 0) * 0.001 });
      }
      cands.sort((a, b) => a.cost - b.cost || (a.n < b.n ? -1 : 1));
      p.presenters = cands.slice(0, target).map(x => x.n);
      for (const n of p.presenters) { used.add(n); addBusy(n, day, period); load.set(n, (load.get(n) || 0) + 1); }
    }
  }

  // Score
  const s = { clash: 0, none: 0, single: 0, wait: 0, alt: 0, lesson: 0, change: 0 };
  for (const list of byHour.values()) s.clash += list.length - 1;
  for (const p of pres) {
    if (p.fixed) continue;
    if (!p.presenters.length) s.none++;
    else if (p.presenters.length === 1 && ctx.target > 1) s.single++;
    for (const n of p.presenters) if (isLesson(at(n, p.o.day_id, p.o.period))) s.lesson++;
    s.alt += altCost(p.o.option_no);
    if (p.o.option_no !== p.c.chosen_option) s.change++;
  }
  for (const [name, m] of busy) for (const [day, mask] of m) {
    const les = lessonsOf(name, day);
    s.wait += gaps(les | mask) - gaps(les);
  }
  const score = Object.keys(W).reduce((sum, k) => sum + W[k] * s[k], 0);
  return detail ? { score, s, pres, byHour } : { score };
}

// Largest matching of classes to distinct free hours (Kuhn's algorithm): classes in `order`, each trying its options in
// `optOrder(i)` order. → { choice (option index, -1 = unmatched), clashes: fewest clashes possible with these options }
function matching(fixed, free, order = free.map((_, i) => i), optOrder = i => free[i].options.map((_, k) => k)) {
  const taken = new Set(fixed.map(c => hourKey(c.slot.day_id, c.slot.period)));
  const match = new Map(), choice = free.map(() => -1);
  const augment = (i, seen) => {
    for (const k of optOrder(i)) {
      const o = free[i].options[k], h = hourKey(o.day_id, o.period);
      if (taken.has(h) || seen.has(h)) continue;
      seen.add(h);
      if (!match.has(h) || augment(match.get(h).i, seen)) { match.set(h, { i, k }); return true; }
    }
    return false;
  };
  let m = 0;
  for (const i of order) if (augment(i, new Set())) m++;
  for (const { i, k } of match.values()) choice[i] = k;
  return { choice, clashes: free.length - m + fixed.length - taken.size };
}

// Small seeded PRNG (mulberry32), so a plan is reproducible
function rng(seed) {
  return () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

function search(ctx, fixed, free) {
  const n = free.length;
  if (!n) return { choice: [], evals: 0, starts: 0 };
  const rand = rng(parseInt(ctx.fingerprint.slice(0, 8), 16));
  const deadline = Date.now() + TIME_LIMIT;
  let evals = 0;
  const ev = ch => { evals++; return evaluate(ctx, fixed, free, ch).score; };

  // Hill climbing: change one class's option while it improves, then chains of moves
  const climb = choice => {
    let best = ev(choice), improved = true;
    while (improved && Date.now() < deadline) {
      improved = false;
      const order = [...Array(n).keys()].sort(() => rand() - 0.5);
      for (const i of order) {
        const keep = choice[i];
        for (let k = 0; k < free[i].options.length; k++) {
          if (k === keep) continue;
          choice[i] = k;
          const sc = ev(choice);
          if (sc < best - 1e-9) { best = sc; improved = true; break; }
          choice[i] = keep;
        }
      }
      if (improved || Date.now() >= deadline) continue;
      // Chains: class i takes another option and the class at that hour moves away (up to 3 classes), e.g. two classes
      // swapping hours — a single move can't do that when each step alone makes a clash
      const hour = (i, k) => hourKey(free[i].options[k].day_id, free[i].options[k].period);
      const moved = new Set();
      const chain = (i, depth) => {
        const keep = choice[i];
        moved.add(i);
        for (let a = 0; a < free[i].options.length && Date.now() < deadline; a++) {
          if (a === keep) continue;
          choice[i] = a;
          const sc = ev(choice);
          if (sc < best - 1e-9) { best = sc; moved.delete(i); return true; }
          if (depth > 1) for (let j = 0; j < n; j++)
            if (!moved.has(j) && hour(j, choice[j]) === hour(i, a) && chain(j, depth - 1)) { moved.delete(i); return true; }
        }
        choice[i] = keep;
        moved.delete(i);
        return false;
      };
      for (const i of order) if (chain(i, 3)) { improved = true; break; }
    }
    return best;
  };

  // Greedy start: classes with the fewest options first, each takes the option that scores best so far
  const greedy = order => {
    const choice = free.map(c => Math.max(0, c.options.findIndex(o => o.option_no === c.chosen_option)));
    const placed = [];
    for (const i of order) {
      let bestK = 0, bestS = Infinity;
      for (let k = 0; k < free[i].options.length; k++) {
        choice[i] = k;
        const sub = [...placed, i];
        const sc = evaluate(ctx, fixed, sub.map(x => free[x]), sub.map(x => choice[x])).score; evals++;
        if (sc < bestS) { bestS = sc; bestK = k; }
      }
      choice[i] = bestK; placed.push(i);
    }
    return choice;
  };

  // Starts: a largest matching of classes to free hours (fewest clashes possible; classes left over take their primary
  // option), first trying primary options, then in random orders; the current choices; greedy and random ones
  const fromMatching = (order, optOrder) => matching(fixed, free, order, optOrder).choice.map(k => Math.max(0, k));
  const shuffled = a => a.map(x => [rand(), x]).sort((p, q) => p[0] - q[0]).map(p => p[1]);
  const byOptions = [...Array(n).keys()].sort((a, b) => free[a].options.length - free[b].options.length || a - b);
  let best = fromMatching(byOptions), bestScore = climb(best), starts = 1;
  const others = [
    () => free.map(c => Math.max(0, c.options.findIndex(o => o.option_no === c.chosen_option))),
    () => greedy(byOptions),
  ];
  let stale = 0;   // starts since the last improvement: a small problem is done long before the time limit
  while (Date.now() < deadline && starts < MAX_STARTS && stale < 40) {
    stale++;
    const kind = rand();
    const ch = others.length ? others.shift()()
      : kind < 0.6 ? fromMatching(shuffled([...Array(n).keys()]), i => shuffled(free[i].options.map((_, k) => k)))
      : kind < 0.8 ? greedy(shuffled([...Array(n).keys()]))
      : free.map(c => Math.floor(rand() * c.options.length));
    const sc = climb(ch); starts++;
    if (sc < bestScore - 1e-9) { best = [...ch]; bestScore = sc; stale = 0; }
  }
  return { choice: best, evals, starts };
}

// The plan with everything the page shows: per class the current and the proposed slot and presenters, why
export function makePlan(opts = {}) {
  const ctx = load(opts);
  const t0 = Date.now();
  const fixed = [], free = [], skipped = [];
  for (const c of ctx.classes) {
    const chosen = c.options.find(o => o.option_no === c.chosen_option);
    if (c.locked && chosen) { c.slot = chosen; fixed.push(c); }
    else if (c.options.length) free.push(c);
    else skipped.push({ code: c.code, reason: c.locked ? 'locked-no-slot' : 'no-options' });
  }
  const { choice, evals, starts } = search(ctx, fixed, free);
  const { score, s, pres, byHour } = evaluate(ctx, fixed, free, choice, true);
  const dayLabel = new Map(ctx.days.map(d => [d.id, d.label]));
  const slotOut = o => o && ({ option_no: o.option_no, day_id: o.day_id, day_label: dayLabel.get(o.day_id) ?? null, period: o.period,
    start_time: ctx.times.get(o.period)?.start_time ?? null, end_time: ctx.times.get(o.period)?.end_time ?? null,
    room: o.room, subject: o.subject, teacher: o.teacher });
  const classes = pres.map(p => {
    const { c, o } = p, k = hourKey(o.day_id, o.period);
    const current = c.options.find(x => x.option_no === c.chosen_option);
    const others = byHour.get(k).filter(x => x !== p).map(x => x.c.code);
    const presenters = p.presenters.map(n => {
      const l = ctx.at(n, o.day_id, o.period);
      return { name: n, subject: l?.subject ?? null, free: isFree(l), jaka: l?.jaka ?? null, willing: l?.willing ?? 0 };
    });
    // Waiting each presenter's day gets from this plan (all their presentations that day)
    for (const x of presenters) {
      const les = ctx.lessonMask.get(x.name)?.get(o.day_id) || 0;
      const mine = pres.filter(y => y.o.day_id === o.day_id && y.presenters.includes(x.name)).reduce((m, y) => m | bit(y.o.period), 0);
      x.wait = gaps(les | mine) - gaps(les);
    }
    return {
      code: c.code, stanje: c.stanje, locked: p.fixed,
      current: slotOut(current), proposed: slotOut(o),
      moved: !current || current.day_id !== o.day_id || current.period !== o.period,
      option_changed: c.chosen_option !== o.option_no,
      alt_cost: p.fixed ? 0 : altCost(o.option_no),
      current_presenters: c.presenters, presenters,
      presenters_changed: !p.fixed && JSON.stringify(c.presenters) !== JSON.stringify(p.presenters),
      willing_at_hour: (ctx.willingAt.get(k) || []).length,
      clash_with: others,
    };
  });
  return {
    fingerprint: ctx.fingerprint, target: ctx.target, moveConfirmed: !!opts.moveConfirmed,
    score: Math.round(score * 100) / 100, totals: { ...s, min_clash: matching(fixed, free).clashes, presentations: pres.length, free: free.length, fixed: fixed.length,
      changed: classes.filter(c => !c.locked && (c.option_changed || c.presenters_changed)).length },
    classes, skipped, stats: { ms: Date.now() - t0, evals, starts },
  };
}

// Apply a previewed plan (admin): the page sends back the plan it showed ({ code, option_no, presenters } per class) with
// the preview's fingerprint; when the data changed since (fingerprint differs), nothing is saved — preview again.
// The database is backed up first. withPresenters: the plan's presenters replace the class's presenters; otherwise
// only the chosen options change, and a moved class gets the students willing then, as on Termini.
export function applyPlan({ fingerprint, presenters, moveConfirmed, withPresenters = true, classes }) {
  const ctx = load({ presenters, moveConfirmed });
  if (ctx.fingerprint !== fingerprint) throw new HttpError(409, T('Podatki so se od predogleda spremenili — ustvari predlog znova.'));
  if (!Array.isArray(classes)) throw new HttpError(400, T('Najprej ustvari predlog'));
  const changes = [];
  for (const p of classes) {
    const c = ctx.classes.find(x => x.code === p?.code);
    const o = c?.options.find(x => x.option_no === p.option_no);
    const names = Array.isArray(p?.presenters) ? p.presenters.map(String) : [];
    if (!c || c.locked || !o || names.length > ctx.target || new Set(names).size !== names.length
      || names.some(n => !eligible(ctx.at(n, o.day_id, o.period)))) throw new HttpError(400, T('Neveljaven predlog ({code}) — ustvari ga znova.', { code: p?.code ?? '?' }));
    const cur = c.options.find(x => x.option_no === c.chosen_option);
    const moved = !cur || cur.key !== o.key;
    const optionChanged = c.chosen_option !== o.option_no;
    const presChanged = withPresenters && JSON.stringify(c.presenters) !== JSON.stringify(names);
    if (optionChanged || presChanged) changes.push({ code: c.code, option_no: o.option_no, names, moved });
  }
  if (!changes.length) return { changed: 0, backup: null, codes: [] };
  const backup = backupCurrent('pred-razporedom');
  tx(() => {
    for (const c of changes) {
      q('UPDATE class SET chosen_option = $2 WHERE code = $1', [c.code, c.option_no]);
      if (withPresenters) {
        q('DELETE FROM presenter WHERE class_code = $1', [c.code]);
        c.names.forEach((n, i) => q('INSERT INTO presenter(class_code, position, student_name) VALUES ($1, $2, $3)', [c.code, i + 1, n]));
      } else if (c.moved) {
        q('DELETE FROM presenter WHERE class_code = $1', [c.code]);
        addWilling({ classCode: c.code });
      }
    }
  });
  return { changed: changes.length, backup, codes: changes.map(c => c.code) };
}
