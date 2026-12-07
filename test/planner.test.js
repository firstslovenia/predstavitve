// Predlagaj razpored (src/planner.js, POST /api/plan, POST /api/plan/apply): no clashes, presenters from J + manjkam,
// confirmed classes kept, apply saves exactly the preview, stale previews are refused.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { USER, seedRound, startServer } from './helpers.js';
import { altCost } from '../src/planner.js';

test('altCost: primarna and alternativa 1 are free, then it doubles', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map(altCost), [0, 0, 1, 2, 4, 8, 16]);
});

describe('Predlagaj razpored', () => {
  let srv, api, D;
  const hour = (student, day, period) => `/api/students/${encodeURIComponent(student)}/hours/${day}/${period}`;
  // a lesson (or '/' = free hour), J = 1 and manjkam
  async function willing(student, day, period, subject = 'MAT', teacher = 'Cvetka Zupan') {
    await api.ok('PATCH', hour(student, day, period), subject === '/' ? { subject: '/', teacher: null } : { subject, teacher });
    if (subject !== '/') await api.ok('PATCH', hour(student, day, period), { jaka: 1 });
    await api.ok('PATCH', hour(student, day, period), { willing: true });
  }

  before(async () => {
    srv = await startServer();
    api = srv.api;
    const { days } = await seedRound(api);
    D = Object.fromEntries(days.map((d, i) => [['mon', 'tue', 'wed', 'thu', 'fri'][i], d.id]));
    // R1A: primarna Mon 3, alternativa 1 Tue 2 · R1B: primarna Mon 3 (same hour!), alternativa 1 Wed 4
    // R2A: confirmed (dobil dovoljenje) in Thu 1, nobody can present then
    await api.ok('PUT', '/api/classes/R1A/options/0', { day_id: D.mon, period: 3, room: '101', subject: 'RUR', teacher: 'Ana Novak' });
    await api.ok('PUT', '/api/classes/R1A/options/1', { day_id: D.tue, period: 2 });
    await api.ok('PUT', '/api/classes/R1B/options/0', { day_id: D.mon, period: 3 });
    await api.ok('PUT', '/api/classes/R1B/options/1', { day_id: D.wed, period: 4 });
    await api.ok('PUT', '/api/classes/R2A/options/0', { day_id: D.thu, period: 1 });
    await api.ok('PATCH', '/api/classes/R2A', { chosen_option: 0, stanje: 'dobil dovoljenje' });
    // Ena and Dva can present Mon 3 (a lesson with J = 1), Tri has a free hour Wed 4
    await willing('Dijak Ena', D.mon, 3);
    await willing('Dijak Dva', D.mon, 3);
    await willing('Dijak Tri', D.wed, 4, '/');
    // a lesson without J does not count, even with manjkam
    await api.ok('PATCH', hour('Dijak Tri', D.mon, 3), { subject: 'ŠVZ', teacher: 'Borut Kranjc' });
    await api.ok('PATCH', hour('Dijak Tri', D.mon, 3), { willing: true });
  });
  after(() => srv?.stop());

  test('preview: one presentation per hour, presenters who are willing and may, confirmed class kept', async () => {
    const plan = await api.ok('POST', '/api/plan', { presenters: 2 }, { user: USER });
    assert.ok(plan.fingerprint);
    const by = Object.fromEntries(plan.classes.map(c => [c.code, c]));

    assert.equal(by.R1A.proposed.day_id, D.mon);
    assert.equal(by.R1A.proposed.period, 3);
    assert.equal(by.R1A.proposed.room, '101');
    assert.deepEqual(by.R1A.presenters.map(p => p.name).sort(), ['Dijak Dva', 'Dijak Ena']);

    assert.equal(by.R1B.proposed.day_id, D.wed);
    assert.equal(by.R1B.proposed.period, 4);
    assert.deepEqual(by.R1B.presenters.map(p => p.name), ['Dijak Tri']);
    assert.equal(by.R1B.presenters[0].free, true);

    assert.equal(by.R2A.locked, true);
    assert.equal(by.R2A.proposed.day_id, D.thu);
    assert.deepEqual(by.R2A.presenters, []);

    for (const c of plan.classes) assert.deepEqual(c.clash_with, [], `${c.code} clashes`);
    assert.equal(plan.totals.min_clash, 0);
    assert.equal(plan.totals.fixed, 1);
  });

  test('Predavateljev na predstavitev caps the presenters', async () => {
    const plan = await api.ok('POST', '/api/plan', { presenters: 1 });
    assert.equal(plan.classes.find(c => c.code === 'R1A').presenters.length, 1);
  });

  test('Premakni tudi potrjene: confirmed classes are planned too', async () => {
    const plan = await api.ok('POST', '/api/plan', { moveConfirmed: true });
    assert.equal(plan.classes.find(c => c.code === 'R2A').locked, false);
    assert.equal(plan.totals.fixed, 0);
  });

  test('apply saves the previewed plan (with a backup)', async () => {
    const plan = await api.ok('POST', '/api/plan', { presenters: 2 });
    const classes = plan.classes.filter(c => !c.locked).map(c => ({ code: c.code, option_no: c.proposed.option_no, presenters: c.presenters.map(p => p.name) }));
    const res = await api.ok('POST', '/api/plan/apply', { fingerprint: plan.fingerprint, presenters: 2, classes });
    assert.match(JSON.stringify(res), /pred-razporedom/);

    const saved = Object.fromEntries((await api.ok('GET', '/api/classes')).map(c => [c.code, c]));
    assert.equal(saved.R1A.chosen_option, 0);
    assert.equal(saved.R1B.chosen_option, 1);
    assert.deepEqual(saved.R1A.presenters.map(p => p.name).sort(), ['Dijak Dva', 'Dijak Ena']);
    assert.deepEqual(saved.R1B.presenters.map(p => p.name), ['Dijak Tri']);
    assert.equal(saved.R2A.chosen_option, 0);
  });

  test('apply refuses a stale preview and a presenter who is not willing then', async () => {
    const plan = await api.ok('POST', '/api/plan', {});
    const classes = plan.classes.filter(c => !c.locked).map(c => ({ code: c.code, option_no: c.proposed.option_no, presenters: c.presenters.map(p => p.name) }));

    const wrong = classes.map(c => (c.code === 'R1B' ? { ...c, presenters: ['Dijak Ena'] } : c));
    assert.equal((await api('POST', '/api/plan/apply', { fingerprint: plan.fingerprint, classes: wrong })).status, 400);

    await api.ok('PATCH', hour('Dijak Dva', D.tue, 2), { willing: true });   // the data changes after the preview
    const r = await api('POST', '/api/plan/apply', { fingerprint: plan.fingerprint, classes });
    assert.equal(r.status, 409);
    assert.match(r.body.error, /spremenili/);
  });
});
