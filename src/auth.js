// Who is using the app and whether they are an admin. The app has no login of its own: the reverse proxy in front of it
// logs the user in (Authentik forward auth, or Basic auth of Nginx Proxy Manager) and tells the app who it is in request
// headers. Passwords are never checked here. Trusting these headers is only safe because the app is reachable through
// the proxy alone (the container publishes no ports); AUTH_PROXY_SECRET adds a check that a request came through it.
//   - AUTH_USER_HEADER (Authentik: X-authentik-username; nginx: e.g. X-Remote-User): the header with the user name. The
//     proxy must set / overwrite it on every request (Authentik's NPM snippet does: proxy_set_header). Checked first.
//   - AUTH_GROUPS_HEADER (Authentik: X-authentik-groups): the user's groups, separated by | (or ,). Only read when the user
//     came from AUTH_USER_HEADER, so a Basic auth setup that doesn't overwrite it can't be fooled with a made-up header.
//   - AUTH_EMAIL_HEADER (Authentik: X-authentik-email): the user's e-mail (shown in GET /api/me, nothing depends on it).
//   - otherwise (fallback, the old setup) the user name of an `Authorization: Basic …` header (Nginx Proxy Manager:
//     access list → "Pass Auth to Host").
//   - ADMIN_USERS: comma-separated user names (case ignored); `*` makes everyone an admin, even without a login
//     (only for local development). ADMIN_GROUPS (or ADMIN_GROUP): comma-separated groups whose members are admins
//     (e.g. predstavitve-admins). A user is an admin when either matches.
//   - AUTH_PROXY_SECRET (optional): the proxy adds it to every request in AUTH_PROXY_SECRET_HEADER (default
//     X-Proxy-Secret, NPM: proxy_set_header X-Proxy-Secret "…";); any other request gets 403 (except from inside the
//     container itself: the Docker health check).
//   - staging only (STAGING=1): a page opened with ?admin=false sends `X-Sim-Admin: false` (or the request has
//     ?admin=false) and that request runs as a non-admin (`admin_simulated: true`), to try the app as others see it.
//     Production ignores both.
import { AsyncLocalStorage } from 'node:async_hooks';
import { timingSafeEqual } from 'node:crypto';
import { STAGING } from './config.js';

const context = new AsyncLocalStorage();
const header = name => (process.env[name] || '').trim().toLowerCase();
const list = s => (s || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
const USER_HEADER = header('AUTH_USER_HEADER');
const GROUPS_HEADER = header('AUTH_GROUPS_HEADER');
const EMAIL_HEADER = header('AUTH_EMAIL_HEADER');
const ADMINS = list(process.env.ADMIN_USERS);
const ADMIN_GROUPS = list([process.env.ADMIN_GROUPS, process.env.ADMIN_GROUP].filter(Boolean).join(','));
const SECRET = process.env.AUTH_PROXY_SECRET || '';
const SECRET_HEADER = header('AUTH_PROXY_SECRET_HEADER') || 'x-proxy-secret';

const headerValue = (req, name) => name ? String(req.headers[name] || '').trim() : '';

// { user, groups, email } of a request (user null = nobody logged in)
export function identityOf(req) {
  const user = headerValue(req, USER_HEADER);
  if (user) {
    const groups = headerValue(req, GROUPS_HEADER).split(/[|,]/).map(g => g.trim()).filter(Boolean);
    return { user, groups, email: headerValue(req, EMAIL_HEADER) || null };
  }
  const m = /^Basic\s+(\S+)/i.exec(req.headers.authorization || '');
  if (!m) return { user: null, groups: [], email: null };
  const login = Buffer.from(m[1], 'base64').toString('utf8');
  const name = login.includes(':') ? login.slice(0, login.indexOf(':')).trim() : '';
  return { user: name || null, groups: [], email: null };
}
export const userOf = req => identityOf(req).user;

export const adminUser = (user, groups = []) => ADMINS.includes('*')
  || (!!user && (ADMINS.includes(user.toLowerCase()) || groups.some(g => ADMIN_GROUPS.includes(g.toLowerCase()))));

// AUTH_PROXY_SECRET: did the request come through the proxy? (always true when no secret is set)
const LOCAL = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
export function fromProxy(req) {
  if (!SECRET) return true;
  if (LOCAL.has(req.socket?.remoteAddress)) return true;
  const got = Buffer.from(String(req.headers[SECRET_HEADER] || ''));
  const want = Buffer.from(SECRET);
  return got.length === want.length && timingSafeEqual(got, want);
}

const simNonAdmin = (req, url) =>
  STAGING && /^(false|0|no)$/i.test(String(req.headers['x-sim-admin'] ?? url?.searchParams.get('admin') ?? '').trim());

export const withUser = (req, fn, url) => {
  const { user, groups, email } = identityOf(req);
  const simulated = simNonAdmin(req, url);
  // email / groups only when the proxy sent them (Authentik), so GET /api/me stays { user, admin } for Basic auth
  return context.run({ user, ...(email ? { email } : {}), ...(groups.length ? { groups } : {}),
    admin: !simulated && adminUser(user, groups), ...(simulated ? { admin_simulated: true } : {}) }, fn);
};
export const currentUser = () => context.getStore() || { user: null, admin: ADMINS.includes('*') };
