# Predstavitve po razredih

Webapp for planning the FIRST Slovenia class presentations: which class presents when, who presents, who still needs
an excuse. It replaced the spreadsheet "Predstavitve po razredih 2026 - december.xlsx".

Node 22.13+ (plain `http`, built-in `node:sqlite`) + vanilla JS. No npm dependencies, no build step.

*Slovensko:* [README.sl.md](README.sl.md).

## What it does

- **Termini, Minili termini, Urnik** — pick each class's slot (filled from v.sync.si), let the app suggest a schedule from the students' J / manjkam, see what is running now and what is done.
- **Predstavitve, Dijaki, Kdo lahko manjka** — presenters, student timetables (imported from v.sync.si), who is willing to miss an hour.
- **Opravičevanje, Urnik profesorja, Manjkajoča opravičila** — tables to copy into excuse e-mails.
- **Checklist, Emaili** — which teachers to write to, e-mail templates, drafts for Thunderbird.
- **Discord** — every morning the day's presentations are posted to a Discord webhook.
- **Runde** — each round (e.g. December 2026) is its own database; a new one is made with the **Nova runda** wizard (name, days, what to copy from an earlier round). **Nastavitve** holds teachers, classes, days, period times.

## Languages

The app speaks **Slovenian** (default) and **English**:

- **Page language** — 🌐 in the header, kept per browser. Server messages follow it.
- **Content language** — per round in Nastavitve → Runde in baza (Settings → Rounds and database): Discord messages, day
  names (`WEDNESDAY 2 Dec`), default e-mail templates and the tables in e-mails.

Texts are written in Slovenian in the code and translated in `public/js/i18n-en.js` (pages) and `src/i18n-en.js`
(server). `npm run i18n:check` lists texts that have no English yet.

## Run locally

```sh
npm start        # http://localhost:3000
```

- Data lives in `data/` (one SQLite file per round + `backups/`). `DB_PATH=/path/to/file.db npm start` puts it elsewhere.
- A new database starts empty (or from `db/seed.sql`, which is not in git): add data in Nastavitve or import a `.db` there.
- `npm run db:reset` deletes the first round's database.
- `npm test` runs the API tests (no install needed); `npm install && npx playwright install chromium firefox && npm run test:e2e`
  runs the browser tests. GitHub Actions runs both on every push.

## Deploy (Docker / Portainer)

The stack is just the app on the shared Docker network `proxy`; **Nginx Proxy Manager** (its own stack) serves it over HTTPS.
Port 3000 is not published.

1. **DNS:** an `A` record `DOMAIN` → the server's IP (Cloudflare: DNS only, grey cloud).
2. Once per server: `docker network create proxy`.
3. **Portainer:** Stacks → Add stack → Repository: `https://github.com/firstslovenia/predstavitve`,
   reference `refs/heads/release`, compose path `docker-compose.yml` → Deploy.
4. **Nginx Proxy Manager:** Proxy Host `DOMAIN` → `http://predstavitve:3000`, SSL: new certificate, Force SSL, HTTP/2.
5. **Update:** stack → **Pull and redeploy**.
6. **Login:** [docs/authentik.md](docs/authentik.md) (Authentik in front of the app, admins by group).

Volume `predstavitve-data` holds all databases and backups: **keep it**. The image has no data, so on first start import
a `.db` in Nastavitve.

**Staging:** `master` = staging, `release` = production. A second stack from `refs/heads/master` with
`docker-compose.staging.yml` (container `predstavitve-staging`, volume `predstavitve-staging-data`). Set its
`DISCORD_WEBHOOK_URL` stack variable to a test channel; staging never posts to the webhook stored in a database.

## Environment variables

| Variable | Use |
|---|---|
| `PORT` | HTTP port (default 3000) |
| `DB_PATH` | first round's database file (default `data/predstavitve.db`) |
| `TZ` | time zone for the daily Discord message and Minili termini (Docker: Europe/Ljubljana) |
| `DISCORD_WEBHOOK_URL` | fallback webhook when Nastavitve has none; the only one used on staging |
| `STAGING=1` | staging mode (red header, simulated time with `?time=…`, `[STAGING]` Discord messages) |
| `ADMIN_USERS` | comma-separated user names that are admins (SQL page, J / opr., Uvozi bazo, full Kdo lahko manjka); `*` = everyone (local only) |
| `ADMIN_GROUPS` | comma-separated groups whose members are admins (Authentik: `predstavitve-admins`) |
| `AUTH_USER_HEADER` | header in which the reverse proxy sends the logged-in user (Authentik: `X-authentik-username`); otherwise the user name from the `Authorization` header (Nginx Proxy Manager Basic auth, Pass Auth to Host) |
| `AUTH_GROUPS_HEADER` / `AUTH_EMAIL_HEADER` | headers with the user's groups / e-mail (Authentik: `X-authentik-groups` / `X-authentik-email`) |
| `AUTH_PROXY_SECRET` | optional: only requests that carry it in `X-Proxy-Secret` (set by the proxy) are served |
