// Rounds (runde): the Nova runda wizard (POST /api/rounds with days / what to copy), the summary it reads, X-Round,
// rename / delete (kept in data/backups/), day labels from dates, the content language.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { seedRound, startServer } from './helpers.js';

describe('rounds and the Nova runda wizard', () => {
  let srv, api;
  before(async () => {
    srv = await startServer();
    api = srv.api;
    await seedRound(api, { round: 1 });
    await api.ok('PATCH', `/api/teachers/${encodeURIComponent('Ana Novak')}`, { email: 'ana@example.com' });
    await api.ok('PUT', '/api/emails/razrednik', { subject: 'Opravičilo', body: 'Pozdravljeni {profesor},\n{tabela}' });
    await api.ok('PUT', '/api/email-from', { from: 'Ekipa <ekipa@example.com>' });
    await api.ok('PATCH', '/api/settings', { max_presenters: 3 });
  });
  after(() => srv?.stop());

  test('a fresh server has one round with the default stanja', async () => {
    const rounds = await api.ok('GET', '/api/rounds');
    assert.equal(rounds.length, 1);
    assert.equal(rounds[0].name, 'Runda 1');
    const meta = await api.ok('GET', '/api/meta');
    assert.ok(meta.stanja.length >= 2);
    assert.ok(meta.stanja.some(s => s.done));
  });

  test('days get labels from their dates (one week → weekday only)', async () => {
    const meta = await api.ok('GET', '/api/meta', undefined, { round: 1 });
    assert.deepEqual(meta.days.map(d => d.date), ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11']);
    assert.deepEqual(meta.days.map(d => d.label), ['PONEDELJEK', 'TOREK', 'SREDA', 'ČETRTEK', 'PETEK']);
    const { start, end, multi_week } = meta.day_range;
    assert.deepEqual({ start, end, multi_week }, { start: '2026-12-07', end: '2026-12-11', multi_week: false });
  });

  test('summary lists what the wizard can copy', async () => {
    const s = await api.ok('GET', '/api/rounds/1/summary');
    assert.equal(s.name, 'Runda 1');
    assert.deepEqual(s.classes, ['R1A', 'R1B', 'R2A']);
    assert.equal(s.students, 3);
    assert.equal(s.teachers, 3);
    assert.equal(s.teacher_emails, 1);
    assert.equal(s.templates, 1);
    assert.equal(s.sender, 'Ekipa <ekipa@example.com>');
    assert.equal(s.language, 'sl');
  });

  test('wizard: new round with chosen days, some classes, a new class, students, English', async () => {
    const round = await api.ok('POST', '/api/rounds', {
      name: 'Marec 2027', source: 1, language: 'en',
      start: '2027-03-01', end: '2027-03-12', days: ['2027-03-01', '2027-03-02', '2027-03-04', '2027-03-09'],
      teachers: true, templates: false, signature: true, sender: false, discord: true,
      classes: ['R1B', 'R1A', 'R9Z'], students: true,
    });
    assert.equal(round.name, 'Marec 2027');
    assert.equal(round.id, 2);

    const meta = await api.ok('GET', '/api/meta', undefined, { round: 2 });
    assert.equal(meta.round.name, 'Marec 2027');
    assert.equal(meta.language, 'en');
    // two weeks → weekday + date, in the content language
    assert.deepEqual(meta.days.map(d => d.label), ['MONDAY 1 Mar', 'TUESDAY 2 Mar', 'THURSDAY 4 Mar', 'TUESDAY 9 Mar']);
    const { start, end, multi_week } = meta.day_range;
    assert.deepEqual({ start, end, multi_week }, { start: '2027-03-01', end: '2027-03-12', multi_week: true });
    assert.equal(meta.settings.max_presenters, 3, 'settings are always copied');
    assert.deepEqual(meta.teachers, ['Ana Novak', 'Borut Kranjc', 'Cvetka Zupan']);
    assert.equal(meta.teacher_emails['Ana Novak'], 'ana@example.com');

    const s = await api.ok('GET', '/api/rounds/2/summary');
    // copied classes keep the source's order, new codes come after them
    assert.deepEqual(s.classes, ['R1A', 'R1B', 'R9Z']);
    assert.equal(s.templates, 0);
    assert.equal(s.sender, null);
    assert.equal(s.students, 3);

    const students = await api.ok('GET', '/api/students', undefined, { round: 2 });
    assert.equal(students.find(x => x.name === 'Dijak Tri').razrednik, 'Borut Kranjc');
    assert.equal(students.every(x => x.n_lessons === 0), true, 'no timetables are copied');
    const classes = await api.ok('GET', '/api/classes', undefined, { round: 2 });
    assert.equal(classes.every(c => c.stanje === meta.stanja[0].label), true, 'classes start at the first stanje');
  });

  test('the newest round is used without X-Round; the old round is unchanged', async () => {
    assert.equal((await api.ok('GET', '/api/meta')).round.name, 'Marec 2027');
    const old = await api.ok('GET', '/api/meta', undefined, { round: 1 });
    assert.equal(old.language, 'sl');
    assert.equal(old.days.length, 5);
    assert.equal((await api.ok('GET', '/api/classes', undefined, { round: 1 })).length, 3);
  });

  test('wizard without teachers leaves razredniki empty (no broken links)', async () => {
    await api.ok('POST', '/api/rounds', { name: 'Brez profesorjev', source: 1, start: '2027-05-03', end: '2027-05-03',
      days: ['2027-05-03'], teachers: false, students: true, classes: false });
    const id = (await api.ok('GET', '/api/rounds')).find(r => r.name === 'Brez profesorjev').id;
    const students = await api.ok('GET', '/api/students', undefined, { round: id });
    assert.equal(students.length, 3);
    assert.equal(students.every(s => s.razrednik === null), true);
    assert.deepEqual((await api.ok('GET', '/api/meta', undefined, { round: id })).teachers, []);
    assert.equal((await api.ok('GET', '/api/classes', undefined, { round: id })).length, 0);
  });

  test('wizard input is checked', async () => {
    const bad = async (body, re) => {
      const r = await api('POST', '/api/rounds', body);
      assert.equal(r.status, 400, JSON.stringify(r.body));
      if (re) assert.match(r.body.error, re);
    };
    await bad({ name: 'Runda 1' }, /že obstaja/);
    await bad({ name: '' });
    await bad({ name: 'X', start: '2027-03-10', end: '2027-03-01', days: [] }, /Konec/);
    await bad({ name: 'X', start: '2027-03-01', end: '2027-03-05', days: ['2027-04-01'] }, /med začetkom in koncem/);
    await bad({ name: 'X', start: '2027-01-01', end: '2027-12-31', days: [] }, /največ/);
    await bad({ name: 'X', language: 'de' }, /Neznan jezik/);
    assert.equal((await api.ok('GET', '/api/rounds')).some(r => r.name === 'X'), false);
  });

  test('rename and delete a round; the deleted database is kept in backups', async () => {
    const id = (await api.ok('GET', '/api/rounds')).find(r => r.name === 'Brez profesorjev').id;
    assert.equal((await api.ok('PATCH', `/api/rounds/${id}`, { name: 'Maj 2027' })).name, 'Maj 2027');
    const del = await api.ok('DELETE', `/api/rounds/${id}`);
    assert.match(del.backup, /runda-maj-2027-izbrisana-.*\.db$/);
    assert.ok(existsSync(path.join(srv.dir, 'backups', path.basename(del.backup))));
    assert.equal((await api.ok('GET', '/api/rounds')).some(r => r.id === id), false);
    assert.equal((await api('GET', `/api/rounds/${id}/summary`)).status, 404);
  });

  test('changing the content language relabels the days', async () => {
    await api.ok('PUT', '/api/language', { language: 'en' }, { round: 1 });
    assert.equal((await api.ok('GET', '/api/meta', undefined, { round: 1 })).days[0].label, 'MONDAY');
    await api.ok('PUT', '/api/language', { language: 'sl' }, { round: 1 });
    assert.equal((await api.ok('GET', '/api/meta', undefined, { round: 1 })).days[0].label, 'PONEDELJEK');
  });

  test('Dnevi: shrinking the period asks before deleting days with data', async () => {
    const [mon] = (await api.ok('GET', '/api/meta', undefined, { round: 1 })).days;
    await api.ok('PUT', '/api/classes/R1A/options/0', { day_id: mon.id, period: 3 }, { round: 1 });
    const ask = await api.ok('PUT', '/api/day-range', { start: '2026-12-08', end: '2026-12-11' }, { round: 1 });
    assert.equal(ask.confirm, true);
    assert.equal((await api.ok('GET', '/api/meta', undefined, { round: 1 })).days.length, 5, 'nothing changed yet');
    const done = await api.ok('PUT', '/api/day-range', { start: '2026-12-08', end: '2026-12-11', confirmed: true }, { round: 1 });
    assert.deepEqual(done.removed, ['PONEDELJEK']);
    assert.match(done.backup, /pred-spremembo-dni/);
    assert.equal((await api.ok('GET', '/api/meta', undefined, { round: 1 })).days.length, 4);
  });
});
