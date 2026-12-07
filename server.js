// Predstavitve po razredih — plain Node http server + SQLite built into Node (no dependencies)
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { PORT, PUBLIC_DIR, withSimNow } from './src/config.js';
import { dispatch } from './src/http.js';
import { fromProxy, withUser } from './src/auth.js';
import { withLang } from './src/i18n.js';
import { closeRounds, inRound, openRounds } from './src/rounds.js';
import { startDiscordScheduler } from './src/discord.js';
import './src/routes/setup.js';
import './src/routes/rounds.js';
import './src/routes/classes.js';
import './src/routes/students.js';
import './src/routes/reports.js';
import './src/routes/checklist.js';
import './src/routes/emails.js';
import './src/routes/sql.js';

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.ico': 'image/x-icon' };
async function serveStatic(res, pathname) {
  const file = path.normalize(path.join(PUBLIC_DIR, pathname === '/' ? 'index.html' : pathname));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403).end(); return; }
  try {
    const data = await fs.readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' }).end(data);
  } catch { res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found'); }
}

openRounds();
startDiscordScheduler();   // daily Discord message with the day's presentations

// /api/… works on the round in the X-Round header (or ?round=, for download links), on staging at the simulated time in
// X-Sim-Now (or ?time=) when one is set, as the user the proxy logged in (Authentik headers or Basic auth, src/auth.js; on staging X-Sim-Admin: false or
// ?admin=false = as a non-admin), with messages in the page's language
// (X-Lang or ?lang=, src/i18n.js); anything else is a static file
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (!fromProxy(req)) { res.writeHead(403, { 'Content-Type': 'text/plain' }).end('Forbidden'); return; }   // AUTH_PROXY_SECRET
  if (!url.pathname.startsWith('/api/')) return serveStatic(res, url.pathname);
  return withLang(req.headers['x-lang'] || url.searchParams.get('lang'), () => withUser(req, () => withSimNow(req.headers['x-sim-now'] || url.searchParams.get('time'),
    () => inRound(req.headers['x-round'] || url.searchParams.get('round'), () => dispatch(req, res, url))), url));
});
server.listen(PORT, () => console.log(`Predstavitve: http://localhost:${PORT}`));

// Clean shutdown (docker stop / Ctrl+C)
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { server.close(); closeRounds(); process.exit(0); });
