// Test helpers: start the real server (server.js) on a free port with an empty database in a temporary folder, and call
// its API as a given user. No dependencies: node:test, node:child_process, fetch.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ADMIN = 'admin';      // in ADMIN_USERS of the test server
export const USER = 'dijak';       // a logged-in non-admin

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.unref();
  s.on('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

// Start server.js; returns { url, dir, api, stop }. env adds / overrides environment variables (e.g. STAGING: '1').
export async function startServer(env = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'predstavitve-test-'));
  const port = await freePort();
  const childEnv = { ...process.env, PORT: String(port), DB_PATH: path.join(dir, 'predstavitve.db'), ADMIN_USERS: ADMIN,
    TZ: 'Europe/Ljubljana', ...env };
  for (const k of ['AUTH_USER_HEADER', 'AUTH_GROUPS_HEADER', 'AUTH_EMAIL_HEADER', 'ADMIN_GROUPS', 'ADMIN_GROUP', 'AUTH_PROXY_SECRET', 'DISCORD_WEBHOOK_URL', 'GIT_COMMIT']) if (!(k in env)) delete childEnv[k];
  if (!('STAGING' in env)) delete childEnv.STAGING;
  const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', d => { log += d; });
  child.stderr.on('data', d => { log += d; });
  const url = `http://127.0.0.1:${port}`;
  // wait until it answers
  for (let i = 0; ; i++) {
    if (child.exitCode !== null) throw new Error(`server exited (${child.exitCode}):\n${log}`);
    try { if ((await fetch(url + '/api/me')).ok) break; } catch { /* not up yet */ }
    if (i > 200) { child.kill(); throw new Error(`server did not start:\n${log}`); }
    await new Promise(r => setTimeout(r, 50));
  }

  // api(method, path, body, { user, round, headers }) → { status, body }; user = login name (null = no login)
  async function api(method, p, body, { user = ADMIN, round, headers = {} } = {}) {
    const h = { ...headers };
    if (user) h.Authorization = 'Basic ' + Buffer.from(`${user}:secret`).toString('base64');
    if (round !== undefined) h['X-Round'] = String(round);
    if (body !== undefined) h['Content-Type'] = 'application/json';
    const res = await fetch(url + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    const type = res.headers.get('content-type') || '';
    return { status: res.status, body: type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
  }
  // Same, but fails the test unless the answer is 200
  api.ok = async (method, p, body, opts) => {
    const r = await api(method, p, body, opts);
    if (r.status !== 200) throw new Error(`${method} ${p} → ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  };

  async function stop() {
    if (child.exitCode === null) {
      const done = new Promise(r => child.once('exit', r));
      child.kill('SIGTERM');
      await done;
    }
    rmSync(dir, { recursive: true, force: true });
  }
  return { url, dir, api, stop, log: () => log };
}

// A small round to test with, built through the API (nothing from v.sync.si: every student has a razrednik, hours are
// typed by hand). Week 2026-12-07 … 2026-12-11 (Mon–Fri), teachers, classes R1A / R1B / R2A, students with timetables.
export async function seedRound(api, opts = {}) {
  await api.ok('PUT', '/api/day-range', { start: '2026-12-07', end: '2026-12-11' }, opts);
  for (const name of ['Ana Novak', 'Borut Kranjc', 'Cvetka Zupan']) await api.ok('POST', '/api/teachers', { name }, opts);
  await api.ok('POST', '/api/classes/bulk', { codes: ['R1A', 'R1B', 'R2A'] }, opts);
  for (const [name, cls, raz] of [['Dijak Ena', 'G1A', 'Ana Novak'], ['Dijak Dva', 'G1A', 'Ana Novak'], ['Dijak Tri', 'G2B', 'Borut Kranjc']]) {
    await api.ok('POST', '/api/students', { name, student_class: cls, razrednik: raz }, opts);
  }
  const meta = await api.ok('GET', '/api/meta', undefined, opts);
  return { meta, days: meta.days };
}
