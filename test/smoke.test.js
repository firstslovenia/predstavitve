// Every read-only page endpoint answers 200 on an empty round and on a small filled one (endpoints that ask v.sync.si
// or Discord are left out: tests run offline). Plus the static files and unknown routes.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { USER, seedRound, startServer } from './helpers.js';

const GETS = [
  '/api/meta', '/api/me', '/api/rounds', '/api/rounds/1/summary', '/api/classes', '/api/students',
  '/api/schedule', '/api/schedule-presenters', '/api/willing', '/api/passed', '/api/current',
  '/api/student-schedule?name=Dijak%20Ena&vsi=Da', '/api/excuses?who=Razrednik&vsi=Da', '/api/excuses?who=Profesor&vsi=Ne',
  '/api/teacher-schedule?teacher=Ana%20Novak', '/api/missing-excuses?by=profesor', '/api/missing-excuses?by=razrednik',
  '/api/checklist', '/api/emails', '/api/email-signature', '/api/discord', '/api/discord/alerts',
  '/api/db/export',
];

describe('smoke: read-only endpoints', () => {
  let srv;
  before(async () => { srv = await startServer(); });
  after(() => srv?.stop());

  test('empty round', async () => {
    for (const p of GETS) assert.equal((await srv.api('GET', p, undefined, { user: USER })).status, 200, p);
  });

  test('filled round, a chosen slot with presenters', async () => {
    const { api } = srv;
    const { days } = await seedRound(api);
    await api.ok('PUT', '/api/classes/R1A/options/0', { day_id: days[2].id, period: 3, room: '101', subject: 'MAT', teacher: 'Ana Novak' });
    await api.ok('PATCH', '/api/classes/R1A', { chosen_option: 0 });
    await api.ok('PATCH', `/api/students/Dijak%20Ena/hours/${days[2].id}/3`, { subject: 'FIZ', teacher: 'Cvetka Zupan' });
    await api.ok('PATCH', `/api/students/Dijak%20Ena/hours/${days[2].id}/3`, { willing: true });
    const r1a = (await api.ok('GET', '/api/classes')).find(c => c.code === 'R1A');
    assert.deepEqual(r1a.presenters.map(p => p.name), ['Dijak Ena'], 'manjkam put the student on the class');
    for (const p of GETS) assert.equal((await api('GET', p, undefined, { user: USER })).status, 200, p);
    // Opravičevanje for the razrednik lists the presenter's lesson then
    const ex = await api.ok('GET', '/api/excuses?who=Razrednik&teacher=Ana%20Novak&vsi=Da');
    assert.match(JSON.stringify(ex), /Dijak Ena/);
    // and Vsi emaili za Thunderbird has drafts now
    assert.equal((await api('GET', '/api/emails/export?kinds=predstavitev,razrednik,profesor')).status, 200);
  });

  test('static files and unknown routes', async () => {
    const page = await fetch(srv.url + '/');
    assert.equal(page.status, 200);
    assert.match(await page.text(), /<main id="app">/);
    assert.equal((await fetch(srv.url + '/js/main.js')).headers.get('content-type'), 'text/javascript; charset=utf-8');
    // nothing outside public/ is served
    for (const p of ['/../package.json', '/%2e%2e/package.json', '/..%2fpackage.json', '/%2e%2e%2fsrc%2fauth.js']) {
      assert.ok([403, 404].includes((await fetch(srv.url + p)).status), p);
    }
    const r = await srv.api('GET', '/api/ni-takega');
    assert.equal(r.status, 404);
    assert.equal(r.body.error, 'Ni takšne poti');
  });
});
