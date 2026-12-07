// The round's settings (table `setting`, key → text) on a given connection, and which of them a new round copies.
// No imports, so migrations (src/db.js, src/days.js) and the round module can use it alike; src/store.js wraps it for
// the current request's round (setting() / putSetting()).
//
// Keys: max_periods, max_alternatives, max_presenters (Omejitve) · language (content language) · start_date / end_date
// (the period, Dnevi) · email_signature, email_from (Emaili) · discord_webhook, discord_time, discord_last_sent (Discord)

// Value of a setting, null when not set (an empty text counts as not set)
export const getSetting = (conn, key) => conn.prepare('SELECT value FROM setting WHERE key = ?').get(key)?.value || null;

// Store a setting; null or '' deletes it
export function setSetting(conn, key, value) {
  if (value === null || value === undefined || value === '') conn.prepare('DELETE FROM setting WHERE key = ?').run(key);
  else conn.prepare('INSERT INTO setting(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value));
}

// A new round copies every setting of its source round except these:
export const NEVER_COPIED = ['discord_last_sent'];   // that round's own daily message
// … and these groups only when the new round wizard keeps them ticked (POST /api/rounds { signature, sender, discord })
export const OPTIONAL_SETTINGS = {
  signature: ['email_signature'],
  sender: ['email_from'],
  discord: ['discord_webhook', 'discord_time'],
};
