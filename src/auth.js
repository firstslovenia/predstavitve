// Who is using the app: the login of the reverse proxy's Basic auth (the app has no login of its own), and whether that
// user is an admin (ADMIN_USERS). The password is never checked here: the proxy already did that. Only trustworthy
// because the app is reachable through the proxy alone (it publishes no ports).
//   - AUTH_USER_HEADER (e.g. X-Remote-User): the proxy puts the user name in this header (it must overwrite whatever
//     the browser sent, e.g. nginx `proxy_set_header X-Remote-User $remote_user;`). Checked first when set.
//   - otherwise the user name of an `Authorization: Basic …` header (the proxy has to pass it on to the app; Nginx Proxy
//     Manager: access list → "Pass Auth to Host").
//   - ADMIN_USERS: comma-separated user names (case ignored); `*` makes everyone an admin, even without a login
//     (only for local development).
import { AsyncLocalStorage } from 'node:async_hooks';

const context = new AsyncLocalStorage();
const USER_HEADER = (process.env.AUTH_USER_HEADER || '').trim().toLowerCase();
const ADMINS = (process.env.ADMIN_USERS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);

export function userOf(req) {
  if (USER_HEADER) {
    const v = String(req.headers[USER_HEADER] || '').trim();
    if (v) return v;
  }
  const m = /^Basic\s+(\S+)/i.exec(req.headers.authorization || '');
  if (!m) return null;
  const login = Buffer.from(m[1], 'base64').toString('utf8');
  const user = login.includes(':') ? login.slice(0, login.indexOf(':')).trim() : '';
  return user || null;
}
export const adminUser = user => ADMINS.includes('*') || (!!user && ADMINS.includes(user.toLowerCase()));

export const withUser = (req, fn) => { const user = userOf(req); return context.run({ user, admin: adminUser(user) }, fn); };
export const currentUser = () => context.getStore() || { user: null, admin: ADMINS.includes('*') };
