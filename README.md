# Predstavitve po razredih

Web app version of the spreadsheet "Predstavitve po razredih 2026 - december.xlsx".
Node (plain `http`, no framework) + SQLite (`node:sqlite`, built into Node 22.13+) + vanilla JS with plain HTML tables. No npm dependencies.

## Run

1. `npm start` — open http://localhost:3000

The database is the file `data/predstavitve.db`. On first start it is created from `db/schema.sql`, plus `db/seed.sql`
if that file exists. `db/seed.sql` holds the school's data from the spreadsheet (teachers, classes, time slots); it is
**not in git** (see `.gitignore`). Without it the app starts empty — add data in Nastavitve or import a `.db` file.
Back up: Nastavitve → **Prenesi kopijo baze** (or copy the file). Restore: Nastavitve → **Uvozi bazo** — the file is checked
(SQLite, integrity, all tables/columns of this app) and the current database is first saved to `data/backups/`.
Start over from the spreadsheet: `npm run db:reset`, then `npm start`.
Other location: `DB_PATH=/path/to/file.db npm start`.

## Docker / Portainer

**Portainer:** Stacks → Add stack → **Repository**
- Repository URL: `https://github.com/firstslovenia/predstavitve`, reference `refs/heads/master`
- Compose path: `docker-compose.yml`
- Deploy. Portainer builds the image from the `Dockerfile` and starts the app on port 3000 (change the host port in
  `docker-compose.yml` if 3000 is taken). To update later: open the stack → **Pull and redeploy**.
  `pull_policy: build` makes every deploy rebuild the image from the latest code; the database volume is kept.

**Locally:** `docker compose up -d --build`, then http://localhost:3000

The database is in the named volume `predstavitve-data` (`/app/data` in the container), so it survives updates and
re-deploys. On first start it is empty (the image has no `db/seed.sql`). To move existing data into the container:
Nastavitve → **Prenesi kopijo baze** in the old app, then Nastavitve → **Uvozi bazo** in the container.
The image runs as the unprivileged `node` user, has a health check, and needs no npm packages.

## Sheet → page

| Spreadsheet sheet | Page | Where the logic lives |
|---|---|---|
| Profesorji(editstanje) | Termini | tables `class`, `slot_option` |
| Predstavitve(editdijaki) | Predstavitve | table `presenter`, view `v_class` (status, counts) |
| Urnik | Urnik | `GET /api/schedule` — hours with 2+ presentations are blue (⚠ N hkrati) |
| UrnikDijaka | Urnik dijaka | `GET /api/student-schedule` |
| UrnikOpravičevanje | Opravičevanje | `GET /api/excuses` |
| UrnikProfesorja | Urnik profesorja | `GET /api/teacher-schedule` |
| ProfesorjiZaTepst | Manjkajoča opravičila | `GET /api/teachers-to-nag` |
| — (new) | Dijaki | tables `student` (oddelek, razrednik), `student_lesson` (timetable) |
| Profesorji, Urnik header, Stanje list | Nastavitve | tables `teacher`, `day`, `stanje` |
| DijakiPredstavitve / SeznamZaPrfesorje (sistemska) | — | view `v_presenter` |

## Nastavitve

- **Baza podatkov** — download a copy / import a .db file (checked, current DB backed up to `data/backups/` first).
- **Omejitve** — max periods per day (grids, 1–20), max alternatives besides the primary option (0–10), max presenters per class (1–20).
  A limit can't be set below what is already in use (the error says which class).
- **Oddelki** — add / rename / delete (also several at once), and a generator for all letter + number + letter combinations,
  e.g. `G, E, R` × `1-4` × `A-D` → G1A … R4D (existing ones are skipped, a preview shows the list first).

## Jaka / Opravičilo

Stored per hour in each student's timetable (Dijaki → Uredi urnik: **J** and **opr.** in every cell), not on the presenter.
The Predstavitve page shows the value for the presentation's hour (click it to jump to that hour).
"Vse ure opravičene" on a student marks every hour as excused. A free hour (`/`) also counts as Jaka = 1, Opravičilo = 1.
Re-importing from v.sync.si or copying a timetable keeps the student's Jaka / Opravičilo.

## Database versions

`db/schema.sql` carries `PRAGMA user_version`. An older database is migrated automatically on start (a copy is saved to
`data/backups/predstavitve-pred-migracijo-*.db` first), and an older .db file is migrated when imported.

## Timetable import (v.sync.si)

Dijaki → **Uvozi** (one student) or **Uvozi urnike vseh dijakov z v.sync.si** (all).
Data comes from the easistent-tt API behind v.sync.si: `GET https://182.eatt.sync.si/all?week=N` (set `EATT_URL` to change it).

- Day labels like `SREDA 2. 12.` are turned into dates and looked up in the right school week; substitutions are included and cancelled lessons count as free.
- Teachers are matched to the Profesorji list by first initial + surname; unmatched ones are added under their short name (rename them in Nastavitve — the rename carries over everywhere).
- Hours with parallel groups are yellow: pick the student's group once and it applies to every hour with that group, also on the next import.
- After an import, an empty hour counts as free (`/`).

## Differences from the spreadsheet

- Presenters are picked from the Dijaki list. Their Oddelek, Razrednik, Predmet to uro and Profesor fill in from the student's timetable for the presentation's day/hour (`v_presenter`).
- Number of presenters and alternatives per class is configurable (the sheet had 4 presenters and 3 alternatives fixed).
- Every alternative works when chosen (the sheet's formulas ignored "Alternativa 3").
- Status gets a "Samo en predavatelj" result where the sheet's IFS fell through to the wrong text.
- Teacher names must exist in the Profesorji list (enforced; duplicates are rejected instead of highlighted).
