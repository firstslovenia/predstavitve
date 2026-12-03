// Paths and small helpers shared by the server modules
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
// APP_ENV=staging: a test copy of the app (STAGING label in the page, no daily Discord message). STAGING_SOURCE_URL is
// the production app it copies its rounds from (Nastavitve → Staging, and on the first start), e.g. http://predstavitve:3000
export const STAGING = (process.env.APP_ENV || '').trim().toLowerCase() === 'staging';
export const STAGING_SOURCE_URL = (process.env.STAGING_SOURCE_URL || '').trim().replace(/\/+$/, '') || null;

const pad = n => String(n).padStart(2, '0');
// Server's local time (TZ=Europe/Ljubljana in Docker) as "YYYY-MM-DDTHH:MM"
export function localNow() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
// Local time for file names, e.g. 2026-11-29-22-03-46
export const stamp = () => {
  const d = new Date();
  return `${localNow().replace('T', '-').replace(':', '-')}-${pad(d.getSeconds())}`;
};
// "Marec 2027" → "marec-2027"
export const slug = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'runda';
// Path as an SQL string literal (VACUUM INTO / ATTACH)
export const sqlPath = f => `'${f.replace(/'/g, "''")}'`;
// Where a file is, for messages
export const rel = f => path.relative(ROOT, f);
