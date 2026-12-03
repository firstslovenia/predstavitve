// Paths and small helpers shared by the server modules
import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PORT = Number(process.env.PORT || 3000);
// The first round's database; every other file lives next to it
export const DB_PATH = process.env.DB_PATH || path.join(ROOT, 'data', 'predstavitve.db');
export const DATA_DIR = path.dirname(DB_PATH);
export const BACKUP_DIR = path.join(DATA_DIR, 'backups');
export const ROUNDS_FILE = path.join(DATA_DIR, 'rounds.json');
export const SCHEMA_FILE = path.join(ROOT, 'db', 'schema.sql');
export const SEED_FILE = path.join(ROOT, 'db', 'seed.sql');   // school data from the spreadsheet; optional, not in git
export const PUBLIC_DIR = path.join(ROOT, 'public');

// The git commit the app runs from (shown on staging): env GIT_COMMIT, else commit.json (the Docker build saves GitHub's
// answer for the branch there), else read from .git (local checkout); null when unknown
function gitCommit() {
  const sha = s => (/^[0-9a-f]{40}$/.test(s || '') ? s : null);
  if (process.env.GIT_COMMIT) return process.env.GIT_COMMIT.trim() || null;
  try { const c = sha(JSON.parse(readFileSync(path.join(ROOT, 'commit.json'), 'utf8')).sha); if (c) return c; } catch { /* no file */ }
  try {
    const dir = path.join(ROOT, '.git'), read = f => readFileSync(path.join(dir, f), 'utf8').trim();
    const head = read('HEAD');
    if (!head.startsWith('ref: ')) return sha(head);
    const ref = head.slice(5);
    if (existsSync(path.join(dir, ref))) return sha(read(ref));
    const line = read('packed-refs').split('\n').find(l => l.endsWith(' ' + ref));
    return sha(line?.split(' ')[0]);
  } catch { return null; }
}
export const COMMIT = gitCommit();

const pad = n => String(n).padStart(2, '0');
const fmt = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
// Server's real local time (TZ=Europe/Ljubljana in Docker) as "YYYY-MM-DDTHH:MM"
export const realNow = () => fmt(new Date());

// Simulated time, only on staging (env STAGING=1, docker-compose.staging.yml): the page opened with
// ?time=2026-12-03T14:52 sends X-Sim-Now on every request and those requests see that time as "now". Production ignores
// it. The Discord scheduler, backups and other timestamps always use the real time.
export const STAGING = /^(1|true|yes)$/i.test(process.env.STAGING || '');
const sim = new AsyncLocalStorage();
export const SIM_NOW = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d$/;
export const withSimNow = (value, fn) => sim.run(STAGING && SIM_NOW.test(value || '') ? value : null, fn);
export const simNow = () => sim.getStore() || null;
// "Now" for planning logic (Minili termini, today's day …): the simulated time when set, otherwise the real one
export const localNow = () => simNow() || realNow();
// Real local time for file names, e.g. 2026-11-29-22-03-46
export const stamp = () => `${realNow().replace('T', '-').replace(':', '-')}-${pad(new Date().getSeconds())}`;
// "Marec 2027" → "marec-2027"
export const slug = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'runda';
// Path as an SQL string literal (VACUUM INTO / ATTACH)
export const sqlPath = f => `'${f.replace(/'/g, "''")}'`;
// Where a file is, for messages
export const rel = f => path.relative(ROOT, f);
