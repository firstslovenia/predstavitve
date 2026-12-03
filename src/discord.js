// Discord: every morning (Nastavitve → Discord, default 07:00 server time) each round posts that day's presentations
// and their presenters to a Discord webhook. Unconfirmed presentations (stanje not potrjeno / opravljeno) are listed
// too, marked NEPOTRJENO. The webhook URL is Nastavitve's (setting.discord_webhook, per round), else the
// DISCORD_WEBHOOK_URL environment variable. On staging (STAGING=1) only the environment variable counts: a production
// database imported there keeps its webhook, but staging never posts to it; staging messages are marked [STAGING].
// Nothing is posted on a day without presentations.
// Before posting, the day's slots are checked against v.sync.si (src/timetablecheck.js): mismatches (cancelled lesson,
// other room / subject / teacher, other bell times) are listed in the message, a failed check is only a note.
import { STAGING, localNow, realNow } from './config.js';
import { HttpError, hhmm } from './http.js';
import { inRound, listRounds } from './rounds.js';
import { one, q } from './store.js';
import { checkDay } from './timetablecheck.js';
import { labelToIso } from './vsync.js';

export const DEFAULT_TIME = '07:00';
const WINDOW_MIN = 180;            // a server (re)started up to 3 h after the time still sends that morning's message
const RETRY_MS = 10 * 60 * 1000;   // after a failed send, try again in 10 minutes
const WEBHOOK_RE = /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api(?:\/v\d+)?\/webhooks\/(\d+)\/([\w-]+)$/;

const getSetting = key => one('SELECT value FROM setting WHERE key = $1', [key])?.value ?? null;
function setSetting(key, value) {
  if (value === null || value === '') q('DELETE FROM setting WHERE key = $1', [key]);
  else q('INSERT INTO setting(key, value) VALUES ($1, $2) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, value]);
}

const envUrl = () => (process.env.DISCORD_WEBHOOK_URL || '').trim() || null;
// Staging: only the environment's webhook (its own test channel), never the one stored in an imported database
export const webhookUrl = () => STAGING ? envUrl() : getSetting('discord_webhook') || envUrl();
export const sendTime = () => getSetting('discord_time') || DEFAULT_TIME;

export function checkWebhook(v) {
  const s = String(v ?? '').trim();
  if (s && !WEBHOOK_RE.test(s)) throw new HttpError(400, 'To ni Discord webhook URL (https://discord.com/api/webhooks/…)');
  return s || null;
}
// The URL is a secret (anyone with it can post to the channel): pages only see the webhook id and the token's end
const hint = url => { const m = url && url.match(WEBHOOK_RE); return m ? `…/webhooks/${m[1]}/…${m[2].slice(-4)}` : null; };

// What Nastavitve shows
export function discordConfig() {
  const own = getSetting('discord_webhook'), env = envUrl(), url = webhookUrl();
  return {
    hint: hint(url),
    source: !url ? null : STAGING || !own ? 'env' : 'nastavitve',
    env: !!env,
    staging: STAGING,
    ignored: STAGING && !!own,   // staging: a webhook from an imported database, never used
    time: sendTime(),
    last_sent: getSetting('discord_last_sent'),
  };
}
export function saveDiscordConfig(body) {
  if ('url' in body) {
    const url = checkWebhook(body.url);
    if (url && STAGING) throw new HttpError(400, 'Na stagingu se webhook nastavi samo s spremenljivko DISCORD_WEBHOOK_URL (Portainer → stack)');
    setSetting('discord_webhook', url);
  }
  if ('time' in body) setSetting('discord_time', hhmm('Čas pošiljanja')(body.time));
  return discordConfig();
}

// The round's days with their dates
export const daysWithDates = (today = localNow().slice(0, 10)) =>
  q('SELECT id, label FROM day ORDER BY sort_order, id').map(d => ({ ...d, iso: labelToIso(d.label, today) }));

// Presentations whose chosen slot is on the given day, with presenters
export function presentationsOn(dayId) {
  const times = new Map(q('SELECT period, start_time, end_time FROM period_time').map(t => [t.period, t]));
  const classes = q(`SELECT v.code, v.day_label, v.period, v.room, v.subject, v.teacher, v.stanje, v.status,
        COALESCE(s.confirmed, 0) AS confirmed, COALESCE(s.done, 0) AS done
      FROM v_class v LEFT JOIN stanje s ON s.label = v.stanje
      WHERE v.day_id = $1 AND v.period IS NOT NULL ORDER BY v.period, v.sort_order, v.code`, [dayId]);
  return classes.map(c => ({
    ...c,
    time: times.get(c.period),
    presenters: q(`SELECT name, student_class, subject_at_hour, jaka, opravicilo FROM v_presenter
                   WHERE class_code = $1 AND name IS NOT NULL ORDER BY position, id`, [c.code]),
  }));
}

// ---- the message ----
const esc = s => String(s ?? '').replace(/([\\*_~`|>[\]])/g, '\\$1').replace(/@/g, '@\u200b');
const GREEN = 0x2ecc71, ORANGE = 0xe67e22, RED = 0xe74c3c;

function presenterLine(p) {
  const who = `${esc(p.name)}${p.student_class ? ` (${esc(p.student_class)})` : ''}`;
  const state = p.subject_at_hour === '/' ? '✅ prosta ura'
    : p.opravicilo === 1 ? '✅ opravičen'
    : p.jaka === 1 ? '🟡 verjetno lahko, še brez opravičila'
    : p.jaka === 0 ? '🔴 profesor ni obveščen'
    : '❔ ni podatka';
  const lesson = p.subject_at_hour && p.subject_at_hour !== '/' ? ` · ima ${esc(p.subject_at_hour)}` : '';
  return `• ${who} — ${state}${lesson}`;
}

// checked: v.sync.si was read → the title says whether the slot matches it (🔴 + what changed, or ✅)
function embedOf(c, issues, checked) {
  const confirmed = c.confirmed || c.done;
  const t = c.time?.start_time && c.time?.end_time ? ` (${c.time.start_time}–${c.time.end_time})` : '';
  const where = [c.room && `učilnica ${esc(c.room)}`, c.subject && esc(c.subject), c.teacher && `pri ${esc(c.teacher)}`].filter(Boolean).join(' · ');
  const lines = [
    confirmed ? `✅ Potrjeno${c.stanje ? ` · ${esc(c.stanje)}` : ''}`
      : `⚠️ **NEPOTRJENO**${c.stanje ? ` · stanje: ${esc(c.stanje)}` : ' · brez stanja'}`,
    where && `📍 ${where}`,
    '',
    c.presenters.length ? `👥 **Predvideni dijaki (${c.presenters.length})**` : '👥 Ni predvidenih dijakov',
    ...c.presenters.map(presenterLine),
    c.presenters.length ? `Status: ${esc(c.status)}` : null,
    ...(issues?.length ? ['', '🔎 **Ne ujema se z v.sync.si**', ...issues.map(i => `• ${esc(i)}`)] : []),
  ].filter(l => l !== null && l !== false && l !== undefined);
  return {
    title: (`${confirmed ? '' : '⚠️ '}${c.period}. ura${t} · ${c.code}${confirmed ? '' : ' — nepotrjeno'}` +
      (issues?.length ? ` · 🔴 ${issues.join('; ')}` : checked ? ' · ✅ ujema se z v.sync.si' : '')).slice(0, 256),
    description: lines.join('\n').slice(0, 4000),
    color: issues?.length ? RED : confirmed ? GREEN : ORANGE,   // red: doesn't match v.sync.si
  };
}

// Discord limits: 10 embeds and ~6000 characters per message → [{ content, embeds }]
// check = checkDay()'s result (or undefined: no v.sync.si line)
function checkLines(check) {
  if (!check) return [];
  if (check.error) return [`🔎 v.sync.si: preverjanje ni uspelo (${esc(check.error)})`];
  const n = check.issues.size;
  return [
    n ? `🔎 v.sync.si: **${n} ${n === 1 ? 'predstavitev se ne ujema' : n === 2 ? 'predstavitvi se ne ujemata' : n <= 4 ? 'predstavitve se ne ujemajo' : 'predstavitev se ne ujema'}** z urnikom ⚠️`
      : '🔎 v.sync.si: vse ure se ujemajo z urnikom ✅',
    ...(check.times.length ? ['⏰ Časi ur na v.sync.si so drugačni kot v Nastavitvah:', ...check.times.map(t => `• ${esc(t)}`)] : []),
  ];
}

export function buildMessages(dayLabel, list, { test = false, check } = {}) {
  const unconfirmed = list.filter(c => !(c.confirmed || c.done)).length;
  const head = `${STAGING ? '🚧 **[STAGING]** ' : ''}${test ? '🧪 *Testno sporočilo*\n' : ''}📅 **Predstavitve — ${esc(dayLabel)}**`;
  if (!list.length) return [{ content: `${head}\nTa dan ni načrtovanih predstavitev.`, embeds: [] }];
  const summary = `${list.length} ${list.length === 1 ? 'predstavitev' : list.length === 2 ? 'predstavitvi' : list.length <= 4 ? 'predstavitve' : 'predstavitev'}` +
    (unconfirmed ? `, od tega **${unconfirmed} nepotrjen${unconfirmed === 1 ? 'a' : unconfirmed === 2 ? 'i' : unconfirmed <= 4 ? 'e' : 'ih'}** ⚠️` : ', vse potrjene ✅');
  const embeds = list.map(c => embedOf(c, check?.issues?.get(c.code), !!check && !check.error));
  const out = [];
  let cur = { content: [head, summary, ...checkLines(check)].join('\n').slice(0, 2000), embeds: [] }, size = 0;
  for (const e of embeds) {
    const n = e.title.length + e.description.length;
    if (cur.embeds.length === 10 || size + n > 5500) { out.push(cur); cur = { content: null, embeds: [] }; size = 0; }
    cur.embeds.push(e); size += n;
  }
  out.push(cur);
  return out;
}

async function post(url, message) {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url + '?wait=true', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'predstavitve-discord' },
      body: JSON.stringify({ username: STAGING ? 'Predstavitve [STAGING]' : 'Predstavitve', allowed_mentions: { parse: [] }, ...message }),
      signal: AbortSignal.timeout(15000),
    });
    if (res.ok) return;
    if (res.status === 429 && attempt < 3) {   // rate limited: wait as long as Discord says
      const wait = Number((await res.json().catch(() => ({}))).retry_after) || 1;
      await new Promise(r => setTimeout(r, Math.min(wait, 10) * 1000));
      continue;
    }
    const body = await res.text().catch(() => '');
    throw new Error(`Discord je vrnil ${res.status}${res.status === 401 || res.status === 404 ? ' (webhook ne obstaja več ali URL ni pravi)' : ''}${body ? ': ' + body.slice(0, 200) : ''}`);
  }
}

// Post the presentations of a day of the current round; returns { day, presentations, unconfirmed, messages }
export async function sendDay(day, { test = false, url = webhookUrl() } = {}) {
  if (!url) throw new HttpError(400, 'Discord webhook ni nastavljen (Nastavitve → Discord ali DISCORD_WEBHOOK_URL)');
  const list = presentationsOn(day.id);
  const check = await checkDay(day, list);
  const messages = buildMessages(day.label, list, { test, check });
  try { for (const m of messages) await post(url, m); }
  catch (e) { throw new HttpError(502, e.name === 'TimeoutError' ? 'Discord se ni odzval' : e.message); }
  return { day: day.label, presentations: list.length, unconfirmed: list.filter(c => !(c.confirmed || c.done)).length, messages: messages.length, vsync: checkSummary(check) };
}

// The check as JSON (API answers)
export const checkSummary = check => check.error ? { error: check.error }
  : { checked: check.checked, issues: Object.fromEntries(check.issues), times: check.times };

// What the day's message would say about v.sync.si, without posting anything
export async function previewCheck(day) {
  const list = presentationsOn(day.id);
  return { day: day.label, presentations: list.length, ...checkSummary(await checkDay(day, list)) };
}

// ---- the daily job ----
const minutes = hm => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));
const failedAt = new Map();   // round id → time of the last failed send
const busy = new Set();

// Always the real time: a simulated time (staging ?time=) never posts to Discord
async function tick(roundId) {
  const now = realNow(), today = now.slice(0, 10), late = minutes(now.slice(11)) - minutes(sendTime());
  if (late < 0 || late > WINDOW_MIN || getSetting('discord_last_sent') === today) return;
  const url = webhookUrl();
  if (!url || Date.now() - (failedAt.get(roundId) || 0) < RETRY_MS) return;
  const days = daysWithDates(today).filter(d => d.iso === today);
  const list = days.flatMap(d => presentationsOn(d.id));
  if (!list.length) { setSetting('discord_last_sent', today); return; }   // nothing today: post nothing
  try {
    for (const d of days) if (presentationsOn(d.id).length) await sendDay(d, { url });
    setSetting('discord_last_sent', today);
    failedAt.delete(roundId);
    console.log(`Discord: poslane predstavitve za ${today} (runda ${roundId})`);
  } catch (e) {
    failedAt.set(roundId, Date.now());
    console.error(`Discord: pošiljanje ni uspelo (runda ${roundId}): ${e.message}`);
  }
}

export function startDiscordScheduler(everyMs = 30000) {
  const run = () => {
    for (const r of listRounds()) {
      if (busy.has(r.id)) continue;
      busy.add(r.id);
      inRound(r.id, () => tick(r.id)).catch(e => console.error('Discord:', e.message)).finally(() => busy.delete(r.id));
    }
  };
  setInterval(run, everyMs).unref();
  setTimeout(run, 2000).unref();
}
