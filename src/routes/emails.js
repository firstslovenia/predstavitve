// Emaili: e-mail templates (three kinds), each filled in per teacher with the table of Urnik profesorja / Opravičevanje,
// copied from the page or downloaded as Thunderbird drafts (.eml files in a .zip, or one .mbox)
import { randomUUID } from 'node:crypto';
import { crc32 } from 'node:zlib';
import { FileResponse, HttpError, route, text } from '../http.js';
import { contentLang, inContentLang, one, q } from '../store.js';
import { T } from '../i18n.js';
import { slug, stamp } from '../config.js';
import { currentRound } from '../rounds.js';
import { excuses, teacherSchedule } from './reports.js';
import { htmlToText, sanitizeHtml } from '../sanitize.js';
import { shortDate } from '../days.js';

const INTRO = 'S septembrom so se ponovno začele priprave na tekmovanje FIRST Tech Challenge, sedaj pa bi radi v ekipo povabili nove člane.';
const LENGTH = 'in bi trajale 10–15 min, skupaj z vprašanji in demonstracijo robota pa po dosedanjih izkušnjah okoli 20 min.';
const RETURN = 'Večina predstavitev se bo izvajala ob začetku ure, dijaki pa se bodo po koncu predstavitve vrnili k pouku (če bo do konca ure ostalo še kaj časa).';

// kind → label, checklist category (its ticks), whose table, default subject / body.
// Placeholders: {profesor} (the recipient), {od} / {do} (first / last presentation day), {tabela} (the table).
export const KINDS = {
  predstavitev: {
    label: 'Prošnja za predstavitev pri uri', check: 'predstavitve', page: 'Urnik profesorja',
    hint: 'Profesorjem, pri katerih urah bodo predstavitve. Tabela je ista kot na strani Urnik profesorja.',
    subject: 'Predstavitev FIRST Tech Challenge med vašimi urami',
    body: `Spoštovani!

${INTRO} Na vas se obračam, ker bi nekateri člani ekipe med vašimi urami radi izvedli predstavitev dejavnosti in povabili dijake 1. in 2. letnika k sodelovanju na tekmovanju. Predstavitve bi predvidoma potekale med {od} in {do} ${LENGTH}

Predstavitve med vašimi urami:
{tabela}

Vljudno vas prosim, da mi termin potrdite z odgovorom na to sporočilo. Če potrditve ne prejmem, bodo dijaki na začetku ure vseeno stopili do vas in se z vami dogovorili.

Lep pozdrav`,
  },
  razrednik: {
    label: 'Prošnja razredniku za opravičilo', check: 'razredniki', page: 'Opravičevanje (Razrednik)',
    hint: 'Razrednikom dijakov, ki predstavljajo. Tabela je ista kot na strani Opravičevanje (Who? = Razrednik).',
    subject: 'Prošnja za opravičilo odsotnosti dijakov – predstavitve FIRST Tech Challenge',
    body: `Spoštovani!

${INTRO} Na vas se obračam s prošnjo, da opravičite odsotnost od vaših ur dijakom, navedenim v spodnji tabeli. V ločenem sporočilu bo prošnja poslana tudi profesorjem, ki dijake poučujejo posamezno uro. Predstavitve bi predvidoma potekale med {od} in {do} (v tem in naslednjem tednu) ${LENGTH} ${RETURN}

{tabela}

Lep pozdrav`,
  },
  profesor: {
    label: 'Prošnja profesorju, ki dijaka uči, za opravičilo', check: 'ure', page: 'Opravičevanje (Profesor)',
    hint: 'Profesorjem, pri katerih imajo dijaki uro, ko predstavljajo. Tabela je ista kot na strani Opravičevanje (Who? = Profesor).',
    subject: 'Prošnja za opravičilo odsotnosti dijakov pri vaši uri – predstavitve FIRST Tech Challenge',
    body: `Spoštovani!

${INTRO} Na vas se obračam s prošnjo, da opravičite odsotnost dijakom, navedenim v spodnji tabeli, ki bodo v tem času namesto pouka pri vas izvajali predstavitve v drugih razredih. Prošnja je bila poslana tudi njihovim razrednikom. Predstavitve bi predvidoma potekale med {od} in {do} (v tem in naslednjem tednu) ${LENGTH} ${RETURN}

Dijaki, ki bi manjkali pri vaših urah:
{tabela}

Lep pozdrav`,
  },
};
// The default subject / body when the round's content language (Nastavitve → Runde in baza) is English. The placeholders
// stay the same ({profesor}, {od}, {do}, {tabela}).
const EN_INTRO = 'In September we started preparing for the FIRST Tech Challenge competition again, and now we would like to invite new members to the team.';
const EN_LENGTH = 'and would take 10–15 min, or about 20 min with questions and a robot demonstration, from our experience so far.';
const EN_RETURN = 'Most presentations will take place at the start of the lesson, and the students will return to their lessons after the presentation (if there is any time left before the end of the lesson).';
const EN_DEFAULTS = {
  predstavitev: {
    subject: 'FIRST Tech Challenge presentation during your lessons',
    body: `Dear {profesor},

${EN_INTRO} I am writing to you because some team members would like to present the activity during your lessons and invite 1st and 2nd year students to take part in the competition. The presentations would take place between {od} and {do} ${EN_LENGTH}

Presentations during your lessons:
{tabela}

Kindly confirm the time by replying to this message. If I don't receive a confirmation, the students will still come to you at the start of the lesson and agree on it with you.

Kind regards`,
  },
  razrednik: {
    subject: 'Request to excuse students\' absence – FIRST Tech Challenge presentations',
    body: `Dear {profesor},

${EN_INTRO} I am writing to ask you to excuse the absence of the students listed in the table below. A separate request will also be sent to the teachers who teach them in each lesson. The presentations would take place between {od} and {do} (this week and next week) ${EN_LENGTH} ${EN_RETURN}

{tabela}

Kind regards`,
  },
  profesor: {
    subject: 'Request to excuse students\' absence from your lesson – FIRST Tech Challenge presentations',
    body: `Dear {profesor},

${EN_INTRO} I am writing to ask you to excuse the absence of the students listed in the table below, who will be giving presentations in other classes instead of attending your lesson. The request has also been sent to their homeroom teachers. The presentations would take place between {od} and {do} (this week and next week) ${EN_LENGTH} ${EN_RETURN}

Students who would miss your lessons:
{tabela}

Kind regards`,
  },
};
const defaults = kind => (contentLang() === 'en' ? EN_DEFAULTS[kind] : KINDS[kind]);
const kindOf = k => { if (!(k in KINDS)) throw new HttpError(400, T('Neznana vrsta emaila: {kind}', { kind: k })); return k; };

function template(kind) {
  const row = one('SELECT subject, body FROM email_template WHERE kind = $1', [kind]);
  const d = KINDS[kind], def = defaults(kind);
  return { kind, label: T(d.label), hint: T(d.hint), page: T(d.page), subject: row?.subject ?? def.subject, body: row?.body ?? def.body,
    custom: !!row, default_subject: def.subject, default_body: def.body };
}

// {od} / {do}: the first and last day of the round (Nastavitve → Dnevi) as "2. 12." (English: "2 Dec")
function dateVars() {
  const days = q('SELECT label, date FROM day ORDER BY sort_order, id').map(d => (d.date ? shortDate(d.date, contentLang()) : d.label));
  return { od: days[0] ?? '{od}', do: days.at(-1) ?? '{do}' };
}

// "3. (09:10–09:55)", as Kopiraj tabelo copies the Ura column
function periodText() {
  const times = new Map(q('SELECT period, start_time, end_time FROM period_time').map(t => [t.period, t]));
  return p => {
    if (p === null || p === undefined) return '';
    const t = times.get(p);
    return t?.start_time && t?.end_time ? `${p}. (${t.start_time}–${t.end_time})` : `${p}.`;
  };
}

// The table of one teacher, as on the page that holds it: { head: [...], rows: [[...]] }; the header in the round's content language
function table(kind, teacher, ura = periodText()) {
  if (kind === 'predstavitev')
    return { head: inContentLang(() => [T('Oddelek'), T('Dan'), T('Ura'), T('Predmet')]),
      rows: teacherSchedule(teacher).map(r => [r.code, r.day_label, ura(r.period), r.subject]) };
  return { head: inContentLang(() => [T('Ime Priimek'), T('Oddelek'), T('Dan'), T('Ura'), T('Predmet')]),
    rows: excuses(kind === 'razrednik' ? 'Razrednik' : 'Profesor', teacher).map(r => [r.name, r.student_class, r.day_label, ura(r.period), r.subject_at_hour]) };
}

// Every teacher with a non-empty table of this kind: [{ teacher, email, rows, checked }]
function recipients(kind) {
  const col = { predstavitev: 'SELECT DISTINCT teacher AS t FROM v_class', razrednik: 'SELECT DISTINCT razrednik AS t FROM v_presenter', profesor: 'SELECT DISTINCT profesor AS t FROM v_presenter' }[kind];
  const checked = new Set(q('SELECT teacher FROM teacher_check WHERE category = $1', [KINDS[kind].check]).map(r => r.teacher));
  const ura = periodText();
  return q(`SELECT x.t AS teacher, t.email FROM (${col}) x JOIN teacher t ON t.name = x.t ORDER BY x.t`)
    .map(r => ({ ...r, rows: table(kind, r.teacher, ura).rows.length, checked: checked.has(r.teacher) }))
    .filter(r => r.rows > 0)
    .sort((a, b) => a.teacher.localeCompare(b.teacher, 'sl'));
}

// ---- filling a template ----
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// Bare table like Kopiraj tabelo (1px black borders, bold header): pastes / shows the same in Gmail and Thunderbird
function tableHtml({ head, rows }) {
  const td = 'border:1px solid #000000;padding:2px 6px;vertical-align:top;text-align:left;';
  return '<table cellspacing="0" cellpadding="0" style="border-collapse:collapse;border:none;"><tbody>'
    + [head, ...rows].map((r, i) => '<tr>' + r.map(v => `<td style="${td}${i ? '' : 'font-weight:bold;'}">${esc(v)}</td>`).join('') + '</tr>').join('')
    + '</tbody></table>';
}
const tableText = ({ head, rows }) => [head, ...rows].map(r => r.map(v => String(v ?? '').replace(/\t/g, ' ')).join('\t')).join('\n');

// ---- signature (Nastavitve → Email podpis): HTML or plain text, stored as written in setting.email_signature ----
const SIGNATURE_MAX = 500_000;   // characters (a small embedded logo fits)
const signatureSource = () => one("SELECT value FROM setting WHERE key = 'email_signature'")?.value ?? '';
// The cleaned signature: { source, html, text, removed } — html is always sanitized, whoever wrote the source
function signature(source = signatureSource()) {
  const { html, removed } = sanitizeHtml(source);
  return { source, html, text: htmlToText(html), removed };
}

// → { subject, html, text }. Each line of the body is a <div> (Gmail's / Thunderbird's own format); {tabela} anywhere
// in a line is the table (appended at the end when the body has none). The signature goes on the line after the body.
export function fill(tpl, teacher, tbl, vars = dateVars(), sig = signature()) {
  const values = { ...vars, profesor: teacher };
  const put = s => s.replace(/\{(profesor|od|do)\}/g, (_, k) => values[k]);
  let body = tpl.body.replace(/\r\n?/g, '\n');
  if (!body.includes('{tabela}')) body = body.replace(/\s*$/, '\n\n{tabela}');
  const html = body.split('\n').map(line => {
    const parts = put(line).split('{tabela}');
    return parts.map((p, i) => (i ? tableHtml(tbl) : '') + (p.trim() || parts.length === 1 ? `<div>${esc(p) || '<br>'}</div>` : '')).join('');
  }).join('');
  const text = put(body).replaceAll('{tabela}', tableText(tbl)).replace(/\s+$/, '');
  return { subject: put(tpl.subject).replace(/\s+/g, ' ').trim(),
    html: `<div>${html}${sig.html ? `<div class="signature">${sig.html}</div>` : ''}</div>`,
    text: sig.text ? `${text}\n${sig.text}` : text };
}

// ---- Thunderbird drafts ----
const b64 = s => Buffer.from(s, 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n');
const word = s => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`);   // RFC 2047
const address = (name, email) => (email ? `${/^[\w .-]*$/.test(name) ? `"${name}"` : word(name)} <${email}>` : null);
// A parsed "Ime Priimek <a@b.si>" / "a@b.si" sender
function sender(from) {
  if (!from) return null;
  const m = from.match(/^\s*(.*?)\s*<([^<>\s]+@[^<>\s]+)>\s*$/);
  return m ? address(m[1].replace(/^"|"$/g, '') || m[2], m[2]) : /^[^\s<>@]+@[^\s<>@]+$/.test(from.trim()) ? from.trim() : null;
}

// One draft as an RFC 5322 message (CRLF). X-Mozilla-Draft-Info makes Thunderbird open it in the editor from Osnutki
// (Drafts); X-Unsent does the same in Outlook / Apple Mail.
function eml(mail, to, from) {
  const boundary = `----=_predstavitve_${randomUUID()}`;
  const head = [
    'MIME-Version: 1.0',
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${randomUUID()}@predstavitve>`,
    from && `From: ${from}`,
    to && `To: ${to}`,
    `Subject: ${word(mail.subject)}`,
    'X-Unsent: 1',
    'X-Mozilla-Draft-Info: internal/draft; vcard=0; receipt=0; DSN=0; uuencode=0; attachmentreminder=0; deliveryformat=0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
  ].filter(Boolean);
  const part = (type, body) => [`--${boundary}`, `Content-Type: ${type}; charset=UTF-8`, 'Content-Transfer-Encoding: base64', '', b64(body.replace(/\r?\n/g, '\r\n'))].join('\r\n');
  const html = `<!DOCTYPE html><html><head><meta http-equiv="Content-Type" content="text/html; charset=UTF-8"></head><body>${mail.html}</body></html>`;
  return [...head, '', part('text/plain', mail.text), part('text/html', html), `--${boundary}--`, ''].join('\r\n');
}

// A .zip without compression (store), file names in UTF-8
function zip(files) {
  const local = [], central = [];
  let offset = 0;
  const dosTime = d => ((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1));
  const dosDate = d => (((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate());
  const now = new Date();
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8'), data = Buffer.from(f.data, 'utf8'), crc = crc32(data);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(0, 8);
    h.writeUInt16LE(dosTime(now), 10); h.writeUInt16LE(dosDate(now), 12); h.writeUInt32LE(crc, 14);
    h.writeUInt32LE(data.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(name.length, 26); h.writeUInt16LE(0, 28);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(0, 10);
    c.writeUInt16LE(dosTime(now), 12); c.writeUInt16LE(dosDate(now), 14); c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(data.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(offset, 42);
    local.push(h, name, data); central.push(c, name);
    offset += h.length + name.length + data.length;
  }
  const size = central.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(size, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...central, end]);
}

// One mbox file (all drafts; for ImportExportTools NG or the Local Folders directory)
const mbox = messages => Buffer.from(messages.map(m =>
  `From - ${new Date().toUTCString()}\n${m.replace(/\r\n/g, '\n').replace(/^From /gm, '>From ')}\n`).join(''), 'utf8');

const kindsParam = s => { const ks = (s || Object.keys(KINDS).join(',')).split(',').filter(Boolean).map(kindOf); if (!ks.length) throw new HttpError(400, T('Izberi vsaj eno vrsto emaila')); return ks; };
const fromSetting = () => one("SELECT value FROM setting WHERE key = 'email_from'")?.value ?? '';

// All drafts of the chosen kinds (open = skip teachers ticked in the Checklist): [{ kind, teacher, name, data }]
function drafts(kinds, onlyOpen) {
  const vars = dateVars(), ura = periodText(), from = sender(fromSetting()), sig = signature(), out = [];
  for (const kind of kinds) {
    const tpl = template(kind), n = Object.keys(KINDS).indexOf(kind) + 1;
    for (const r of recipients(kind)) {
      if (onlyOpen && r.checked) continue;
      const mail = fill(tpl, r.teacher, table(kind, r.teacher, ura), vars, sig);
      out.push({ kind, teacher: r.teacher, name: `${n}-${kind}/${r.teacher.replace(/[\\/:*?"<>|]/g, '_')}.eml`, data: eml(mail, address(r.teacher, r.email), from) });
    }
  }
  return out;
}

// ---- API ----
// { templates: [...], from, vars: { od, do }, recipients: { kind: [{ teacher, email, rows, checked }] } }
route('GET', '/api/emails', () => ({
  templates: Object.keys(KINDS).map(template),
  from: fromSetting(),
  signature: !!signature().html,
  vars: dateVars(),
  recipients: Object.fromEntries(Object.keys(KINDS).map(k => [k, recipients(k)])),
}));

route('PUT', '/api/emails/:kind', ({ kind }, body) => {
  const subject = text(body.subject), b = text(body.body);
  if (!subject || !b) throw new HttpError(400, T('Zadeva in besedilo ne smeta biti prazna'));
  q(`INSERT INTO email_template(kind, subject, body) VALUES ($1, $2, $3)
     ON CONFLICT(kind) DO UPDATE SET subject = excluded.subject, body = excluded.body`, [kindOf(kind), subject, b]);
  return template(kind);
});
// Ponastavi na privzeto
route('DELETE', '/api/emails/:kind', ({ kind }) => { q('DELETE FROM email_template WHERE kind = $1', [kindOf(kind)]); return template(kind); });

// Pošiljatelj (From) of the drafts, optional: "Ime Priimek <naslov@…>" or just the address
route('PUT', '/api/email-from', (_, body) => {
  const from = text(body.from);
  if (from && !sender(from)) throw new HttpError(400, T('Pošiljatelj: vpiši naslov, npr. Ime Priimek <ime.priimek@…>'));
  if (from) q("INSERT INTO setting(key, value) VALUES ('email_from', $1) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [from]);
  else q("DELETE FROM setting WHERE key = 'email_from'");
  return { from: from ?? '' };
});

// Email podpis (Nastavitve): { source, html, text, removed }. PUT saves the source (empty = no signature); preview
// cleans unsaved source. Only the sanitized html ever reaches a page or an e-mail.
const signatureInput = v => {
  const s = String(v ?? '').replace(/\r\n?/g, '\n').trim();
  if (s.length > SIGNATURE_MAX) throw new HttpError(400, T('Podpis je predolg (največ {max} znakov; sliko raje vstavi kot povezavo https namesto vdelane)', { max: SIGNATURE_MAX }));
  return s;
};
route('GET', '/api/email-signature', () => signature());
route('POST', '/api/email-signature/preview', (_, body) => signature(signatureInput(body.source)));
route('PUT', '/api/email-signature', (_, body) => {
  const source = signatureInput(body.source);
  if (source) q("INSERT INTO setting(key, value) VALUES ('email_signature', $1) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [source]);
  else q("DELETE FROM setting WHERE key = 'email_signature'");
  return signature(source);
});

// One teacher's e-mail with the given (possibly unsaved) subject / body: { to, subject, html, text, rows }
route('POST', '/api/emails/render', (_, body) => {
  const kind = kindOf(body.kind), teacher = text(body.teacher);
  const t = teacher && one('SELECT name, email FROM teacher WHERE name = $1', [teacher]);
  if (!t) throw new HttpError(400, T('Izberi profesorja'));
  const saved = template(kind), tbl = table(kind, t.name);
  const mail = fill({ subject: body.subject ?? saved.subject, body: body.body ?? saved.body }, t.name, tbl);
  return { to: t.email ?? '', ...mail, rows: tbl.rows.length };
});

// Download: format = zip (one .eml per teacher and kind, in a folder per kind) | mbox; kinds = a,b; open = 1 skips ticked
route('GET', '/api/emails/export', (_, __, query) => {
  const list = drafts(kindsParam(query.get('kinds')), query.get('open') === '1');
  if (!list.length) throw new HttpError(400, T('Ni emailov za izvoz (ni profesorjev s tabelo ali pa so vsi odkljukani).'));
  const base = `emaili-${slug(currentRound().name)}-${stamp()}`;
  return query.get('format') === 'mbox'
    ? new FileResponse(mbox(list.map(d => d.data)), `${base}.mbox`)
    : new FileResponse(zip(list), `${base}.zip`);
});

// One teacher's draft as .eml
route('GET', '/api/emails/eml', (_, __, query) => {
  const kind = kindOf(query.get('kind')), d = drafts([kind], false).find(x => x.teacher === query.get('teacher'));
  if (!d) throw new HttpError(404, T('Ta profesor nima tabele za ta email'));
  return new FileResponse(Buffer.from(d.data, 'utf8'), `email-${kind}-${slug(d.teacher)}.eml`);
});
