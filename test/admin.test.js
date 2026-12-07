// Admin vs non-admin rules (src/auth.js, route(…, { admin: true }), checks inside routes): J / opr., SQL, backups /
// restore, Predlagaj razpored apply, "Vsi dijaki ob tej uri"; and the staging-only ?admin=false simulation.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { ADMIN, USER, seedRound, startServer } from './helpers.js';

// SQL konzola rows are arrays (one per row) in the order of `columns`: the value of the first column of the first row
const first = r => r.rows[0]?.[0];
const sql = (api, text) => api.ok('POST', '/api/sql', { sql: text }).then(first);

describe('admin rules', () => {
  let srv, api, day;
  before(async () => {
    srv = await startServer();
    api = srv.api;
    ({ days: [day] } = await seedRound(api));
  });
  after(() => srv?.stop());

  test('/api/me tells admins from others', async () => {
    assert.deepEqual(await api.ok('GET', '/api/me'), { user: ADMIN, admin: true });
    assert.deepEqual(await api.ok('GET', '/api/me', undefined, { user: USER }), { user: USER, admin: false });
    assert.deepEqual(await api.ok('GET', '/api/me', undefined, { user: null }), { user: null, admin: false });
    // admin names are matched without letter case
    assert.equal((await api.ok('GET', '/api/me', undefined, { user: 'ADMIN' })).admin, true);
  });

  test('J and opravičilo: admins only, manjkam: anyone', async () => {
    const hour = `/api/students/${encodeURIComponent('Dijak Ena')}/hours/${day.id}/1`;
    let r = await api('PATCH', hour, { jaka: 1 }, { user: USER });
    assert.equal(r.status, 403);
    assert.match(r.body.error, /samo admini/);
    r = await api('PATCH', hour, { opravicilo: true }, { user: USER });
    assert.equal(r.status, 403);
    r = await api('PATCH', hour, { jaka: 1 }, { user: null });
    assert.equal(r.status, 403);

    await api.ok('PATCH', hour, { willing: true }, { user: USER });
    await api.ok('PATCH', hour, { jaka: 1, opravicilo: true });
    const h = (await api.ok('GET', `/api/students/${encodeURIComponent('Dijak Ena')}/hours`, undefined, { user: USER }))
      .find(x => x.day_id === day.id && x.period === 1);
    assert.equal(h.jaka, 1);
    assert.equal(h.opravicilo, 1);
    assert.equal(h.willing, 1);
  });

  test('a refused J change changes nothing (not even manjkam in the same body)', async () => {
    const hour = `/api/students/${encodeURIComponent('Dijak Dva')}/hours/${day.id}/2`;
    assert.equal((await api('PATCH', hour, { jaka: 1, willing: true }, { user: USER })).status, 403);
    const h = (await api.ok('GET', `/api/students/${encodeURIComponent('Dijak Dva')}/hours`)).find(x => x.day_id === day.id && x.period === 2);
    assert.equal(h, undefined);
  });

  test('Privzete ure: J default admin only, manjkam default anyone', async () => {
    const p = `/api/students/${encodeURIComponent('Dijak Tri')}/defaults`;
    assert.equal((await api('PUT', p, { subject: 'ŠVZ', jaka: true }, { user: USER })).status, 403);
    await api.ok('PUT', p, { subject: 'ŠVZ', willing: true }, { user: USER });
    await api.ok('PUT', p, { subject: 'ŠVZ', jaka: true });
    // deleting a default with J = 1 is admin only too
    assert.equal((await api('DELETE', `${p}/${encodeURIComponent('ŠVZ')}`, undefined, { user: USER })).status, 403);
    await api.ok('DELETE', `${p}/${encodeURIComponent('ŠVZ')}`);
  });

  test('Opraviči ure predstavitev and Vsi dijaki ob tej uri are admin routes', async () => {
    const r = await api('POST', `/api/students/${encodeURIComponent('Dijak Ena')}/excuse-presentations`, {}, { user: USER });
    assert.equal(r.status, 403);
    assert.equal(r.body.error, 'Samo za admine');
    await api.ok('POST', `/api/students/${encodeURIComponent('Dijak Ena')}/excuse-presentations`, {});
    assert.equal((await api('GET', `/api/students-at?day_id=${day.id}&period=1`, undefined, { user: USER })).status, 403);
    assert.equal((await api.ok('GET', `/api/students-at?day_id=${day.id}&period=1`)).length, 3);
  });

  test('errors come in the page language (X-Lang)', async () => {
    const r = await api('POST', '/api/sql', { sql: 'SELECT 1' }, { user: USER, headers: { 'X-Lang': 'en' } });
    assert.equal(r.status, 403);
    assert.equal(r.body.error, 'Admins only');
  });

  test('SQL konzola: admins only; reads run read-only, changes need confirmed and make a backup', async () => {
    assert.equal((await api('POST', '/api/sql', { sql: 'SELECT 1' }, { user: USER })).status, 403);
    assert.equal((await api('GET', '/api/sql/schema', undefined, { user: USER })).status, 403);
    assert.ok((await api.ok('GET', '/api/sql/schema')).some(t => t.name === 'v_class'));

    const read = await api.ok('POST', '/api/sql', { sql: 'SELECT code FROM class ORDER BY code' });
    assert.deepEqual(read.columns, ['code']);
    assert.deepEqual(read.rows.map(r => r[0]), ['R1A', 'R1B', 'R2A']);

    const ask = await api('POST', '/api/sql', { sql: "UPDATE class SET stanje = NULL WHERE code = 'R1A'" });
    assert.equal(ask.status, 409);
    assert.equal(ask.body.confirm, true);
    // nothing changed yet
    assert.ok(await sql(api, "SELECT stanje FROM class WHERE code = 'R1A'"));
    // several statements are a change too
    assert.equal((await api('POST', '/api/sql', { sql: 'SELECT 1; SELECT 2' })).status, 409);

    const done = await api.ok('POST', '/api/sql', { sql: "UPDATE class SET stanje = NULL WHERE code = 'R1A'", confirmed: true });
    assert.equal(done.changes, 1);
    assert.match(done.backup, /pred-sql-/);
    assert.equal(await sql(api, "SELECT stanje FROM class WHERE code = 'R1A'"), null);
  });

  test('backups: list, download and restore are admin only; restore brings the data back', async () => {
    assert.equal((await api('GET', '/api/backups', undefined, { user: USER })).status, 403);
    const list = await api.ok('GET', '/api/backups');
    const sqlBackup = list.find(b => b.name.includes('-pred-sql-'));
    assert.ok(sqlBackup, 'the SQL change above left a backup');
    assert.equal(sqlBackup.current, true);

    const name = encodeURIComponent(sqlBackup.name);
    assert.equal((await api('GET', `/api/backups/${name}`, undefined, { user: USER })).status, 403);
    const file = await api('GET', `/api/backups/${name}`);
    assert.equal(file.status, 200);
    assert.equal(file.body.subarray(0, 15).toString(), 'SQLite format 3');

    assert.equal((await api('POST', `/api/backups/${name}/restore`, {}, { user: USER })).status, 403);
    const restored = await api.ok('POST', `/api/backups/${name}/restore`, {});
    assert.equal(restored.restored, sqlBackup.name);
    // the copy was taken before the UPDATE: R1A has its stanje again
    assert.ok(await sql(api, "SELECT stanje FROM class WHERE code = 'R1A'"));
    // and the database before the restore was saved too
    assert.ok((await api.ok('GET', '/api/backups')).some(b => b.name.includes('-pred-restorom-')));
  });

  test('backup names cannot leave data/backups/', async () => {
    for (const bad of ['..%2Fpredstavitve.db', 'x.txt', '%2Fetc%2Fpasswd']) {
      const r = await api('GET', `/api/backups/${bad}`);
      assert.ok([400, 404].includes(r.status), `${bad} → ${r.status}`);
    }
  });

  test('Predlagaj razpored: preview for anyone, apply admin only', async () => {
    const plan = await api.ok('POST', '/api/plan', {}, { user: USER });
    const r = await api('POST', '/api/plan/apply', { fingerprint: plan.fingerprint, classes: [] }, { user: USER });
    assert.equal(r.status, 403);
  });

  test('Uvozi bazo (POST /api/db/import) is admin only', async () => {
    const file = await api.ok('GET', '/api/db/export');
    const send = (user, extra = '') => fetch(`${srv.url}/api/db/import?confirm=1${extra}`, { method: 'POST', body: file,
      headers: { 'Content-Type': 'application/octet-stream',
        ...(user ? { Authorization: 'Basic ' + Buffer.from(`${user}:x`).toString('base64') } : {}) } });
    let r = await send(USER);
    assert.equal(r.status, 403);
    assert.equal((await r.json()).error, 'Samo za admine');
    assert.equal((await send(null)).status, 403);
    r = await send(ADMIN);
    assert.equal(r.status, 200, await r.text());
  });

  test('without STAGING, ?admin=false and X-Sim-Admin are ignored', async () => {
    assert.equal((await api.ok('GET', '/api/me?admin=false')).admin, true);
    assert.equal((await api.ok('GET', '/api/me', undefined, { headers: { 'X-Sim-Admin': 'false' } })).admin, true);
  });
});

describe('staging: simulated non-admin', () => {
  let srv;
  before(async () => { srv = await startServer({ STAGING: '1' }); });
  after(() => srv?.stop());

  test('X-Sim-Admin: false / ?admin=false make an admin request a non-admin one', async () => {
    const { api } = srv;
    assert.deepEqual(await api.ok('GET', '/api/me', undefined, { headers: { 'X-Sim-Admin': 'false' } }),
      { user: ADMIN, admin: false, admin_simulated: true });
    assert.equal((await api.ok('GET', '/api/me?admin=false')).admin, false);
    assert.equal((await api('POST', '/api/sql?admin=false', { sql: 'SELECT 1' })).status, 403);
    assert.equal(await sql(api, 'SELECT 1 AS x'), 1);
    // it never makes anyone an admin
    assert.equal((await api.ok('GET', '/api/me?admin=true', undefined, { user: USER })).admin, false);
  });

  test('Uvozi bazo is refused for a simulated non-admin', async () => {
    const file = await srv.api.ok('GET', '/api/db/export');
    const r = await fetch(`${srv.url}/api/db/import?admin=false`, { method: 'POST', body: file, headers: {
      'Content-Type': 'application/octet-stream', Authorization: 'Basic ' + Buffer.from(`${ADMIN}:x`).toString('base64') } });
    assert.equal(r.status, 403);
  });
});

// Authentik forward auth: Nginx Proxy Manager passes X-authentik-username / -groups / -email (docs/authentik.md)
describe('Authentik headers', () => {
  let srv;
  const ak = (user, groups, extra = {}) => ({ user: null, headers: {
    ...(user ? { 'X-authentik-username': user } : {}), ...(groups ? { 'X-authentik-groups': groups } : {}), ...extra } });
  before(async () => {
    srv = await startServer({ STAGING: '1', AUTH_USER_HEADER: 'X-authentik-username', AUTH_GROUPS_HEADER: 'X-authentik-groups',
      AUTH_EMAIL_HEADER: 'X-authentik-email', ADMIN_GROUPS: 'predstavitve-admins' });
  });
  after(() => srv?.stop());

  test('user, groups and e-mail from the headers; admin by group or ADMIN_USERS', async () => {
    const { api } = srv;
    assert.deepEqual(await api.ok('GET', '/api/me', undefined, ak('ana', 'ucitelji|Predstavitve-Admins', { 'X-authentik-email': 'ana@example.org' })),
      { user: 'ana', email: 'ana@example.org', groups: ['ucitelji', 'Predstavitve-Admins'], admin: true });
    assert.equal((await api.ok('GET', '/api/me', undefined, ak('bor', 'ucitelji'))).admin, false);
    assert.equal((await api.ok('GET', '/api/me', undefined, ak(ADMIN, ''))).admin, true);
    assert.equal((await api('POST', '/api/sql', { sql: 'SELECT 1' }, ak('bor', 'ucitelji'))).status, 403);
    assert.equal((await api.ok('POST', '/api/sql', { sql: 'SELECT 1 AS x' }, ak('ana', 'predstavitve-admins'))).rows[0][0], 1);
  });

  test('groups are ignored without the user header (Basic auth fallback)', async () => {
    const r = await srv.api.ok('GET', '/api/me', undefined, { user: USER, headers: { 'X-authentik-groups': 'predstavitve-admins' } });
    assert.deepEqual(r, { user: USER, admin: false });
  });

  test('staging ?admin=false still works with Authentik', async () => {
    const r = await srv.api.ok('GET', '/api/me?admin=false', undefined, ak('ana', 'predstavitve-admins'));
    assert.equal(r.admin, false);
    assert.equal(r.admin_simulated, true);
  });
});

describe('AUTH_PROXY_SECRET', () => {
  let srv;
  before(async () => { srv = await startServer({ AUTH_PROXY_SECRET: 's3cret' }); });
  after(() => srv?.stop());

  test('requests from outside need the secret header; local ones (the health check) do not', async t => {
    assert.equal((await fetch(`${srv.url}/api/me`)).status, 200);
    // a non-loopback address of this machine stands in for a client that reaches the container directly
    const ip = Object.values(os.networkInterfaces()).flat().find(i => i.family === 'IPv4' && !i.internal)?.address;
    if (!ip) { t.skip('no non-loopback IPv4 address'); return; }
    const remote = srv.url.replace('127.0.0.1', ip);
    assert.equal((await fetch(`${remote}/api/me`)).status, 403);
    assert.equal((await fetch(`${remote}/`)).status, 403);
    assert.equal((await fetch(`${remote}/api/me`, { headers: { 'X-Proxy-Secret': 'wrong!' } })).status, 403);
    assert.equal((await fetch(`${remote}/api/me`, { headers: { 'X-Proxy-Secret': 's3cret' } })).status, 200);
  });
});
