# CLAUDE.md

Webapp for planning the FIRST Slovenia class presentations (which class presents when, who presents, who still needs
an excuse). It replaced the spreadsheet "Predstavitve po razredih 2026 - december.xlsx". Live at https://urnik.firstslo.si.
README.md is kept short (what the app is, run, deploy, env variables). The detailed feature, page and API reference
is at the end of this file ("Feature reference"); read it before larger changes and keep it up to date.

## Working with the user
- The user writes Slovenian: answer in Slovenian. The UI text is Slovenian (with an English translation, see Languages);
  code, comments, commits and README are English.
- Commit / push only when asked. Commit footer: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Commit and push straight to `master` (staging), no feature branches. Production gets it through a pull request
  `master` → `release`; send the user its link.
- README.md stays short: user-facing basics only. Developer details (pages, API, internals) go in this file.
- Never commit databases (`data/`, `*.db`) or `db/seed.sql` (the school's real data). Don't put server IPs, passwords
  or personal data in the repo.
- The user's own dev server may be running on port 3000: test on another port (`PORT=3013 npm start`) and stop only
  the process you started (by its PID, never `pkill -f node`).

## Stack and rules
- Node 22.13+ (Docker: node:24-alpine), plain `node:http`, `node:sqlite`, vanilla JS ES modules, plain HTML tables.
- **No npm dependencies and no build step.** Keep it that way. The only devDependency is `playwright` (browser tests);
  the Docker image copies neither `test/` nor `node_modules/` and never runs `npm install`.
- `npm start` → http://localhost:3000. `npm run db:reset` deletes the first round's database.
- Run `npm test` after every change (and `npm run test:e2e` after UI changes); add tests for new features and bug fixes.
  Also check bigger changes against a copy of a real database (e.g. `DB_PATH=<scratch>/test.db PORT=3013 npm start`).
- Test UI/CSS changes in Firefox too, not only Chromium. If Firefox is missing, install it for Playwright
  (`npx playwright install firefox`) and check the change there as well (the GitHub Actions run does both).

## Tests
- `npm test` — API / unit tests with `node --test` (no dependencies), `test/*.test.js`. Each file starts the real
  `server.js` on a free port with an empty database in a temporary folder (`test/helpers.js`: `startServer()`,
  `api(method, path, body, { user, round, headers })`, `api.ok(…)` = must be 200, `seedRound()` = a week, 3 teachers,
  classes R1A / R1B / R2A, 3 students with razredniki). `ADMIN_USERS=admin`: user `admin` is an admin, `dijak` is not,
  `user: null` = no login. Tests run offline: never call routes that ask the real v.sync.si or Discord (give students a
  razrednik, type hours by hand); for v.sync.si routes start `startFakeVsync()` (a fake easistent-tt `/all?week=N`) and
  pass its URL as `EATT_URL` (see `vsync-import.test.js`: teacher matching, no NULL teachers, cancelled lessons, groups,
  re-import, RUR import + extra subjects, unreachable → 502). Queries use `$N` placeholders that `q()` turns into plain `?`
  (node:sqlite before Node 22.14 can't bind numbered `?N`); CI runs Node 22.13 to catch that. Files: `admin.test.js` (J / opr., SQL, backups / restore, plan apply, staging `?admin=false`),
  `rounds.test.js` (wizard, summary, rename / delete, labels, language, Dnevi), `planner.test.js` (Predlagaj razpored),
  `import-cleanup.test.js` (NULL teachers: `addMissingTeachers`, v12 migration, Uvozi bazo; imports `src/` in-process
  with `DB_PATH` set first), `smoke.test.js` (every read-only endpoint, static files), `migrations.test.js` (every old
  schema in `test/fixtures/` up to the current one, see Database changes).
- `npm run test:e2e` — browser smoke tests, `test/e2e/*.test.js` (Playwright library + `node --test`): every page and
  Nastavitve sub-page loads without console errors, SL / EN switch, the Nova runda wizard, SQL link only for admins.
  First `npm install` and `npx playwright install chromium firefox`. `E2E_BROWSERS=chromium` picks the browsers
  (default `chromium,firefox`); a browser that isn't installed is skipped locally and fails in CI (`CI` set).
- GitHub Actions (`.github/workflows/test.yml`) runs both on every push to master / release and on pull requests:
  API tests on Node 22.13 and 24 plus `npm run i18n:check`, browser tests in Chromium and Firefox.

## Layout
```
server.js            static files from public/, /api/… run inside the request's round (X-Round header / ?round=)
src/config.js        paths (DB_PATH, data/, backups/), time helpers
src/db.js            schema loading, migrate() (the runner), new / open database, import checks, round_info
src/migrations.js    MIGRATIONS: one entry per schema version (name, data step, copyWhere), default stanja
src/rounds.js        the round model: one SQLite file per round, AsyncLocalStorage: inRound / currentDb; createRound (wizard),
                     roundSummary, rename / delete, export / import, backups / restore
src/settings.js      getSetting / setSetting(conn, key) for table `setting` (all keys listed there), and what a new round
                     copies (NEVER_COPIED, OPTIONAL_SETTINGS); store.js has setting() / putSetting() for the current round
src/http.js          route(), dispatch(), HttpError, input converters (text, int, bool, hhmm, color, …)
src/store.js         q() / one() / tx() on the current round's database, setting() / putSetting(), Omejitve (SETTINGS)
src/presenters.js    adding presenters, "manjkam" (willing students)
src/vsync.js         v.sync.si timetables (easistent-tt API)
src/days.js          presentation days: labels from dates (one week → "SREDA", more → "SREDA 2. 12."), period (setPeriod,
                     periodProblem, MAX_SPAN_DAYS, insertDays)
src/discord.js        daily Discord message with the day's presentations (webhook, scheduler)
src/timetablecheck.js daily Discord message: the day's slots compared with v.sync.si (only reports)
src/sanitize.js      e-mail signature HTML → safe subset (allowlist), HTML → text
src/i18n.js          server texts: T() / P(), request language (X-Lang), round content language; English in src/i18n-en.js
src/sqlconsole.js    SQL konzola: read-only run in a worker thread, confirmed changes after a backup
src/auth.js          user from the proxy (Authentik headers / AUTH_USER_HEADER, else Basic auth), admins (ADMIN_USERS / ADMIN_GROUPS)
src/razredniki.js    razredniki detected from RUR (v.sync.si / imported timetables) and classmates
src/planner.js       Predlagaj razpored (Termini): picks slots + presenters from the students' J / manjkam (preview, apply)
src/routes/*.js      setup (meta, Nastavitve), rounds (rounds, content language, database file, backups), classes, students,
                     reports, checklist, emails, sql
db/schema.sql        tables + views (v_class_slot, v_slot_option, v_student_lesson, v_presenter_base, v_class, v_presenter); sets PRAGMA user_version
public/js/main.js    hash router, round switcher, theme, language switcher
public/js/i18n.js    page texts: T() / P(), LOCALE; English in public/js/i18n-en.js
scripts/i18n-check.js  npm run i18n:check — texts used with T() / P() that have no English entry
test/                npm test (node --test): API tests, migrations.test.js + fixtures/ (old schemas vN, made-up rows)
test/e2e/            npm run test:e2e (Playwright, Chromium + Firefox) — see Tests
.github/workflows/test.yml  CI: both test suites (Chromium + Firefox) and i18n:check
public/js/{dom,api,meta}.js   el() helper, fetch wrapper + prefs, shared meta / colours / grid
public/js/pages/*.js one module per page
docs/authentik.md    login with Authentik (stack, provider, NPM forward auth, env variables)
```

## Languages (i18n)
- Every text a user sees goes through `T('Slovenian text')` (or `P(n, 'one|two|few|other')` for plurals), on the pages
  (`public/js/i18n.js`) and on the server (`src/i18n.js`). The Slovenian text is the key; add the English one to
  `public/js/i18n-en.js` / `src/i18n-en.js` and run `npm run i18n:check` (it must report 0 missing). Keep keys as plain
  single-quoted literals; dynamic parts are placeholders: `T('Ni profesorja {name}', { name })`. English plurals have two
  forms (`'{n} row|{n} rows'`).
- Never wrap values that are compared or sent to the server (select values like `'Da'`, `'Razrednik'`, pref values, status
  texts from the views): wrap only the label, e.g. `[['Da', T('Da')], ['Ne', T('Ne')]]`. Data (stanja, teachers, subjects,
  status from `v_class`) is shown with `T(value)` only when it is a fixed text of the app (the status).
- Page language: header 🌐, `pref.lang` per browser (a change reloads the page); `request()` sends it as `X-Lang` and the
  server answers errors in it. Dates on pages use `LOCALE` (`sl-SI` / `en-GB`).
- Content language: `setting.language` per round (`PUT /api/language`, Nastavitve → Runde in baza, `meta.language`, copied
  to a new round with the other settings). Code that writes for others runs inside `inContentLang()` (`src/store.js`):
  Discord messages and alerts, the v.sync.si check in them, default e-mail templates (`EN_DEFAULTS` in
  `src/routes/emails.js`), the e-mails' table header and `{od}` / `{do}` (`2. 12.` / `2 Dec`). Day labels follow it
  (`relabelDays`: `SREDA 2. 12.` / `WEDNESDAY 2 Dec`); changing the language relabels the days. Template placeholders stay
  `{profesor}`, `{od}`, `{do}`, `{tabela}` in both languages. Console logs stay Slovenian.

## Database changes
- Change `db/schema.sql`, bump `PRAGMA user_version` (now 12) and add the next entry at the end of `MIGRATIONS` in
  `src/migrations.js` (`{ version, name, data?, copyWhere? }`). The list must be 1 … user_version without gaps: the server
  refuses to start otherwise (`checkMigrations`).
- Runner (`migrate()` in `src/db.js`), one transaction (an error leaves the file unchanged): old tables are renamed to
  `old__<t>`, the schema is recreated, matching columns are copied (each table is emptied first, so schema default rows
  don't clash; `copyWhere` of the skipped versions leaves out rows that must not survive), then the `data` steps of the
  skipped versions run oldest first (`oldCols(t)` = the old columns; guard on them, a database can skip versions). A
  structural change needs only schema.sql; add `data` only when rows must be transformed. It returns the versions it went
  through (`[]` = already current, so it is safe to run again). `openDatabase` saves `data/backups/…-pred-migracijo-*.db`
  first; an import / restore migrates the uploaded copy (the current database is backed up by the import).
- History (one line per version in `MIGRATIONS`): 2 Jaka / Opravičilo move to the timetable hour · 3 per-hour group choice ·
  4 stanje colours · 5 stanje opravljeno, period times · 6 round_info; "vse ure opravičene" becomes excused presentation
  hours · 7 checklist ticks (`teacher_check`) · 8 teacher e-mails, e-mail templates (`email_template`) · 9 option comments
  (`slot_option.comment`), sent '!' alerts (`discord_alert`) · 10 `day.date` (from the old label), period
  `setting.start_date` / `end_date`, generated labels, date / time columns in the views · 11 per-student default flags per
  subject (`student_default`) · 12 `teacher.name` NOT NULL; teachers with name NULL are dropped (`copyWhere`: an import bug
  added one per lesson without a teacher).
- `npm test` builds a new database, migrates every old schema in `test/fixtures/` (`schema-vN.sql`, some with made-up
  `data-vN.sql`) and any real `.db` found in `data/backups/`, `data/`, the repo root or `MIGRATION_DBS` (paths / folders,
  `:`-separated; copied first, never changed), and checks: same `sqlite_master` as a new database, `integrity_check`,
  `foreign_key_check`, views run, a second migrate changes nothing, a failing step rolls back, the backup is written.
  After a schema change add `test/fixtures/schema-v<old>.sql` (the previous schema.sql, `git show HEAD:db/schema.sql`) and,
  for a `data` step, rows in `data-v<old>.sql` plus a test that checks them.
- Existing production databases must keep working: test the migration on a copy of an older `.db`.
- Files in `data/`: `predstavitve.db` (first round), `runda-N.db`, `rounds.json`, `backups/`. A new database is created
  from `db/schema.sql` plus `db/seed.sql` if it exists (not in git, not in the image).
- Every round is its own database; new tables that belong to Nastavitve must also be copied in `createRound` (`src/rounds.js`).

## Deployment
- Branches: `master` = staging, `release` = production (changes reach it through a pull request master → release).
- Portainer (environment `local`, id 3) runs stack `predstavitve` from this GitHub repo (`refs/heads/release`,
  `docker-compose.yml`, `pull_policy: build`); staging runs from `refs/heads/master` with `docker-compose.staging.yml`
  (container `predstavitve-staging`, volume `predstavitve-staging-data`). Deploy = push, then **Pull and redeploy**
  in Portainer (or `StackGitRedeploy` via the Portainer MCP with `endpointId: 3`).
- HTTPS comes from Nginx Proxy Manager (stack `proxy`) on the shared external network `proxy`:
  proxy host `urnik.firstslo.si` → `http://predstavitve:3000`. The app publishes no ports.
- Volume `predstavitve-data` holds all round databases and backups — never delete it. The image has no seed data.
- Other stacks on the same server (fsdb, wud, adminer, proxy) are not part of this repo. When editing a Portainer
  stack that has stack env variables, don't use StackUpdate through the API (it drops env values the MCP can't read):
  give the user the change to paste in the Portainer editor.

### Staging details
- `STAGING=1` (set by `docker-compose.staging.yml`; locally `STAGING=1 npm start`).
- Discord: staging never uses the webhook stored in a database, only its own `DISCORD_WEBHOOK_URL` stack variable
  (Nastavitve can't set one there, a stored one is ignored and can only be removed); messages are marked `[STAGING]`.
- Header shows a red **STAGING** with the commit it runs from (linked to GitHub): the Docker build asks GitHub for
  the head of `COMMIT_REF` (`master` on staging) and saves it as `commit.json` (Portainer's clone has no `.git`, the
  host no git); locally it is read from `.git`, or set env `GIT_COMMIT`.
- **Simulated date / time**: open the page with `?time=2026-12-03T14:52` (e.g. `https://STAGING_DOMAIN/?time=2026-12-03T14:52#minili`
  or `…/#minili?time=2026-12-03T14:52`). The tab remembers it (sessionStorage) until "Nazaj na pravi čas" or an empty
  `time=`. Every API request from that page sends `X-Sim-Now` and the server treats it as "now" (Minili termini and their
  badge, "danes" in Discord); an orange strip under the header shows it, with a link back to the real time. Production
  ignores the parameter. The daily Discord message, backups and other timestamps always use the real time.
- **Simulated non-admin**: open the page with `?admin=false` (or `#dijaki?admin=false`): the tab remembers it
  (sessionStorage) and every API request sends `X-Sim-Admin: false` (the server also takes `?admin=false` on an API URL);
  the server then runs that request as a non-admin (`currentUser()` gives `admin: false, admin_simulated: true`), so every
  admin check (SQL, J / opr., backups, Predlagaj razpored apply, …) and the pages follow. A yellow strip under the header
  says so, with **Nazaj na admina** (or `admin=true` / empty `admin=` ends it). Production ignores it (`src/auth.js`).
- Behind Basic Auth the site may be opened as `https://user:password@host/`: fetch() refuses relative URLs in such a
  page, so every request goes through `request()` (`public/js/api.js`): an absolute URL on `location.origin` plus the
  login as an `Authorization` header. Use `request()` / `api()` for new requests, never a bare `fetch('/api/…')`.
- The image runs as the `node` user and has a health check. Import a copy of a production `.db` on staging to test.

## Feature reference

Language (header 🌐): Slovenščina / English for the pages, per browser; the round's content language is in Nastavitve →
Runde in baza (see Languages above).

Theme (header **Tema**): Samodejno follows the system's light / dark setting; Svetla / Temna override it, Aurora is a
dark theme with violet / cyan gradients and glows (kept per browser).

### Pages

| Page | Spreadsheet sheet | Data |
|---|---|---|
| Termini | Profesorji(editstanje) | `class`, `slot_option` (RUR import with extra subjects, see below); **Predlagaj razpored** (`POST /api/plan`, `POST /api/plan/apply`, see below); Stanje cell in the stanje's colour, Izbrana opcija blue (primarna) / orange (alternativa) / red (rabimo najdit alternativo), chosen option bold when the stanje is potrjeno |
| Minili termini | — | `GET /api/passed`, `GET /api/current`, `POST /api/classes/:code/done` |
| Predstavitve | Predstavitve(editdijaki) | `presenter`, views `v_presenter`, `v_class` (counts, status) |
| Urnik | Urnik | `GET /api/schedule`, `GET /api/schedule-presenters` — hours with 2+ presentations are blue (⚠ N hkrati); clicking an hour opens a panel (✕ / Esc closes it) with each presentation's room, teacher, subject, stanje, comment and its presenters (oddelek, their lesson then, excused / Jaka; a name opens Urnik dijaka) |
| Kdo lahko manjka | — | `GET /api/willing` — students per hour with "manjkam" (stronger colour = more); clicking an hour lists them (class, lesson, presentations they already have; a name opens their timetable on Dijaki) and the unconfirmed classes (`GET /api/unconfirmed-at`, see below); admins also get every student at that hour (`GET /api/students-at`, admin only) |
| Urnik dijaka | UrnikDijaka | `GET /api/student-schedule` |
| Opravičevanje | UrnikOpravičevanje | `GET /api/excuses` |
| Urnik profesorja | UrnikProfesorja | `GET /api/teacher-schedule` |
| Manjkajoča opravičila | ProfesorjiZaTepst | `GET /api/missing-excuses?by=profesor\|razrednik` — students with Jaka = 1 but no excuse, grouped by the lesson's teacher or (Po: Razrednikih) by razrednik, with the lesson and its teacher; a name opens Opravičevanje |
| Checklist | — | `GET /api/checklist`, `PUT /api/checklist/:category/:teacher`, `DELETE /api/checklist/:category`; ticks in `teacher_check` |
| Emaili | — | `GET /api/emails`, `PUT` / `DELETE /api/emails/:kind`, `POST /api/emails/render`, `GET /api/emails/export`, `GET /api/emails/eml`, `PUT /api/email-from`, `GET` / `PUT /api/email-signature`, `POST /api/email-signature/preview`; templates in `email_template` |
| Dijaki | — | `student`, `student_lesson` (each student's timetable) |
| SQL | — | admins only: `POST /api/sql` `{ sql, confirmed }`, `GET /api/sql/schema` (see SQL konzola) |
| Nastavitve | Profesorji, Urnik header, Stanje list | rounds (Nova runda wizard), database file, `setting` (incl. Discord), `period_time`, `class`, `teacher`, `day`, `stanje` |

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

### Checklist (profesorji)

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

### Emaili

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

### Discord

Every morning at **Čas pošiljanja** (Nastavitve → Discord, default 07:00 in the server's `TZ`) each round posts that day's
presentations to a Discord webhook: one embed per presentation (period and time, class, room, subject, teacher, stanje)
with its presenters (oddelek, whether they are excused / probably can / the teacher doesn't know, the lesson they miss)
and the status. A presentation whose stanje is not Potrjeno or Opravljeno is orange and marked **⚠️ NEPOTRJENO**.
"Today" is the day in Dnevi predstavitev whose date is today; nothing is posted on a day without presentations.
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
`https://discord.com/api/webhooks/…` URLs are accepted, and pages see just the end of it (`GET /api/discord`). Instead of the URL,
Nastavitve shows where it posts (`GET /api/discord/webhook`, `webhookInfo` in `src/discord.js`, cached 10 min per URL): the
webhook's name, the server and the channel. A webhook only gets their ids from Discord; the server's name comes from its
public widget (`/guilds/:id/widget.json`, only when the server has Widget enabled), the channel is a link
`https://discord.com/channels/<guild>/<channel>` (a channel follower webhook also carries both names).
**Pošlji test zdaj** (`POST /api/discord/test`, `{ day_id, url }`) posts a chosen day right away, marked as a test; a URL
typed in the field is tried without saving it. `PUT /api/discord` saves `{ url, time }`.

### Comments ('!' alerts)

Every option on Termini has a **Komentar** (`slot_option.comment`, `PUT /api/classes/:code/options/:n` with `comment`;
left as it is when the body has no `comment`). The chosen option's comment is shown in the daily Discord message (💬, in the
presentation's embed) and on the Trenutno poteka card. A comment starting with `!` (red on Termini, ❗) is also posted to
Discord on its own **10 minutes before** the presentation starts (`ALERT_BEFORE` in `src/discord.js`): the scheduler (every
30 s, real time, same webhook rules as the daily message, `[STAGING]` on staging) sends each due alert (start − 10 min ≤
now < start) once and stores it in `discord_alert` (key = class | date | period | comment, so a moved slot or an edited
comment is a new alert; a failed send is retried after a minute). The `!` is not shown in the texts.

Nastavitve → Discord lists the alerts (`GET /api/discord/alerts`: send time, due now, sent) and can post them as tests,
not recorded (`POST /api/discord/alerts/test`, `{ key }` = one alert, else every alert due at "now"). On staging the list
and the test use the simulated time (`?time=`), so open e.g. `?time=2026-12-08T07:22#nastavitve` to see which alerts are due
then; the real alert always goes by the real time.

### Rounds (runde)

Each round (e.g. December 2026, Marec 2027) is its own database. The header's **Runda** picks it (kept per browser) and
every request sends it as `X-Round`; without it the server uses the newest round.

- **Nova runda …** opens a wizard (`public/js/pages/roundwizard.js`): 1 name, the round to copy from (`source`, default the
  current one) and the content language · 2 Začetek / Konec, Monday–Friday days listed with ticks (untick holidays) ·
  3 what to copy (`GET /api/rounds/:id/summary` gives the counts and class codes) · 4 review → `POST /api/rounds`
  `{ name, source, language, start, end, days, teachers, templates, signature, sender, discord, classes: true | [codes], students }`, then
  the new round opens with links to the next steps (Dijaki import, RUR import, Dnevi in ure, Profesorji).
  Always copied: settings (limits, language, …), period times, stanja; `discord_last_sent` never (`NEVER_COPIED` /
  `OPTIONAL_SETTINGS` in `src/settings.js`: a new setting key is copied unless it is listed there). Step 3 also has a class generator (letter + number + letter, as in Nastavitve → Oddelki):
  new codes are added after the copied ones. Optional: teachers with
  e-mails, e-mail templates, e-mail signature, sender (each on its own; signature / sender shown only when the source has one), Discord webhook + time, classes (start at the first stanje, no slots or
  presenters), students (name, oddelek, razrednik, no timetables; without teachers the razrednik is left empty).
  `days` replaces the source's days (labels generated, `setting.start_date` / `end_date` = the period). The old body
  `{ name, students }` still copies everything from the current round, its days included. No existing round changes,
  so there is no backup; a failed creation removes the new file.
- Deleting a round keeps its database in `data/backups/runda-…-izbrisana-*.db`.
- **Varnostne kopije** (Nastavitve → Runde in baza, admins only, `{ admin: true }` routes): `GET /api/backups` lists every
  `.db` in `data/backups/` (name, size, mtime, which round's file it copies, `current`, `deleted`); the page shows the
  current round's, or all with **Pokaži kopije vseh rund** (`pref.backups.all`). `GET /api/backups/:name` downloads one;
  **Obnovi** = `POST /api/backups/:name/restore` `{ confirmed }` → `restoreBackup` (`src/rounds.js`): the same checks,
  migration and WAL-safe swap as Uvozi bazo (`importCurrent`, incl. the 409 confirm for another round's / an old copy),
  the current database saved first as `…-pred-restorom-*.db` (so a restore can be undone); the backup file is not changed.
  Names must match `[A-Za-z0-9._-]+.db` inside `data/backups/` (no paths, no links).
- **Prenesi kopijo baze / Uvozi bazo** work on the current round (Uvozi bazo admins only). An imported file is checked (SQLite, integrity, tables of
  this app), migrated, and the current database is saved to `data/backups/` first. Each database knows its round
  (`round_info`): a file from another round, or an older one without that, needs a second confirmation.

### Nastavitve

Split into sub-pages with a side menu (`#nastavitve/<id>`, `#nastavitve` = the first; above the content on narrow
screens): **Runde in baza** (`splosno`: rounds, content language, database file), **Dnevi in ure** (`cas`: days, Omejitve, Časi ur),
**Oddelki in stanja** (`oddelki`), **Profesorji** (`profesorji`: names, e-mails), **Email podpis** (`podpis`), **Discord**
(`discord`, with the '!' alerts). Each sub-page loads only its own data; `SUBPAGES` in `public/js/pages/nastavitve.js`.

- **Dnevi predstavitev** — **Začetek** / **Konec** of the round's presentations (`setting.start_date` / `end_date`,
  `PUT /api/day-range` `{ start, end, confirmed }`, at most 120 days). Saving adds a day for every Monday–Friday the old
  period didn't cover (a day deleted inside the period, e.g. a holiday, stays deleted) and deletes days outside it. Days
  that hold slots or timetable hours are only deleted with `confirmed` (otherwise the answer is `{ confirm, message }`
  and nothing changes; the page asks) and the database goes to `data/backups/…-pred-spremembo-dni-*.db` first.
  Every day has a date (`day.date`); its label is generated (`src/days.js`, `relabelDays`): just the weekday (`SREDA`)
  when the period lies within one week (Mon–Sun), weekday + date (`SREDA 2. 12.`) when it spans more; days are sorted by
  date. A single day can be added (`POST /api/days` `{ date }`, inside the period), moved to another date with its slots
  and hours (`PATCH /api/days/:id` `{ date }`) or deleted (`GET /api/days/:id/use` says what goes with it). Everything
  that needs a day's date (v.sync.si, Discord, Minili termini, Trenutno poteka, `{od}` / `{do}`) reads `day.date`, never
  the label. `GET /api/meta` gives `days: [{ id, label, date }]` and `day_range: { start, end, multi_week }`.

- **Omejitve** — max periods per day (1–20), alternatives besides the primary option (0–10), presenters per class (1–20).
  A limit can't go below what is in use (the error says which class).
- **Časi ur** — start / end of every period. Defaults are the school's bell times (1. ura 07:30–08:15 … 14. ura 18:50–19:35);
  **Preberi čase z v.sync.si** reads them again. The times are shown under the period numbers in the timetables (Urnik,
  Urnik dijaka, Dijaki) and in the Ura column of Opravičevanje and Urnik profesorja.
- **Oddelki** — add / rename / delete (several at once), and a generator for letter + number + letter,
  e.g. `G, E, R` × `1-4` × `A-D` → G1A … R4D (existing ones skipped; the preview marks them green, new ones red).
- **Stanja** — colour (the Stanje cell on Termini), **Potrjeno** (chosen option bold), **Opravljeno** (set by the Opravljeno
  button). Defaults: dobil dovoljenje and opravili predstavitev are potrjeno, opravili predstavitev is opravljeno.

### Student timetables (Dijaki)

Every hour holds subject, teacher, **J** (Jaka: 1 = verjetno lahko, 0 = profesor ni obveščen), **opr.** (Opravičilo) and
**manjkam**, and shows that hour's presentations (▶ code = the student presents it, plain code = another presentation then).
`PATCH /api/students/:name/hours/:day/:period` changes any of these. **J and opr. are admin-only** (the PATCH answers 403
"J in opravičilo lahko spreminjajo samo admini" when the body has `jaka` / `opravicilo`; **Opraviči ure predstavitev** is an
admin route; the page disables them for others); **manjkam** anyone can set (students too).

- **Privzete ure** (per student, `student_default`, `GET` / `PUT /api/students/:name/defaults` `{ subject, jaka, willing }`,
  `DELETE /api/students/:name/defaults/:subject`): for a subject (as in the timetable, case ignored; `/` = free hours) every
  hour of the student with it gets J = 1 and / or manjkam. Turning one on applies it right away (J only where it is empty,
  manjkam where it is off, and the student is put on the presentations then like a ticked manjkam); after an import or
  **Kopiraj urnik** it applies to the new hours only (a day / period whose subject was not there before), so a value changed
  by hand is kept. Turning it off changes no hour. Setting / changing J = 1 or deleting a default with J = 1 is admin-only,
  manjkam defaults anyone. Copied with the students to a new round.

- **Import from v.sync.si** (one student or all): the class's lessons on our days replace the imported hours. Each day's
  date (`day.date`) is found in the right school week; substitutions count, cancelled lessons are free. Teachers are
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

### Termini: fill from the timetable

Choosing an option's day and hour fills Učilnica, Predmet to uro and Učitelj from the class's timetable on v.sync.si
(↻ reads it again). Parallel groups give e.g. `RAOSv / PRAPv` with no teacher; a free hour gives `/`.

**Vnesi razredne ure (RUR) z v.sync.si** (`POST /api/classes/import-rur`) looks up the razredna ura (subject `RUR`) of every
class on our days and writes each one into the class's first empty option (primarna, then alternative 1, 2 …), with room
and teacher. Filled options are never changed and a RUR already in an option is skipped, so it can be run again. The report
lists classes with no RUR on our days, RURs with no empty option left (raise Največ alternativ) or after the last period,
and v.sync.si classes missing from Oddelki. A cancelled RUR doesn't count; one split into groups gives `101 / 102` and no
teacher. The database is saved to `data/backups/…-pred-uvozom-rur-*.db` first.

The button first opens a panel (`GET /api/classes/rur-subjects`: every subject our classes have on our days on v.sync.si,
RUR left out, parallel groups as `A / B`, with the number of classes and periods). Ticking subjects where a presentation
can also go (kept per browser, `pref.rurSubjects`) adds their lessons as extra alternatives, after the RURs, in time order,
into the first empty options (`POST /api/classes/import-rur` `{ subjects, preview, raise }`, lessons from `classSlots` in
`src/vsync.js`). **Predogled** (`preview: true`) writes nothing and lists the new options per class, what doesn't fit and
how many alternatives would be needed (`need`); **Po potrebi povečaj Največ alternativ** (`raise`, default on) raises the
limit to that, at most 10. **Vnesi v opcije** then backs up and writes. Without `subjects` the import is RUR only, as before.

### Termini: Predlagaj razpored

**Predlagaj razpored** (`public/js/pages/plan.js`, `src/planner.js`) proposes every class's chosen option and its presenters
from what is entered: the classes' options (day + period) and the students' timetables. A **presentation** is one class
(oddelek) in one of its own options; a student can present it when they have **manjkam = 1** and **J = 1** at that hour
(a free hour `/` counts as J = 1, as in `v_presenter_base`). Goals, in this order (weighted sum, `W` in `src/planner.js`):
1 at most one presentation per hour · 2 every presentation has at least one such student · 3 at least 2 presenters (an
hour with only one such student counts as worse) · 4 least waiting: hours a presenter is at school with neither a lesson
nor a presentation, compared with their day without presentations (before the first / after the last lesson adds, a free
hour between lessons used for a presentation removes) · 5 fewest presenters missing a lesson · plus the earliest
alternative (`altCost`: primarna and alternativa 1 cost 0, alternativa n ≥ 2 costs 2^(n−2), `W.alt` per unit, so
alternativa 2–3 cost less than an hour of waiting and from 6 on more; rules 1–3 always win; shown as "Kazen za pozne
alternative" and `+N` per class) · then the current choice. **Predavateljev na predstavitev** (default 2, at most Največ predavateljev) caps the presenters
picked per presentation (best first: least added waiting, a free hour, fewest presentations so far). Classes whose stanje
is potrjeno / opravljeno keep their slot and presenters (they still take their hour) unless **Premakni tudi potrjene**;
classes with no option with a day and period are left out. Search: hill climbing (single moves, then chains of up to 3
classes, e.g. two swapping hours) from seeded starts, the first a largest matching of classes to free hours, so the
fewest clashes possible (`min_clash`, shown when clashes can't be avoided); time limit 2.5 s.

`POST /api/plan` `{ presenters, moveConfirmed }` only previews (nothing saved): per class the current and proposed slot,
presenters (with lesson / free, added waiting), students willing then and clashes, totals and a `fingerprint` of the
data. `POST /api/plan/apply` (admin) `{ fingerprint, presenters, moveConfirmed, withPresenters, classes: [{ code,
option_no, presenters }] }` saves exactly the previewed plan: 409 when the data changed since (fingerprint), 400 when an
entry is invalid (locked class, unknown option, a presenter not willing then); the database goes to
`data/backups/…-pred-razporedom-*.db` first. With `withPresenters` the plan's presenters replace the class's presenters;
**Uporabi samo termine** changes only the chosen options and a moved class gets the students willing then (as on Termini).

### Kdo lahko manjka: unconfirmed classes

The panel of a clicked hour also lists every class whose stanje is neither Potrjeno nor Opravljeno (or empty), with what
it has at that hour on v.sync.si (subject, room, teacher; groups, `prosto`, or "ni na v.sync.si") and its current chosen
slot (`GET /api/unconfirmed-at?day_id=&period=`; nothing is saved). **Dodeli to uro** (after a confirm that names the class,
the hour and the current slot) calls `POST /api/classes/:code/assign` `{ day_id, period }`: an option already at that hour
is chosen, otherwise the hour goes into the class's first empty option (room / subject / teacher from v.sync.si, unknown
teachers added like on Termini; left empty when v.sync.si can't be read) and that option is chosen. Presenters follow as on
Termini (presenters off, students willing then put on); the stanje stays. With no empty option the button is disabled.

### Minili termini

A presentation appears once its chosen slot has ended: the day's date (`day.date`) plus the period's end
time, in the server's local time (`TZ`, Europe/Ljubljana in Docker). **✓ Opravljeno** sets the first stanje marked
Opravljeno. The nav shows how many still wait.

Above it, **Trenutno poteka** (`GET /api/current`) shows the presentation(s) running right now or starting within 10 minutes (period start − 10 min ≤ now < end;
upcoming ones get `starts_in` and a dashed card with "Začne se čez N min"):
as big cards: room (largest), teacher and subject on top, presenters below; class, slot and stanje small. Periods without both times in Nastavitve are never shown as running.

### Users and admins

The app has no login of its own: the reverse proxy logs people in. Planned: **Authentik** forward auth through Nginx Proxy
Manager (setup in `docs/authentik.md`); before that, NPM's Basic auth. The page's JS can't read the login, so the server
works out the user per request (`src/auth.js`): from the header named in `AUTH_USER_HEADER` when it is set and filled
(Authentik: `X-authentik-username`; the proxy must set / overwrite it, NPM's snippet does with `proxy_set_header`), with
groups from `AUTH_GROUPS_HEADER` (`X-authentik-groups`, `|`-separated; read only when the user came from the header) and the
e-mail from `AUTH_EMAIL_HEADER`; otherwise from the user name in `Authorization: Basic …` (the password is not checked; NPM
passes it only with the access list's **Pass Auth to Host**). Admins: users in `ADMIN_USERS` (comma-separated, case ignored;
`*` = everyone, for local development only) or members of a group in `ADMIN_GROUPS` (e.g. `predstavitve-admins`).
`GET /api/me` and `GET /api/meta` return `{ user, admin }` (+ `email`, `groups` when the proxy sent them). A route registered
with `route(…, { admin: true })` answers 403 "Samo za admine" to everyone else (before the body is read); this is the real
check, the hidden nav link only follows it. Trusting these headers is safe only because the app is reachable through the
proxy alone (no published port). Optional `AUTH_PROXY_SECRET`: every request without it in `X-Proxy-Secret`
(`AUTH_PROXY_SECRET_HEADER`) gets 403, except from 127.0.0.1 / ::1 (the Docker health check).

Admin only: the SQL page (nav link hidden for others), J / opr. on Dijaki (and J defaults in Privzete ure), backups /
restore, **Uvozi bazo** (`POST /api/db/import`; the page shows a note instead of the button), Predlagaj razpored apply and
the "Vsi dijaki ob tej uri" list on Kdo lahko manjka, shown right away for admins (it used to need `?admin=true`).
`test/admin.test.js` covers these rules, the Authentik headers and the proxy secret.

### SQL konzola

Page **SQL** (admins only) runs SQL on the selected round's database and shows the result as a table (Kopiraj tabelo works).
A single statement is first run read-only (`src/sqlconsole.js`): in a worker thread on its own connection opened `readOnly`
with `PRAGMA query_only = 1`, killed after 5 s, at most 1000 rows (`truncated`). When SQLite refuses it because it would write
(`UPDATE`, `INSERT`, `WITH … DELETE`, `ALTER` …) or the text has several statements (`;` followed by more), it is a change:
the server answers 409 `{ confirm: true }`, the page asks (confirm() with the round's name and the SQL) and sends it again
with `confirmed: true`. Then the round's database is copied to `data/backups/<round>-pred-sql-<time>.db` (a second change in
the same second gets `-2`, …) and the SQL runs on the round's own connection (no time limit): one statement returns its
`changes` and rows of a `RETURNING`; several run in one transaction (rolled back on an error) unless they contain their own
`BEGIN` / `COMMIT`. The page shows "Baza spremenjena · N vrstic · kopija prej: …". BLOBs are shown as `[BLOB n B]`, integers
beyond JS range as text. The side list (`GET /api/sql/schema`) shows tables and views with their columns; clicking a name
inserts it. The last query is kept per browser (`pref.sql`).

Searching by date and time: `day.date` is `YYYY-MM-DD`, and the views carry `date`, `start_time` / `end_time` (`HH:MM`,
Časi ur) and `starts_at` / `ends_at` (`YYYY-MM-DDTHH:MM`, local time) — `v_class_slot` / `v_class` (chosen slot of every
class), `v_presenter`, `v_slot_option` (every option, `chosen` = 1 for the chosen one) and `v_student_lesson` (students'
timetables). Text comparison works, e.g. `SELECT code, starts_at FROM v_class WHERE date = '2026-12-03' ORDER BY starts_at`
or `… WHERE starts_at BETWEEN '2026-12-02T08:00' AND '2026-12-02T12:00'`, `strftime('%w', date)` for the weekday.

### Differences from the spreadsheet

- Presenters are picked from the Dijaki list; their Oddelek, Razrednik, Predmet to uro and Profesor come from the student's
  timetable at the presentation's hour (`v_presenter`).
- Presenters and alternatives per class are configurable (the sheet had 4 and 3), and every alternative works when chosen.
- Status: Ni problemov / Samo en predavatelj (, več mogoče) / Noben predavatelj ni zagotovo / Ni predavateljev
  (no "Lahko Jaka pride?").
- Teacher names must exist in the Profesorji list (enforced; duplicates are rejected).
