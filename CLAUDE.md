# CLAUDE.md

Webapp for planning the FIRST Slovenia class presentations (which class presents when, who presents, who still needs
an excuse). It replaced the spreadsheet "Predstavitve po razredih 2026 - december.xlsx". Live at https://urnik.firstslo.si.
README.md describes the features, pages and API in detail; read it before larger changes.

## Working with the user
- The user writes Slovenian: answer in Slovenian. The UI text is Slovenian; code, comments, commits and README are English.
- Commit / push only when asked. Commit footer: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- No pull requests for this project: commit and push straight to `master`.
- Never commit databases (`data/`, `*.db`) or `db/seed.sql` (the school's real data). Don't put server IPs, passwords
  or personal data in the repo.
- The user's own dev server may be running on port 3000: test on another port (`PORT=3013 npm start`) and stop only
  the process you started (by its PID, never `pkill -f node`).

## Stack and rules
- Node 22.13+ (Docker: node:24-alpine), plain `node:http`, `node:sqlite`, vanilla JS ES modules, plain HTML tables.
- **No npm dependencies and no build step.** Keep it that way.
- `npm start` → http://localhost:3000. `npm run db:reset` deletes the first round's database.
- There is no test suite: verify API changes with curl / small node scripts against a copy of a real database
  (e.g. `DB_PATH=<scratch>/test.db PORT=3013 npm start`), and UI changes in the browser (no console errors).
- Test UI/CSS changes in Firefox too, not only Chromium. If Firefox is missing, install it for Playwright
  (`npx playwright install firefox`) and check the change there as well.

## Layout
```
server.js            static files from public/, /api/… run inside the request's round (X-Round header / ?round=)
src/config.js        paths (DB_PATH, data/, backups/), time helpers
src/db.js            schema loading, migrations (DATA_STEPS), import checks, round_info
src/rounds.js        one SQLite file per round, AsyncLocalStorage: inRound / currentDb
src/http.js          route(), dispatch(), HttpError, input converters (text, int, bool, hhmm, color, …)
src/store.js         q() / one() / tx() on the current round's database, settings
src/presenters.js    adding presenters, "manjkam" (willing students)
src/vsync.js         v.sync.si timetables (easistent-tt API)
src/timetablecheck.js daily Discord message: the day's slots compared with v.sync.si (only reports)
src/sanitize.js      e-mail signature HTML → safe subset (allowlist), HTML → text
src/razredniki.js    razredniki detected from RUR (v.sync.si / imported timetables) and classmates
src/routes/*.js      setup (meta, rounds, Nastavitve), classes, students, reports, checklist, emails
db/schema.sql        tables + views (v_class_slot, v_presenter_base, v_class, v_presenter); sets PRAGMA user_version
public/js/main.js    hash router, round switcher, theme
public/js/{dom,api,meta}.js   el() helper, fetch wrapper + prefs, shared meta / colours / grid
public/js/pages/*.js one module per page
```

## Database changes
- Change `db/schema.sql` and bump `PRAGMA user_version` (now 8).
- Generic migration (`src/db.js`): old tables are renamed, the schema is recreated, matching columns are copied
  (each table is emptied first, so schema default rows don't clash). Data that must be transformed goes in
  `DATA_STEPS[newVersion]`, which runs when migrating from an older version. A backup goes to `data/backups/` first.
- Existing production databases must keep working: test the migration on a copy of an older `.db`.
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
