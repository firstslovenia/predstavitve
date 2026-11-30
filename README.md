# Predstavitve po razredih

Web app version of the spreadsheet "Predstavitve po razredih 2026 - december.xlsx".
Node (plain `http`, no framework) + SQLite (`node:sqlite`, built into Node 22.13+) + vanilla JS with plain HTML tables. No npm dependencies.

## Run

Tema (header): Samodejno follows the system's light/dark setting; Svetla / Temna override it (kept per browser).

1. `npm start` — open http://localhost:3000

The database is the file `data/predstavitve.db`. On first start it is created from `db/schema.sql`, plus `db/seed.sql`
if that file exists. `db/seed.sql` holds the school's data from the spreadsheet (teachers, classes, time slots); it is
**not in git** (see `.gitignore`). Without it the app starts empty — add data in Nastavitve or import a `.db` file.
Back up: Nastavitve → **Prenesi kopijo baze** (or copy the file). Restore: Nastavitve → **Uvozi bazo** — the file is checked
(SQLite, integrity, all tables/columns of this app) and the current database is first saved to `data/backups/`.
Start over from the spreadsheet: `npm run db:reset`, then `npm start`.
Other location: `DB_PATH=/path/to/file.db npm start`.

## Docker / Portainer (HTTPS)

The stack has two containers: the app, and **Caddy**, which serves it on `https://DOMAIN` and gets / renews a
Let's Encrypt certificate automatically (`http://` is redirected to `https://`). The app's port 3000 is not published.

1. **Cloudflare → DNS:** add an `A` record `DOMAIN` → the server's IP, proxy status **DNS only** (grey cloud).
   (You can switch to *Proxied* later; then set SSL/TLS mode to **Full (strict)**.)
2. Ports **80** and **443** must be free on the server and open in its firewall.
3. **Portainer:** Stacks → Add stack → **Repository**
   - Repository URL `https://github.com/firstslovenia/predstavitve`, reference `refs/heads/master`, compose path `docker-compose.yml`
   - **Environment variables:** `DOMAIN` = your domain, e.g. `predstavitve.example.si` (the deploy fails with a clear message without it)
   - Deploy, then open `https://DOMAIN` (the first certificate takes a few seconds).
4. Update later: stack → **Pull and redeploy** — `pull_policy: build` rebuilds the app from the latest code.

Volumes: `predstavitve-data` = database (+ backups), `caddy-data` = certificates. Keep both when redeploying.
On first start the database is empty (the image has no `db/seed.sql`) — import a `.db` in Nastavitve → **Uvozi bazo**.
The app image runs as the unprivileged `node` user, has a health check, and needs no npm packages.

**Locally:** `DOMAIN=localhost docker compose up -d --build`, then https://localhost (Caddy's local certificate → browser warning).

## Sheet → page

| Spreadsheet sheet | Page | Where the logic lives |
|---|---|---|
| — (new) | Minili termini | `GET /api/passed`, `POST /api/classes/:code/done` |
| Profesorji(editstanje) | Termini | tables `class`, `slot_option` — Izbrana opcija is blue (primarna) / orange (alternativa) / red (rabimo najdit alternativo) |
| Predstavitve(editdijaki) | Predstavitve | table `presenter`, view `v_class` (status, counts) |
| Urnik | Urnik | `GET /api/schedule` — hours with 2+ presentations are blue (⚠ N hkrati) |
| UrnikDijaka | Urnik dijaka | `GET /api/student-schedule` |
| UrnikOpravičevanje | Opravičevanje | `GET /api/excuses` |
| UrnikProfesorja | Urnik profesorja | `GET /api/teacher-schedule` |
| ProfesorjiZaTepst | Manjkajoča opravičila | `GET /api/teachers-to-nag` |
| — (new) | Dijaki | tables `student` (oddelek, razrednik), `student_lesson` (timetable) |
| Profesorji, Urnik header, Stanje list | Nastavitve | tables `teacher`, `day`, `stanje` |
| DijakiPredstavitve / SeznamZaPrfesorje (sistemska) | — | view `v_presenter` |

## Runde predstavitev

Each round (e.g. December 2026, Marec 2027) is its own SQLite file in `data/`: the first is `predstavitve.db`, new ones
`runda-N.db`; `data/rounds.json` lists them (id, name, file). The round is picked in the header (kept per browser) and sent
as the `X-Round` header; without it the server uses the newest round.

- **Nastavitve → Runde predstavitev → Ustvari novo rundo** copies everything from Nastavitve of the current round
  (settings, period times, stanja, teachers, days, classes); class stanje resets to the first stanje, no slots or presenters.
  "prenesi tudi dijake" also copies students (name, oddelek, razrednik) without timetables.
- Rename a round in the table; deleting one keeps its database in `data/backups/runda-…-izbrisana-*.db`.
- Export / import of a .db file works on the current round only. Every round file is migrated on start.
  Each database knows its round (`round_info`); importing a file from another round — or an older file without that
  information — asks for a second confirmation (`POST /api/db/import?confirm=1`).

## Nastavitve

- **Baza podatkov** — download a copy / import a .db file (checked, current DB backed up to `data/backups/` first).
- **Omejitve** — max periods per day (grids, 1–20), max alternatives besides the primary option (0–10), max presenters per class (1–20).
  A limit can't be set below what is already in use (the error says which class).
- **Časi ur** — start / end of every period (table `period_time`). Defaults are the school's bell times
  (1. ura 07:30–08:15 … 14. ura 18:50–19:35); **Preberi čase z v.sync.si** reads them again (`week.hourOffsets` of the API).
- **Stanja** — add / delete, a colour for each (colours the Stanje cell on Termini), **Potrjeno**
  (the chosen option of a class with that stanje is bold) and **Opravljeno** (the stanje the Opravljeno button sets).
  Defaults: dobil dovoljenje and opravili predstavitev are potrjeno, opravili predstavitev is opravljeno.
- **Oddelki** — add / rename / delete (also several at once), and a generator for all letter + number + letter combinations,
  e.g. `G, E, R` × `1-4` × `A-D` → G1A … R4D (existing ones are skipped, a preview shows the list first).

## Jaka / Opravičilo

Stored per hour in each student's timetable (Dijaki → Uredi urnik: **J** and **opr.** in every cell), not on the presenter.
The Predstavitve page shows the value for the presentation's hour (click it to jump to that hour).
The timetable shows the presentations of every hour: ▶ code = the student presents that class, plain code = another presentation then.
**Opraviči ure predstavitev** (Dijaki → Uredi urnik) sets Opravičilo = 1 in the hours of all that student's presentations.
A free hour (`/`) also counts as Jaka = 1, Opravičilo = 1.
Re-importing from v.sync.si or copying a timetable keeps the student's Jaka / Opravičilo / manjkam.

**manjkam** (pripravljen manjkati, `student_lesson.willing`): ticking it puts the student on every presentation held at that hour
(the class's chosen slot), filling an empty presenter row first; classes that already have the max presenters are reported.
Unticking removes the student from the presentations at that hour. When a class's chosen option or slot changes, willing
students at the new hour are added to that class only — a presenter removed by hand elsewhere is not put back.

## Minili termini

A presentation shows up here once its chosen slot has ended: the day label's date (`SREDA 2. 12.`, year closest to today)
plus the end time of that period, compared with the server's local time (`TZ`, Europe/Ljubljana in Docker).
**✓ Opravljeno** sets the class's stanje to the first stanje marked Opravljeno; it then moves to the Opravljeni list.
The nav shows how many passed presentations still wait for that.

## Termini: fill from the timetable

Choosing the day and hour of an option fills Učilnica, Predmet to uro and Učitelj from the class's own timetable on v.sync.si
(`POST /api/classes/:code/options/:n/fill`); ↻ reads it again. Parallel groups give e.g. `RAOSv / PRAPv` and leave the teacher empty;
a free hour gives `/`. Teachers missing from the list are added like in the student import.

## Database versions

`db/schema.sql` carries `PRAGMA user_version` (6: round_info, no "Lahko Jaka pride?" / "vse ure opravičene" — those students' presentation hours become excused; 5: period times + stanje opravljeno; 4: stanje colour + potrjeno; 3: per-hour group choice and `manjkam`; the old `student_group` table is gone —
hours where a group was picked are kept as hand-set). An older database is migrated automatically on start (a copy is saved to
`data/backups/predstavitve-pred-migracijo-*.db` first), and an older .db file is migrated when imported.

## Timetable import (v.sync.si)

Dijaki → **Uvozi** (one student) or **Uvozi urnike vseh dijakov z v.sync.si** (all).
Data comes from the easistent-tt API behind v.sync.si: `GET https://182.eatt.sync.si/all?week=N` (set `EATT_URL` to change it).

- Day labels like `SREDA 2. 12.` are turned into dates and looked up in the right school week; substitutions are included and cancelled lessons count as free.
- Teachers are matched to the Profesorji list by first initial + surname; unmatched ones are added under their short name (rename them in Nastavitve — the rename carries over everywhere).
- Hours with parallel groups are peach until a group is picked. The choice is per hour: a group, `nič — prosto` (in none of the groups: the hour counts as free `/`, no excuse needed),
  or `— izberi skupino —` (clears it; such hours are listed as `A / B` with no teacher).
  Under the dropdown, any subject and any teacher from the list can be typed instead (in every hour).
  Hours set by hand (`student_lesson.manual = 1`) are kept on the next import; the other hours are replaced.
- After an import, an empty hour counts as free (`/`).

## Differences from the spreadsheet

- Presenters are picked from the Dijaki list. Their Oddelek, Razrednik, Predmet to uro and Profesor fill in from the student's timetable for the presentation's day/hour (`v_presenter`).
- Number of presenters and alternatives per class is configurable (the sheet had 4 presenters and 3 alternatives fixed).
- Every alternative works when chosen (the sheet's formulas ignored "Alternativa 3").
- Status has no "Jaka" results ("Lahko Jaka pride?" was removed): Ni problemov / Samo en predavatelj (, več mogoče) / Noben predavatelj ni zagotovo / Ni predavateljev.
- Teacher names must exist in the Profesorji list (enforced; duplicates are rejected instead of highlighted).
