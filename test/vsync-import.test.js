// Imports from v.sync.si through the real routes, against a fake easistent-tt API (startFakeVsync, EATT_URL):
// student timetables (teacher matching, unknown teachers, lessons without a teacher, cancelled lessons, groups),
// importing again, RUR import + extra subjects, and v.sync.si being unreachable.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { seedRound, startFakeVsync, startServer } from './helpers.js';

const TEACHERS = [
  { key: 't1', short: 'NovA', fullName: 'A. Novak' },
  { key: 't2', short: 'KraB', fullName: 'B. Kranjc' },
  { key: 't3', short: 'ZorC', fullName: 'C. Zorman' },   // not in Profesorji: added under the short name
];
// Monday of G1A (API period 0 = our 1. ura)
const MONDAY = [
  { periodIndex: 0, title: { short: 'MAT' }, teacherKey: 't1', classroomKey: '101' },
  { periodIndex: 1, title: { short: 'ŠVZ' }, teacherKey: null },                      // no teacher: used to add a NULL teacher
  { periodIndex: 2, title: { short: 'RUR', long: 'Razredna ura' }, teacherKey: 't2', classroomKey: '102' },
  { periodIndex: 3, title: { short: 'FIZ' }, teacherKey: 't3', classroomKey: 'U12' },
  { periodIndex: 4, title: { short: 'KEM' }, teacherKey: 't1', flags: ['CANCELED'] },  // cancelled = free
  { periodIndex: 5, title: { short: 'ANG' }, teacherKey: 't1' },                      // two parallel groups
  { periodIndex: 5, title: { short: 'NEM' }, teacherKey: null },
];
const EMA = encodeURIComponent('Dijak Ena');

describe('import from v.sync.si (fake API)', () => {
  let vsync, s, api, days;
  const nullTeachers = async () => {
    const r = await api.ok('POST', '/api/sql', { sql: "SELECT count(*) AS n FROM teacher WHERE name IS NULL OR trim(name) = ''" });
    return Object.values(r.rows[0])[0];
  };
  before(async () => {
    vsync = await startFakeVsync({
      monday: '2026-12-07', teachers: TEACHERS, classes: [{ key: 'c1', display: 'G1A' }, { key: 'c2', display: 'R1A' }],
      events: week => (week === 10 ? MONDAY.map(e => ({ classKey: 'c1', dayIndex: 0, ...e })) : []),
    });
    s = await startServer({ EATT_URL: vsync.url, NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost' });
    api = s.api;
    ({ days } = await seedRound(api));
    await api.ok('POST', '/api/classes', { code: 'G1A' });
  });
  after(async () => { await s?.stop(); await vsync?.close(); });

  test('student import: teachers matched by initial + surname, unknown ones added, none for lessons without a teacher', async () => {
    const res = await api.ok('POST', `/api/students/${EMA}/import`);
    assert.deepEqual(res.addedTeachers, ['ZorC']);
    assert.equal(res.lessons, 5);
    assert.equal(res.ambiguous, 1);
    assert.equal(await nullTeachers(), 0);
    const teachers = (await api.ok('GET', '/api/meta')).teachers;
    assert.ok(teachers.includes('ZorC') && !teachers.includes('NovA') && !teachers.includes('KraB'));

    const hours = await api.ok('GET', `/api/students/${EMA}/hours`);
    const at = p => hours.find(h => h.day_id === days[0].id && h.period === p);
    assert.deepEqual([at(1).subject, at(1).teacher], ['MAT', 'Ana Novak']);
    assert.deepEqual([at(2).subject, at(2).teacher], ['ŠVZ', null]);
    assert.deepEqual([at(3).subject, at(3).teacher], ['RUR', 'Borut Kranjc']);
    assert.deepEqual([at(4).subject, at(4).teacher], ['FIZ', 'ZorC']);
    assert.equal(at(5), undefined, 'cancelled lesson = free hour');
    assert.equal(at(6).alternatives.length, 2);
    assert.equal(at(6).teacher, null);
  });

  test('importing again (all students) adds no teachers and keeps J / manjkam', async () => {
    const before = (await api.ok('GET', '/api/meta')).teachers.length;
    await api.ok('PATCH', `/api/students/${EMA}/hours/${days[0].id}/1`, { jaka: 1, willing: true });
    const all = await api.ok('POST', '/api/students/import');
    assert.ok(all.find(r => r.name === 'Dijak Ena' && !r.error));
    assert.ok(all.find(r => r.name === 'Dijak Tri').error, 'G2B is not on v.sync.si');
    assert.equal((await api.ok('GET', '/api/meta')).teachers.length, before);
    assert.equal(await nullTeachers(), 0);
    const h = (await api.ok('GET', `/api/students/${EMA}/hours`)).find(x => x.day_id === days[0].id && x.period === 1);
    assert.equal(h.jaka, 1);
    assert.equal(h.willing, 1);
  });

  test('RUR import fills the first empty option and can run again', async () => {
    const first = await api.ok('POST', '/api/classes/import-rur', {});
    assert.match(first.backup, /pred-uvozom-rur/);
    const g1a = async () => (await api.ok('GET', '/api/classes')).find(c => c.code === 'G1A');
    const o = (await g1a()).options[0];
    assert.deepEqual([o.day_id, o.period, o.subject, o.teacher, o.room], [days[0].id, 3, 'RUR', 'Borut Kranjc', '102']);
    await api.ok('POST', '/api/classes/import-rur', {});
    assert.equal((await g1a()).options.filter(x => x.subject === 'RUR').length, 1, 'not added twice');
  });

  test('extra subjects: preview writes nothing; a lesson without a teacher adds no teacher', async () => {
    const preview = await api.ok('POST', '/api/classes/import-rur', { subjects: ['ŠVZ'], preview: true });
    assert.equal(preview.backup ?? null, null);
    await api.ok('POST', '/api/classes/import-rur', { subjects: ['ŠVZ'] });
    const svz = (await api.ok('GET', '/api/classes')).find(c => c.code === 'G1A').options.find(o => o.subject === 'ŠVZ');
    assert.ok(svz, 'ŠVZ added as an alternative');
    assert.equal(svz.teacher, null);
    assert.equal(await nullTeachers(), 0);
  });

  test('v.sync.si unreachable: a clear error (502)', async () => {
    const down = await startServer({ EATT_URL: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost' });
    try {
      await seedRound(down.api);
      const r = await down.api('POST', `/api/students/${EMA}/import`);
      assert.equal(r.status, 502);
      assert.match(r.body.error, /v\.sync\.si/);
    } finally { await down.stop(); }
  });
});
