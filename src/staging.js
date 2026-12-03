// Staging (APP_ENV=staging): a test copy of the app next to production. Its data is a copy of production's rounds,
// fetched over HTTP from STAGING_SOURCE_URL (GET /api/rounds + /api/db/export of each round); production is only read.
import { STAGING, STAGING_SOURCE_URL } from './config.js';
import { HttpError } from './http.js';
import { replaceAllRounds } from './rounds.js';

let busy = false;

async function fetchOk(path) {
  let res;
  try { res = await fetch(STAGING_SOURCE_URL + path, { signal: AbortSignal.timeout(60000) }); }
  catch (e) { throw new HttpError(502, `Produkcija (${STAGING_SOURCE_URL}) ni dosegljiva: ${e.cause?.code || e.message}`); }
  if (!res.ok) throw new HttpError(502, `Produkcija je vrnila ${res.status} za ${path}`);
  return res;
}

// Replace all staging rounds with the current production data
export async function refreshFromProduction() {
  if (!STAGING) throw new HttpError(403, 'Osvežitev iz produkcije deluje samo v staging okolju (APP_ENV=staging)');
  if (!STAGING_SOURCE_URL) throw new HttpError(400, 'STAGING_SOURCE_URL ni nastavljen');
  if (busy) throw new HttpError(409, 'Osvežitev že poteka');
  busy = true;
  try {
    const list = await (await fetchOk('/api/rounds')).json();
    const dbs = [];
    for (const r of list) dbs.push({ ...r, buffer: Buffer.from(await (await fetchOk(`/api/db/export?round=${r.id}`)).arrayBuffer()) });
    const result = replaceAllRounds(dbs);
    console.log(`Staging: osveženo iz ${STAGING_SOURCE_URL} (${dbs.length} rund)`);
    return result;
  } finally { busy = false; }
}
