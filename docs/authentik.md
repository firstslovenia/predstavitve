# Login with Authentik

The app has no login of its own. **Authentik** logs people in, and **Nginx Proxy Manager** (NPM) asks Authentik on every
request (forward auth). NPM then passes the user to the app in headers (`X-authentik-username`, `X-authentik-groups`,
`X-authentik-email`). Members of the Authentik group `predstavitve-admins` are admins in the app.

Setup used here: a Debian 13 server with Docker, Portainer and NPM on the shared Docker network `proxy` (as in the
README). Replace `auth.firstslo.si` with the domain you want for Authentik. Checked against the Authentik docs for
version 2026.11 ([Docker Compose install](https://docs.goauthentik.io/install-config/install/Docker-compose/),
[NPM / nginx forward auth](https://docs.goauthentik.io/add-secure-apps/providers/proxy/server_nginx/),
[proxy provider headers](https://docs.goauthentik.io/add-secure-apps/providers/proxy/)).

Nothing breaks before the switch: until the env variables below are set, the app keeps using Basic auth as before.

## 1. DNS

An `A` record `auth.firstslo.si` → the server's IP (Cloudflare: DNS only, grey cloud), like the app's own domain.

## 2. Secrets (once)

On any Linux machine (Debian 13 has `openssl`; `sudo apt install openssl` if not):

```sh
openssl rand -base64 36 | tr -d '\n'; echo    # → PG_PASS
openssl rand -base64 60 | tr -d '\n'; echo    # → AUTHENTIK_SECRET_KEY
```

Keep both (password manager). Never change them later: the database and sessions depend on them.

## 3. Authentik stack in Portainer

Portainer → Stacks → **Add stack** → name `authentik` → **Web editor**, paste this. It is Authentik's official
`compose.yml` (2026.11: PostgreSQL + server + worker, Redis is no longer needed) with two changes: no ports are published
(NPM reaches it on the `proxy` network) and named volumes instead of folders.

```yaml
services:
  postgresql:
    image: docker.io/library/postgres:16-alpine
    restart: unless-stopped
    labels:
      - wud.watch=false     # What's Up Docker must not update it to a new major version (18+ can't read this volume)
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -d $${POSTGRES_DB} -U $${POSTGRES_USER}"]
      start_period: 20s
      interval: 30s
      retries: 5
      timeout: 5s
    environment:
      POSTGRES_DB: authentik
      POSTGRES_USER: authentik
      POSTGRES_PASSWORD: ${PG_PASS:?database password required}
    volumes:
      - authentik-db:/var/lib/postgresql/data

  server:
    image: ghcr.io/goauthentik/server:${AUTHENTIK_TAG:-2026.11.0}
    container_name: authentik-server      # NPM forwards to http://authentik-server:9000
    command: server
    restart: unless-stopped
    shm_size: 512mb
    environment: &ak-env
      AUTHENTIK_POSTGRESQL__HOST: postgresql
      AUTHENTIK_POSTGRESQL__NAME: authentik
      AUTHENTIK_POSTGRESQL__USER: authentik
      AUTHENTIK_POSTGRESQL__PASSWORD: ${PG_PASS}
      AUTHENTIK_SECRET_KEY: ${AUTHENTIK_SECRET_KEY:?secret key required}
    volumes:
      - authentik-data:/data
      - authentik-templates:/templates
    depends_on:
      postgresql:
        condition: service_healthy
    networks: [default, proxy]

  worker:
    image: ghcr.io/goauthentik/server:${AUTHENTIK_TAG:-2026.11.0}
    command: worker
    restart: unless-stopped
    shm_size: 512mb
    user: root
    environment: *ak-env
    volumes:
      - authentik-data:/data
      - authentik-certs:/certs
      - authentik-templates:/templates
    depends_on:
      postgresql:
        condition: service_healthy

volumes:
  authentik-db:
  authentik-data:
  authentik-certs:
  authentik-templates:

networks:
  proxy:
    external: true
```

Under **Environment variables** add `PG_PASS` and `AUTHENTIK_SECRET_KEY` (from step 2) → **Deploy the stack**.
The first start takes a minute or two (database migrations).

Keep `postgres:16-alpine`: PostgreSQL 18+ images keep their data in `/var/lib/postgresql` (not `…/data`) and refuse to
start on a volume made by 16 ("there appears to be PostgreSQL data in /var/lib/postgresql/data"). Moving to a newer
PostgreSQL needs a dump / restore (see Authentik's upgrade notes), not just a new tag.

(The official file also mounts `/var/run/docker.sock` into the worker; that is only for outposts Authentik deploys
itself. We use the embedded outpost, so it is left out.)

**Update Authentik later:** change `AUTHENTIK_TAG` (stack env variable) to the new version → Update the stack. Read the
release notes first, and don't skip major versions.

## 4. NPM proxy host for Authentik

NPM → Hosts → Proxy Hosts → **Add Proxy Host**:

- Domain: `auth.firstslo.si`, Scheme `http`, Forward Hostname `authentik-server`, Port `9000`
- **Websockets Support**: on (Authentik needs it), Block Common Exploits: on
- SSL: Request a new certificate, Force SSL, HTTP/2

## 5. First login

Open `https://auth.firstslo.si/if/flow/initial-setup/` (the trailing `/` matters) and set the password of the admin user
`akadmin`. Open the admin interface from this domain the first time: the embedded outpost takes its URL from it.

Check: Applications → Outposts → **authentik Embedded Outpost** → edit → in the configuration `authentik_host` must be
`https://auth.firstslo.si/` (a full URL). Fix it if not.

## 6. Group and users

- Directory → Groups → **Create**: name `predstavitve-admins`.
- Directory → Users → **Create** for each person (or let them set a password via a recovery link: user → **Create
  recovery link**). Add admins to `predstavitve-admins` (user → Groups → Add to existing group).

## 7. Provider + application (one per domain)

Applications → Applications → **Create with provider**:

1. Application: name `Predstavitve`, slug `predstavitve`.
2. Provider type: **Proxy Provider**.
3. Mode **Forward auth (single application)**, External host `https://urnik.firstslo.si`. Authorization flow: the
   default (`default-provider-authorization-implicit-consent`).
4. (Optional) Bindings: bind the application to a group if only its members may open the app. Without a binding every
   Authentik user can open it.
5. Submit.

Then Applications → Outposts → **authentik Embedded Outpost** → edit → move `Predstavitve` to the selected applications
→ Update.

**Staging:** the same again for the staging domain (application `Predstavitve staging`, external host
`https://STAGING_DOMAIN`), also added to the embedded outpost.

## 8. NPM: forward auth on the app

NPM → the app's proxy host (`urnik.firstslo.si` → `http://predstavitve:3000`) → edit:

**Details:** Access List → **Publicly Accessible** (Authentik replaces the Basic auth access list).

**Custom Locations → Add location:** location `/`, Scheme `http`, Forward Hostname `predstavitve`, Port `3000` (the
same as the proxy host; staging: `predstavitve-staging`). Click the ⚙ (gear) and paste (no `location` block, no
`proxy_pass`, NPM adds those):

```nginx
auth_request     /outpost.goauthentik.io/auth/nginx;
error_page       401 = @goauthentik_proxy_signin;
auth_request_set $auth_cookie $upstream_http_set_cookie;
add_header       Set-Cookie $auth_cookie;
auth_request_set $authentik_username $upstream_http_x_authentik_username;
auth_request_set $authentik_groups $upstream_http_x_authentik_groups;
auth_request_set $authentik_email $upstream_http_x_authentik_email;
proxy_set_header X-authentik-username $authentik_username;
proxy_set_header X-authentik-groups $authentik_groups;
proxy_set_header X-authentik-email $authentik_email;
proxy_set_header Authorization "";
```

The `proxy_set_header` lines always overwrite whatever the browser sent, so nobody can fake these headers. (The last
line drops any Basic auth header, so the old fallback can't be used either.)

**Advanced** tab:

```nginx
proxy_buffers 8 16k;
proxy_buffer_size 32k;
port_in_redirect off;

set $ak_http_host $http_host;
if ($ak_http_host = "") {
  set $ak_http_host $host;
}

# requests to /outpost.goauthentik.io go to Authentik without a login
location /outpost.goauthentik.io {
  proxy_pass http://authentik-server:9000/outpost.goauthentik.io;
  proxy_set_header Host $ak_http_host;
  proxy_set_header X-Original-URL $scheme://$ak_http_host$request_uri;
  add_header Set-Cookie $auth_cookie;
  auth_request_set $auth_cookie $upstream_http_set_cookie;
  proxy_pass_request_body off;
  proxy_set_header Content-Length "";
}

# not logged in (401) → Authentik's login page
location @goauthentik_proxy_signin {
  internal;
  add_header Set-Cookie $auth_cookie;
  return 302 /outpost.goauthentik.io/start?rd=$scheme://$ak_http_host$request_uri;
}
```

Save. Opening `https://urnik.firstslo.si` now shows Authentik's login page. Log out: `https://urnik.firstslo.si/outpost.goauthentik.io/sign_out`.

## 9. App env variables

Portainer → stack `predstavitve` (and the staging stack) → Environment variables:

| Variable | Value |
|---|---|
| `AUTH_USER_HEADER` | `X-authentik-username` |
| `AUTH_GROUPS_HEADER` | `X-authentik-groups` |
| `AUTH_EMAIL_HEADER` | `X-authentik-email` |
| `ADMIN_GROUPS` | `predstavitve-admins` |
| `ADMIN_USERS` | optional: extra admins by Authentik user name, comma-separated |

→ **Update the stack** (or Pull and redeploy). Check: `https://urnik.firstslo.si/api/me` shows your user name, groups and
`"admin": true`. Staging's `?admin=false` still works as before.

## Optional: shared secret

The app trusts these headers only because it is reachable through NPM alone (the container publishes no ports: never add
`ports:` to the app's compose file). For an extra check, make up a long random value (`openssl rand -hex 32`) and:

- add `proxy_set_header X-Proxy-Secret "<value>";` to the Custom Location's ⚙ snippet in NPM,
- set `AUTH_PROXY_SECRET=<value>` on the app's stack.

The app then answers 403 to every request without it (the container's own health check still works).

## Going back

Remove `AUTH_USER_HEADER` / `AUTH_GROUPS_HEADER` from the stack and put the Basic auth access list back on the proxy
host: the app uses the Basic auth user name again (`ADMIN_USERS`).
