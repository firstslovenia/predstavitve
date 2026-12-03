# Predstavitve po razredih

Planning the class presentations: which class presents when, who presents, who still needs an excuse.
It started as the spreadsheet "Predstavitve po razredih 2026 - december.xlsx".

Node (plain `http`) + SQLite (`node:sqlite`, built into Node 22.13+) + vanilla JS ES modules with plain HTML tables.
No npm dependencies, no build step.

## Run

`npm start`, then open http://localhost:3000.

- Data lives in `data/`: one SQLite file per round (`predstavitve.db`, `runda-N.db`), `rounds.json`, and `backups/`.
  `DB_PATH=/path/to/file.db npm start` puts the first round (and the rest) elsewhere.
- A new database is created from `db/schema.sql`, plus `db/seed.sql` if it exists. `db/seed.sql` holds the school's data
  from the spreadsheet (teachers, classes, slots) and is **not in git**. Without it the app starts empty: add data in
  Nastavitve or import a `.db` file. `npm run db:reset` deletes the first round's database so it is created again.
- **Tema** (header): Samodejno follows the system's light / dark setting; Svetla / Temna override it, Aurora is a dark theme with violet / cyan gradients and glows (kept per browser).

## Docker / Portainer (HTTPS)

The stack is just the app. It joins the shared Docker network `proxy`, where the server's reverse proxy
(**Nginx Proxy Manager**, its own stack) serves it on `https://DOMAIN` with a Let's Encrypt certificate.
The app's port 3000 is not published.

1. **Cloudflare → DNS:** an `A` record `DOMAIN` → the server's IP, proxy status **DNS only** (grey cloud).
2. The network exists: `docker network create proxy` (once per server; the proxy stack uses it too).
3. **Portainer:** Stacks → Add stack → **Repository**
   - Repository URL `https://github.com/firstslovenia/predstavitve`, reference `refs/heads/release`, compose path `docker-compose.yml`
   - Deploy.
4. **Nginx Proxy Manager → Hosts → Proxy Hosts → Add:** domain `DOMAIN`, scheme `http`, forward host `predstavitve`,
   port `3000`; tab SSL: *Request a new certificate*, *Force SSL*, *HTTP/2*. Then open `https://DOMAIN`.
5. Update: stack → **Pull and redeploy** (`pull_policy: build` rebuilds from the latest code).

Volume `predstavitve-data` = databases + backups — keep it when redeploying.

**Staging:** `master` is staging, `release` is production. A second stack from `refs/heads/master` with compose path
`docker-compose.staging.yml` runs container `predstavitve-staging` with its own volume `predstavitve-staging-data`
(proxy host → `http://predstavitve-staging:3000`). Import a copy of a production `.db` there. Staging never uses the
Discord webhook stored in a database: it posts only to its own `DISCORD_WEBHOOK_URL` stack variable (e.g. a separate
test channel), and its messages are marked `[STAGING]`.
The header shows a red **STAGING** with the commit it runs from (linked to GitHub): the Docker build asks GitHub for
the head of `COMMIT_REF` (`master` on staging) and saves it as `commit.json` (Portainer's clone has no `.git`, the
host no git); locally it is read from `.git`, or set env `GIT_COMMIT`.
Staging sets `STAGING=1`, which allows a **simulated date / time**: open the page with `?time=2026-12-03T14:52`
(e.g. `https://STAGING_DOMAIN/?time=2026-12-03T14:52#minili` or `…/#minili?time=2026-12-03T14:52`). The tab remembers
it (sessionStorage) until "Nazaj na pravi čas" or an empty `time=`. Every API request from that page sends `X-Sim-Now` and
the server treats it as "now" (Minili termini and their badge, "danes" in Discord); an orange strip under the header
shows it, with a link back to the real time. Production ignores the parameter. The daily Discord message, backups and
other timestamps always use the real time. Locally: `STAGING=1 npm start`.
The image has no `db/seed.sql`, so the first start is empty: import a `.db` in Nastavitve. It runs as the `node` user and has a health check.
Locally there is no proxy: use `npm start`.

## Code

```
server.js              http server: static files from public/, /api/… in the request's round
src/config.js          paths (DB_PATH, data/, backups/), time helpers
src/db.js              schema, default stanja, migrations between versions, checking an imported .db
src/rounds.js          rounds: one database per round, the round of a request, create / rename / delete, export / import
src/http.js            routes, JSON / file responses, input converters, error messages
src/store.js           q() / tx() on the current round's database, settings
src/presenters.js      adding presenters, "manjkam" (put willing students on the presentations of their hour)
src/vsync.js           v.sync.si timetables (easistent-tt API), day labels → dates, teacher matching
src/sanitize.js        e-mail signature HTML cleaned to a safe subset (allowlist), HTML → plain text
src/razredniki.js      razredniki detected from RUR (v.sync.si, imported timetables) and classmates
src/discord.js         daily Discord message with the day's presentations (webhook, scheduler)
src/timetablecheck.js  the day's slots compared with v.sync.si for the Discord message (only reports)
src/routes/*.js        API: setup (meta, rounds, database, Nastavitve), classes, students, reports, checklist, emails
db/schema.sql          tables + views (the spreadsheet's formula sheets)
public/js/main.js      router, round switcher, theme
public/js/{dom,api,meta}.js   el() / controls, fetch + remembered values, shared page data and colours
public/js/pages/*.js   one module per page
```

## Pages

| Page | Spreadsheet sheet | Data |
|---|---|---|
| Termini | Profesorji(editstanje) | `class`, `slot_option`; Stanje cell in the stanje's colour, Izbrana opcija blue (primarna) / orange (alternativa) / red (rabimo najdit alternativo), chosen option bold when the stanje is potrjeno |
| Minili termini | — | `GET /api/passed`, `GET /api/current`, `POST /api/classes/:code/done` |
| Predstavitve | Predstavitve(editdijaki) | `presenter`, views `v_presenter`, `v_class` (counts, status) |
| Urnik | Urnik | `GET /api/schedule` — hours with 2+ presentations are blue (⚠ N hkrati) |
| Kdo lahko manjka | — | `GET /api/willing` — students per hour with "manjkam" (stronger colour = more); clicking an hour lists them (class, lesson, presentations they already have; a name opens their timetable on Dijaki) |
| Urnik dijaka | UrnikDijaka | `GET /api/student-schedule` |
| Opravičevanje | UrnikOpravičevanje | `GET /api/excuses` |
| Urnik profesorja | UrnikProfesorja | `GET /api/teacher-schedule` |
| Manjkajoča opravičila | ProfesorjiZaTepst | `GET /api/missing-excuses?by=profesor\|razrednik` — students with Jaka = 1 but no excuse, grouped by the lesson's teacher or (Po: Razrednikih) by razrednik, with the lesson and its teacher; a name opens Opravičevanje |
| Checklist | — | `GET /api/checklist`, `PUT /api/checklist/:category/:teacher`, `DELETE /api/checklist/:category`; ticks in `teacher_check` |
| Emaili | — | `GET /api/emails`, `PUT` / `DELETE /api/emails/:kind`, `POST /api/emails/render`, `GET /api/emails/export`, `GET /api/emails/eml`, `PUT /api/email-from`, `GET` / `PUT /api/email-signature`, `POST /api/email-signature/preview`; templates in `email_template` |
| Dijaki | — | `student`, `student_lesson` (each student's timetable) |
| Nastavitve | Profesorji, Urnik header, Stanje list | rounds, database file, `setting` (incl. Discord), `period_time`, `class`, `teacher`, `day`, `stanje` |

**Opravičevanje** and **Urnik profesorja**: ✕ at the end of a row hides it from view only, to copy the table without
some rows (nothing is saved; the rows come back with **Prikaži skrite vrstice**, a reload or another choice above).
Both tables show only the columns needed to write the e-mail (Opravičevanje: Ime Priimek, Oddelek, Dan, Ura, Predmet;
Urnik profesorja: Oddelek, Dan, Ura, Predmet). The rest is still on the page: in Opravičevanje the priority is the row
colour and the presentation's class, number of presenters and the other teacher are in the row's tooltip; in Urnik
profesorja the status is the Oddelek cell's colour, and stanje / status / room are in its tooltip.

Copying works like Google Sheets. **Kopiraj tabelo** copies the header and the visible rows; a selection inside the table
+ Ctrl+C copies the cells it covers (the rows it touches × the columns from its leftmost to its rightmost cell; one cell
is copied as plain text). The clipboard gets a bare HTML table (1px black borders, bold header, no page colours) and the
same cells as tab-separated text, so it pastes cleanly into Gmail and other mail (no empty line above), Sheets, Excel and
Docs. The ✕ column is never copied, and the Ura column is copied as `3. (09:10–09:55)`. A selection that also covers
other page content is copied by the browser, without the ✕ column.

## Checklist (profesorji)

Three lists of teachers to write to, each teacher with a tick (e.g. "the e-mail is sent"). Only presentations with a chosen
slot (day + period) count:

- **Profesorji, pri katerih bodo predstavitve** (`predstavitve`): the teacher of the chosen slot (Termini). Link: Urnik profesorja.
- **Razredniki dijakov, ki predstavljajo** (`razredniki`): razredniki of the presenters. Link: Opravičevanje (Razrednik).
- **Profesorji, pri katerih imajo dijaki takrat uro** (`ure`): the teacher a presenter has a lesson with at the presentation's
  hour (Dijaki timetables). Link: Opravičevanje (Profesor).

Razredniki and lesson teachers follow Opravičevanje (Vsi = Da): a presenter with a free hour needs no excuse and a lesson that
is the presentation itself is skipped, so each teacher's link opens a non-empty table for the e-mail. Each row lists why
(class, day, period, subject, student). **Kopiraj imena** copies the names (unticked or all, one per line or comma-separated);
**Skrij odkljukane** hides ticked rows; **Ponastavi kljukice** unticks the whole category. Ticks are stored per round in
`teacher_check` (shared by all browsers; a new round starts empty; renaming / deleting a teacher carries over).

## Emaili

Templates for the three e-mails, filled in per teacher with the table the e-mail needs:

- **Prošnja za predstavitev pri uri** (`predstavitev`): teachers whose lesson a presentation is held in; the table of Urnik profesorja.
- **Prošnja razredniku za opravičilo** (`razrednik`): razredniki of the presenters; the table of Opravičevanje (Who? = Razrednik).
- **Prošnja profesorju, ki dijaka uči, za opravičilo** (`profesor`): the teacher a presenter has a lesson with at that hour;
  the table of Opravičevanje (Who? = Profesor).

Each template has a subject and a body (plain text, one paragraph per line) with placeholders `{profesor}` (the recipient),
`{od}` / `{do}` (the first / last day in Nastavitve → Dnevi, e.g. `2. 12.`) and `{tabela}` (the table; appended at the end
when missing). **Shrani predlogo** stores it per round in `email_template` (copied to a new round); **Ponastavi na
privzeto** deletes the row, so the built-in text (`src/routes/emails.js`) is used again. The preview shows one teacher's
e-mail with the unsaved text; **Kopiraj email** copies it as HTML (each line a `<div>`, the table as in Kopiraj tabelo) +
plain text, for Gmail. **Poslano (Checklist)** ticks the teacher in the matching Checklist category; the Checklist has an
**Email** link per teacher.

**Vsi emaili za Thunderbird** downloads one draft per teacher and kind with a non-empty table (optionally skipping teachers
ticked in the Checklist): a `.zip` with a folder per kind and one `.eml` per teacher, or one `.mbox`. The drafts are
`multipart/alternative` (text + HTML) with `X-Mozilla-Draft-Info` and `X-Unsent: 1`; To is the teacher's e-mail
(Nastavitve → Profesorji, empty when unknown) and From the optional **Pošiljatelj** (`setting.email_from`). In Thunderbird,
drag the `.eml` files into Osnutki (Drafts) and double-click one to edit and send it; the `.mbox` imports with
ImportExportTools NG. The zip is written without compression and without dependencies (`zlib.crc32`).

**Email podpis** (Nastavitve) is added to every e-mail of the page (preview, Kopiraj email, `.eml` / `.mbox`), on the line
after the body. It is plain text (each line kept) or HTML, stored as written in `setting.email_signature` (per round,
copied to a new round). A box under the field takes pasted formatted text (e.g. a signature copied from Gmail) as HTML.
Every use goes through `src/sanitize.js`: an allowlist of formatting / table tags and attributes, links only http(s) /
mailto / tel, images only http(s) / `data:image`, no scripts, styles, frames, forms, `on…` attributes or CSS `url()`;
unclosed tags are closed. Nastavitve lists what was removed. The text parts get a plain-text version of it. Previews of
e-mails are shown in a sandboxed iframe (no scripts, none of the page's styles), as a mail client shows them.

Teachers' e-mails are edited in Nastavitve → Profesorji, or pasted many at once (**Vnesi emaile več profesorjev naenkrat**,
`POST /api/teachers/emails`: one teacher per line, any format with the address in it; name word order, letter case and
šumniki don't matter).

## Discord

Every morning at **Čas pošiljanja** (Nastavitve → Discord, default 07:00 in the server's `TZ`) each round posts that day's
presentations to a Discord webhook: one embed per presentation (period and time, class, room, subject, teacher, stanje)
with its presenters (oddelek, whether they are excused / probably can / the teacher doesn't know, the lesson they miss)
and the status. A presentation whose stanje is not Potrjeno or Opravljeno is orange and marked **⚠️ NEPOTRJENO**.
"Today" is the day in Dnevi predstavitev whose label's date is today; nothing is posted on a day without presentations.
A server that starts up to 3 hours after the time still sends that morning's message; `setting.discord_last_sent` keeps
it from being sent twice, and a failed send is retried every 10 minutes within that window.

Before posting, the day's presentations are checked against v.sync.si (`src/timetablecheck.js`): for each planned slot
the class's lesson at that period on that day is compared with the slot's room, subject and teacher. The message says
whether everything matches and, in the presentation's embed title (then red, else "✅ ujema se z v.sync.si") and body, what changed: the lesson was cancelled (and
where the subject is that day now), no lesson at that hour, a planned free hour now has a lesson, another subject or
room, and **nadomeščanje** (another teacher than planned, or a lesson v.sync.si flags as a substitution). Bell times of
the day's periods that differ from Nastavitve are listed too. The check only reports: nothing in the database changes.
If v.sync.si can't be reached, the message is still sent with a note. **Preveri z v.sync.si** (`GET /api/discord/check?day_id=`)
shows the same check in Nastavitve without posting anything.

The webhook URL is `setting.discord_webhook` (per round, copied to a new round) or, when that is empty, the
`DISCORD_WEBHOOK_URL` environment variable (docker-compose passes it from a Portainer stack variable). On staging
(`STAGING=1`) only the environment variable is used (Nastavitve can't set one there, a stored one is ignored and can only
be removed), so an imported production database never posts to the real channel; staging messages say `[STAGING]`. Only
`https://discord.com/api/webhooks/…` URLs are accepted, and pages see just the end of it (`GET /api/discord`).
**Pošlji test zdaj** (`POST /api/discord/test`, `{ day_id, url }`) posts a chosen day right away, marked as a test; a URL
typed in the field is tried without saving it. `PUT /api/discord` saves `{ url, time }`.

## Rounds (runde)

Each round (e.g. December 2026, Marec 2027) is its own database. The header's **Runda** picks it (kept per browser) and
every request sends it as `X-Round`; without it the server uses the newest round.

- **Ustvari novo rundo** copies everything from Nastavitve of the current round (settings, period times, stanja, teachers with e-mails, e-mail templates,
  days, classes); classes start at the first stanje with no slots or presenters. "prenesi tudi dijake" also copies the
  students (name, oddelek, razrednik) without timetables.
- Deleting a round keeps its database in `data/backups/runda-…-izbrisana-*.db`.
- **Prenesi kopijo baze / Uvozi bazo** work on the current round. An imported file is checked (SQLite, integrity, tables of
  this app), migrated, and the current database is saved to `data/backups/` first. Each database knows its round
  (`round_info`): a file from another round, or an older one without that, needs a second confirmation.

## Nastavitve

- **Omejitve** — max periods per day (1–20), alternatives besides the primary option (0–10), presenters per class (1–20).
  A limit can't go below what is in use (the error says which class).
- **Časi ur** — start / end of every period. Defaults are the school's bell times (1. ura 07:30–08:15 … 14. ura 18:50–19:35);
  **Preberi čase z v.sync.si** reads them again. The times are shown under the period numbers in the timetables (Urnik,
  Urnik dijaka, Dijaki) and in the Ura column of Opravičevanje and Urnik profesorja.
- **Oddelki** — add / rename / delete (several at once), and a generator for letter + number + letter,
  e.g. `G, E, R` × `1-4` × `A-D` → G1A … R4D (existing ones skipped; the preview marks them green, new ones red).
- **Stanja** — colour (the Stanje cell on Termini), **Potrjeno** (chosen option bold), **Opravljeno** (set by the Opravljeno
  button). Defaults: dobil dovoljenje and opravili predstavitev are potrjeno, opravili predstavitev is opravljeno.

## Student timetables (Dijaki)

Every hour holds subject, teacher, **J** (Jaka: 1 = verjetno lahko, 0 = profesor ni obveščen), **opr.** (Opravičilo) and
**manjkam**, and shows that hour's presentations (▶ code = the student presents it, plain code = another presentation then).
`PATCH /api/students/:name/hours/:day/:period` changes any of these.

- **Import from v.sync.si** (one student or all): the class's lessons on our days replace the imported hours. Day labels
  like `SREDA 2. 12.` become dates in the right school week; substitutions count, cancelled lessons are free. Teachers are
  matched by first initial + surname; unknown ones are added under their short name (rename them in Nastavitve).
  After an import an empty hour is free (`/`).
- **Razrednik** is detected automatically: the teacher who holds the class's razredna ura (RUR) on v.sync.si (most often
  over the current week, the weeks around it and the weeks of our days, so a substitute is outvoted; cancelled RUR don't
  count). Adding a student with an empty Razrednik, changing their Oddelek and importing a timetable fill it — adding and
  changing the class use our own data first (classmates' razrednik when they all agree, then RUR in imported timetables)
  and ask v.sync.si only for an unknown class. A new class replaces the razrednik only when it was empty or the old
  class's razrednik. **Zaznaj razrednike** (`POST /api/students/razredniki`, `{ overwrite }`) fills every empty one,
  lists those that differ and offers to replace them; a razrednik typed by hand is otherwise never changed. A teacher
  missing from Profesorji is added under the API's short name. Under the Razrednik field, *RUR v urniku: X* shows who
  teaches RUR in the class's imported timetable when that is someone else (could be a substitute) — **uporabi** takes it.
- **Parallel groups** are peach until chosen — per hour: a group, `nič — prosto` (in none: a free hour, no excuse needed)
  or `— izberi skupino —` (not chosen; listed as `A / B` with no teacher). Any subject / teacher can be typed instead.
  Hours set by hand are kept on the next import; J, opr. and manjkam are kept on import and copy.
- **Opraviči ure predstavitev** sets Opravičilo = 1 in the hours of all the student's presentations.
  A free hour counts as Jaka = 1 and Opravičilo = 1.
- **manjkam** (pripravljen manjkati) puts the student on every presentation held in that hour (filling an empty presenter
  row first; full classes are reported); unticking takes them off. When a class moves to another hour (its chosen option
  changes, or the day / period of the chosen option), all its presenters are taken off and the students willing to miss
  the new hour are put on (the toast lists who was removed and added). Other edits put the willing students of the
  class's hour on that class only, so a presenter removed by hand is not put back.

## Termini: fill from the timetable

Choosing an option's day and hour fills Učilnica, Predmet to uro and Učitelj from the class's timetable on v.sync.si
(↻ reads it again). Parallel groups give e.g. `RAOSv / PRAPv` with no teacher; a free hour gives `/`.

**Vnesi razredne ure (RUR) z v.sync.si** (`POST /api/classes/import-rur`) looks up the razredna ura (subject `RUR`) of every
class on our days and writes each one into the class's first empty option (primarna, then alternative 1, 2 …), with room
and teacher. Filled options are never changed and a RUR already in an option is skipped, so it can be run again. The report
lists classes with no RUR on our days, RURs with no empty option left (raise Največ alternativ) or after the last period,
and v.sync.si classes missing from Oddelki. A cancelled RUR doesn't count; one split into groups gives `101 / 102` and no
teacher. The database is saved to `data/backups/…-pred-uvozom-rur-*.db` first.

## Minili termini

A presentation appears once its chosen slot has ended: the day label's date (year closest to today) plus the period's end
time, in the server's local time (`TZ`, Europe/Ljubljana in Docker). **✓ Opravljeno** sets the first stanje marked
Opravljeno. The nav shows how many still wait.

Above it, **Trenutno poteka** (`GET /api/current`) shows the presentation(s) running right now (period start ≤ now < end):
as big cards: room (largest), teacher and subject on top, presenters below; class, slot and stanje small. Periods without both times in Nastavitve are never shown as running.

## Database versions

`db/schema.sql` sets `PRAGMA user_version` (now 8). An older database is migrated when opened or imported: tables are
recreated from the schema, matching columns copied, then the data steps of the skipped versions run (`src/db.js`):
2 Jaka / Opravičilo move to the timetable hour · 3 per-hour group choice · 4 stanje colours · 5 stanje opravljeno, period
times · 6 round_info; "vse ure opravičene" becomes excused presentation hours · 7 checklist ticks (`teacher_check`) · 8 teacher e-mails, e-mail templates (`email_template`). A copy is saved to `data/backups/` first.

## Differences from the spreadsheet

- Presenters are picked from the Dijaki list; their Oddelek, Razrednik, Predmet to uro and Profesor come from the student's
  timetable at the presentation's hour (`v_presenter`).
- Presenters and alternatives per class are configurable (the sheet had 4 and 3), and every alternative works when chosen.
- Status: Ni problemov / Samo en predavatelj (, več mogoče) / Noben predavatelj ni zagotovo / Ni predavateljev
  (no "Lahko Jaka pride?").
- Teacher names must exist in the Profesorji list (enforced; duplicates are rejected).
