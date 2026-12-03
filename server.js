// Predstavitve po razredih — plain Node http server + SQLite built into Node (no dependencies)
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { PORT, PUBLIC_DIR, ROUNDS_FILE, STAGING, STAGING_SOURCE_URL } from './src/config.js';
import { dispatch } from './src/http.js';
import { closeRounds, inRound, openRounds } from './src/rounds.js';
import { startDiscordScheduler } from './src/discord.js';
import { refreshFromProduction } from './src/staging.js';
import './src/routes/setup.js';
import './src/routes/classes.js';
import './src/routes/students.js';
import './src/routes/reports.js';
import './src/routes/checklist.js';
import './src/routes/emails.js';

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.ico': 'image/x-icon' };
async function serveStatic(res, pathname) {
  const file = path.normalize(path.join(PUBLIC_DIR, pathname === '/' ? 'index.html' : pathname));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403).end(); return; }
  try {
    const data = await fs.readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' }).end(data);
  } catch { res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found'); }
}

const firstStart = !existsSync(ROUNDS_FILE);
openRounds();
if (!STAGING) startDiscordScheduler();   // daily Discord message with the day's presentations (never from staging)
// a new staging instance starts with a copy of production
if (STAGING && STAGING_SOURCE_URL && firstStart) refreshFromProduction().catch(e => console.error('Staging:', e.message));

// /api/… works on the round in the X-Round header (or ?round=, for download links); anything else is a static file
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (!url.pathname.startsWith('/api/')) return serveStatic(res, url.pathname);
  return inRound(req.headers['x-round'] || url.searchParams.get('round'), () => dispatch(req, res, url));
});
server.listen(PORT, () => console.log(`Predstavitve${STAGING ? ' [STAGING]' : ''}: http://localhost:${PORT}`));

// Clean shutdown (docker stop / Ctrl+C)
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { server.close(); closeRounds(); process.exit(0); });
