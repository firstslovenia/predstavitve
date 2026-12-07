// Discord: every morning (Nastavitve → Discord, default 07:00 server time) each round posts that day's presentations
// and their presenters to a Discord webhook. Unconfirmed presentations (stanje not potrjeno / opravljeno) are listed
// too, marked NEPOTRJENO. The webhook URL is Nastavitve's (setting.discord_webhook, per round), else the
// DISCORD_WEBHOOK_URL environment variable. On staging (STAGING=1) only the environment variable counts: a production
// database imported there keeps its webhook, but staging never posts to it; staging messages are marked [STAGING].
// Nothing is posted on a day without presentations.
// Before posting, the day's slots are checked against v.sync.si (src/timetablecheck.js): mismatches (cancelled lesson,
// other room / subject / teacher, other bell times) are listed in the message, a failed check is only a note.
// Comments of the chosen slots are shown in the message. A comment starting with '!' is also posted on its own 10 minutes
// before the presentation starts (once: discord_alert keeps what was sent; always by the real time, like the daily job).
import { STAGING, localNow, realNow } from './config.js';
import { HttpError, hhmm } from './http.js';
import { inRound, listRounds } from './rounds.js';
import { inContentLang, one, q } from './store.js';
import { P, T } from './i18n.js';
import { checkDay } from './timetablecheck.js';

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
  if (s && !WEBHOOK_RE.test(s)) throw new HttpError(400, T('To ni Discord webhook URL (https://discord.com/api/webhooks/…)'));
  return s || null;
}
// The URL is a secret (anyone with it can post to the channel): pages only see the webhook id and the token's end
const hint = url => { const m = url && url.match(WEBHOOK_RE); return m ? `…/webhooks/${m[1]}/…${m[2].slice(-4)}` : null; };

// Where the webhook posts, for Nastavitve (instead of the secret URL). Discord's GET on the webhook URL gives its name and
// the server / channel ids, not their names: a webhook can't read those (that needs a bot). The server's name comes from
// its public widget when the server has it enabled (Server Settings → Widget); channel follower webhooks also carry
// source_guild / source_channel names. The answer is cached per URL (10 min, an error 1 min).
const INFO_TTL = 10 * 60 * 1000, INFO_ERR_TTL = 60 * 1000;
const infoCache = new Map();
async function getJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'predstavitve-discord' }, signal: AbortSignal.timeout(8000) });
  return { status: res.status, data: res.ok ? await res.json() : null };
}
async function fetchInfo(url) {
  const { status, data: w } = await getJson(url);
  if (!w) throw new Error(T('Discord je vrnil {status}', { status }) + (status === 401 || status === 404 ? T(' (webhook ne obstaja več ali URL ni pravi)') : ''));
  const info = {
    name: w.name || null,
    guild_id: w.guild_id || null,
    guild_name: w.source_guild?.name || null,
    channel_id: w.channel_id || null,
    channel_name: w.source_channel?.name || null,
  };
  if (info.guild_id && !info.guild_name) {   // widget.json: 403 when the server has the widget off
    const g = await getJson(`https://discord.com/api/v10/guilds/${info.guild_id}/widget.json`).catch(() => ({}));
    info.guild_name = g.data?.name || null;
  }
  info.channel_url = info.guild_id && info.channel_id ? `https://discord.com/channels/${info.guild_id}/${info.channel_id}` : null;
  return info;
}
export async function webhookInfo(url = webhookUrl()) {
  if (!url) return { set: false };
  const hit = infoCache.get(url);
  if (hit && Date.now() < hit.until) return hit.info;
  let info, ttl = INFO_TTL;
  try { info = { set: true, ...(await fetchInfo(url)) }; }
  catch (e) { info = { set: true, error: e.name === 'TimeoutError' ? T('Discord se ni odzval') : e.message }; ttl = INFO_ERR_TTL; }
  infoCache.set(url, { info, until: Date.now() + ttl });
  return info;
}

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
    if (url && STAGING) throw new HttpError(400, T('Na stagingu se webhook nastavi samo s spremenljivko DISCORD_WEBHOOK_URL (Portainer → stack)'));
    setSetting('discord_webhook', url);
    infoCache.clear();
  }
  if ('time' in body) setSetting('discord_time', hhmm('Čas pošiljanja')(body.time));
  return discordConfig();
}

// The round's days with their dates (iso = date, kept for the pages)
export const daysWithDates = () => q('SELECT id, label, date FROM day ORDER BY sort_order, id').map(d => ({ ...d, iso: d.date }));

// Presentations whose chosen slot is on the given day, with presenters
export function presentationsOn(dayId) {
  const times = new Map(q('SELECT period, start_time, end_time FROM period_time').map(t => [t.period, t]));
  const classes = q(`SELECT v.code, v.day_label, v.period, v.room, v.subject, v.teacher, v.comment, v.stanje, v.status,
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

// '!' at the start of a comment: posted to Discord 10 minutes before the presentation. Shown without the '!'.
export const isAlert = comment => /^\s*!/.test(comment || '');
export const commentText = comment => String(comment ?? '').trim().replace(/^!\s*/, '');

// ---- the message ----
const esc = s => String(s ?? '').replace(/([\\*_~`|>[\]])/g, '\\$1').replace(/@/g, '@\u200b');
const GREEN = 0x2ecc71, ORANGE = 0xe67e22, RED = 0xe74c3c;

function presenterLine(p) {
  const who = `${esc(p.name)}${p.student_class ? ` (${esc(p.student_class)})` : ''}`;
  const state = p.subject_at_hour === '/' ? T('✅ prosta ura')
    : p.opravicilo === 1 ? T('✅ opravičen')
    : p.jaka === 1 ? T('🟡 verjetno lahko, še brez opravičila')
    : p.jaka === 0 ? T('🔴 profesor ni obveščen')
    : T('❔ ni podatka');
  const lesson = p.subject_at_hour && p.subject_at_hour !== '/' ? T(' · ima {subject}', { subject: esc(p.subject_at_hour) }) : '';
  return `• ${who} — ${state}${lesson}`;
}

// checked: v.sync.si was read → the title says whether the slot matches it (🔴 + what changed, or ✅)
function embedOf(c, issues, checked) {
  const confirmed = c.confirmed || c.done;
  const t = c.time?.start_time && c.time?.end_time ? ` (${c.time.start_time}–${c.time.end_time})` : '';
  const where = [c.room && T('učilnica {room}', { room: esc(c.room) }), c.subject && esc(c.subject), c.teacher && T('pri {teacher}', { teacher: esc(c.teacher) })].filter(Boolean).join(' · ');
  const lines = [
    confirmed ? T('✅ Potrjeno') + (c.stanje ? ` · ${esc(c.stanje)}` : '')
      : T('⚠️ **NEPOTRJENO**') + (c.stanje ? T(' · stanje: {stanje}', { stanje: esc(c.stanje) }) : T(' · brez stanja')),
    where && `📍 ${where}`,
    c.comment && commentText(c.comment) && `${isAlert(c.comment) ? '❗' : '💬'} ${esc(commentText(c.comment))}`,
    '',
    c.presenters.length ? T('👥 **Predvideni dijaki ({n})**', { n: c.presenters.length }) : T('👥 Ni predvidenih dijakov'),
    ...c.presenters.map(presenterLine),
    c.presenters.length ? T('Status: {status}', { status: esc(T(c.status)) }) : null,
    ...(issues?.length ? ['', T('🔎 **Ne ujema se z v.sync.si**'), ...issues.map(i => `• ${esc(i)}`)] : []),
  ].filter(l => l !== null && l !== false && l !== undefined);
  return {
    title: (`${confirmed ? '' : '⚠️ '}${T('{period}. ura', { period: c.period })}${t} · ${c.code}${confirmed ? '' : T(' — nepotrjeno')}` +
      (issues?.length ? ` · 🔴 ${issues.join('; ')}` : checked ? T(' · ✅ ujema se z v.sync.si') : '')).slice(0, 256),
    description: lines.join('\n').slice(0, 4000),
    color: issues?.length ? RED : confirmed ? GREEN : ORANGE,   // red: doesn't match v.sync.si
  };
}

// Discord limits: 10 embeds and ~6000 characters per message → [{ content, embeds }]
// check = checkDay()'s result (or undefined: no v.sync.si line)
function checkLines(check) {
  if (!check) return [];
  if (check.error) return [T('🔎 v.sync.si: preverjanje ni uspelo ({error})', { error: esc(check.error) })];
  const n = check.issues.size;
  return [
    n ? P(n, '🔎 v.sync.si: **{n} predstavitev se ne ujema** z urnikom ⚠️|🔎 v.sync.si: **{n} predstavitvi se ne ujemata** z urnikom ⚠️|🔎 v.sync.si: **{n} predstavitve se ne ujemajo** z urnikom ⚠️|🔎 v.sync.si: **{n} predstavitev se ne ujema** z urnikom ⚠️')
      : T('🔎 v.sync.si: vse ure se ujemajo z urnikom ✅'),
    ...(check.times.length ? [T('⏰ Časi ur na v.sync.si so drugačni kot v Nastavitvah:'), ...check.times.map(t => `• ${esc(t)}`)] : []),
  ];
}

export function buildMessages(dayLabel, list, { test = false, check } = {}) {
  const unconfirmed = list.filter(c => !(c.confirmed || c.done)).length;
  const head = `${STAGING ? '🚧 **[STAGING]** ' : ''}${test ? T('🧪 *Testno sporočilo*') + '\n' : ''}` + T('📅 **Predstavitve — {day}**', { day: esc(dayLabel) });
  if (!list.length) return [{ content: `${head}\n` + T('Ta dan ni načrtovanih predstavitev.'), embeds: [] }];
  const summary = P(list.length, '{n} predstavitev|{n} predstavitvi|{n} predstavitve|{n} predstavitev') +
    (unconfirmed ? P(unconfirmed, ', od tega **{n} nepotrjena** ⚠️|, od tega **{n} nepotrjeni** ⚠️|, od tega **{n} nepotrjene** ⚠️|, od tega **{n} nepotrjenih** ⚠️') : T(', vse potrjene ✅'));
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
    throw new Error(T('Discord je vrnil {status}', { status: res.status }) + (res.status === 401 || res.status === 404 ? T(' (webhook ne obstaja več ali URL ni pravi)') : '') + (body ? ': ' + body.slice(0, 200) : ''));
  }
}

// Post the presentations of a day of the current round; returns { day, presentations, unconfirmed, messages }
export async function sendDay(day, { test = false, url = webhookUrl() } = {}) {
  if (!url) throw new HttpError(400, T('Discord webhook ni nastavljen (Nastavitve → Discord ali DISCORD_WEBHOOK_URL)'));
  const list = presentationsOn(day.id);
  // the message is written in the round's content language (Nastavitve → Runde in baza)
  const check = await inContentLang(() => checkDay(day, list));
  const messages = inContentLang(() => buildMessages(day.label, list, { test, check }));
  try { for (const m of messages) await post(url, m); }
  catch (e) { throw new HttpError(502, e.name === 'TimeoutError' ? T('Discord se ni odzval') : e.message); }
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

// ---- '!' comments: an alert 10 minutes before the presentation ----
export const ALERT_BEFORE = 10;
// "YYYY-MM-DDTHH:MM" ↔ minutes since the epoch (computed as UTC, so no time-zone or DST shifts)
const toMin = s => Date.parse(s + ':00Z') / 60000;
const fromMin = m => new Date(m * 60000).toISOString().slice(0, 16);

// Every '!' comment of a chosen slot on a dated day, with when its alert goes out (at), whether that is now
// (at ≤ now < start: due) and when it was sent. now = "YYYY-MM-DDTHH:MM" (the simulated time on staging pages).
export function alertList(now = localNow()) {
  const n = toMin(now), sent = new Map(q('SELECT key, sent_at FROM discord_alert').map(r => [r.key, r.sent_at]));
  const out = [];
  for (const d of daysWithDates()) {
    if (!d.iso) continue;
    for (const c of presentationsOn(d.id)) {
      if (!isAlert(c.comment) || !c.time?.start_time) continue;
      const start = toMin(`${d.iso}T${c.time.start_time}`), at = start - ALERT_BEFORE;
      const key = [c.code, d.iso, c.period, c.comment.trim()].join('|');
      out.push({ ...c, key, date: d.iso, at: fromMin(at), starts_in: start - n, due: at <= n && n < start, sent_at: sent.get(key) || null });
    }
  }
  return out.sort((a, b) => a.at.localeCompare(b.at) || a.code.localeCompare(b.code));
}

export function alertMessage(a, { test = false } = {}) {
  const t = a.time?.end_time ? `${a.time.start_time}–${a.time.end_time}` : a.time.start_time;
  const when = a.starts_in > 0 ? T('Čez {n} min', { n: a.starts_in }) : a.starts_in === 0 ? T('Zdaj') : T('Pred {n} min', { n: -a.starts_in });
  return {
    content: [`${STAGING ? '🚧 **[STAGING]** ' : ''}${test ? T('🧪 *Testno opozorilo*') : ''}`.trim() || null,
      `❗ **${when}: ${esc(a.code)}, ${esc(a.day_label)}, ${T('{period}. ura', { period: a.period })} (${t})**`,
      `❗ ${esc(commentText(a.comment))}`].filter(Boolean).join('\n').slice(0, 2000),
    embeds: [embedOf(a)],
  };
}

// Post one alert now, marked as a test (the Nastavitve button); nothing is recorded
export async function sendAlertTest(a, url = webhookUrl()) {
  if (!url) throw new HttpError(400, T('Discord webhook ni nastavljen (Nastavitve → Discord ali DISCORD_WEBHOOK_URL)'));
  try { await post(url, inContentLang(() => alertMessage(a, { test: true }))); }
  catch (e) { throw new HttpError(502, e.name === 'TimeoutError' ? T('Discord se ni odzval') : e.message); }
}

const alertFailedAt = new Map();   // round id → time of the last failed alert
async function alertTick(roundId) {
  const url = webhookUrl();
  if (!url || Date.now() - (alertFailedAt.get(roundId) || 0) < 60000) return;
  for (const a of alertList(realNow())) {
    if (!a.due || a.sent_at) continue;
    try {
      await post(url, inContentLang(() => alertMessage(a)));
      q('INSERT INTO discord_alert(key, sent_at) VALUES ($1, $2) ON CONFLICT DO NOTHING', [a.key, realNow()]);
      console.log(`Discord: opozorilo ${a.code} ${a.date} ${a.period}. ura (runda ${roundId})`);
    } catch (e) {
      alertFailedAt.set(roundId, Date.now());
      console.error(`Discord: opozorilo ni uspelo (runda ${roundId}): ${e.message}`);
      return;
    }
  }
}

// ---- the daily job ----
const minutes = hm => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));
const failedAt = new Map();   // round id → time of the last failed send
const busy = new Set();

// Always the real time: a simulated time (staging ?time=) never posts to Discord
async function tick(roundId) {
  await alertTick(roundId).catch(e => console.error('Discord:', e.message));
  await dailyTick(roundId);
}
async function dailyTick(roundId) {
  const now = realNow(), today = now.slice(0, 10), late = minutes(now.slice(11)) - minutes(sendTime());
  if (late < 0 || late > WINDOW_MIN || getSetting('discord_last_sent') === today) return;
  const url = webhookUrl();
  if (!url || Date.now() - (failedAt.get(roundId) || 0) < RETRY_MS) return;
  const days = daysWithDates().filter(d => d.iso === today);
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
