// Shared helpers: database, roles, settings, keyboards, post rendering, publishing.

import { tg, esc, now, fmtDate } from './tg.js';
import { t } from './i18n.js';
import { categoryByKey, hashtag, priceText, subcatByKey, subcatTag } from './data.js';

export { tg, esc, now, fmtDate, t };
export { adNo } from './i18n.js';
import { adNo as padNo } from './i18n.js';

export const DAY = 86400;
export const AD_LIFETIME = 30 * DAY;
export const LIMIT_PER_DAY = 1;
export const LIMIT_ACTIVE = 5;
export const MAX_PHOTOS = 3;

// Програма «Більше оголошень»: кожне зараховане запрошення = +1 оголошення на добу (максимум 10).
// Решта бонусів відкривається на рубежах 5 / 15 / 30 запрошень.
export const MAX_PER_DAY = 10;
export const LEVELS = [
  { level: 0, need: 0,  active: 5,  days: 30 },
  { level: 1, need: 1,  active: 8,  days: 30 },
  { level: 2, need: 5,  active: 12, days: 45, star: true },
  { level: 3, need: 15, active: 16, days: 60, star: true, priority: true },
  { level: 4, need: 30, active: 20, days: 60, star: true, priority: true, bump: true },
];
export const ADMIN_REFS_NEEDED = 10;

export async function refCount(env, uid, track, status = 'counted') {
  const r = await env.DB.prepare('SELECT COUNT(*) AS n FROM referrals WHERE inviter_id = ? AND track = ? AND status = ?')
    .bind(uid, track, status).first();
  return r ? r.n : 0;
}

export async function levelOf(env, uid) {
  const n = await refCount(env, uid, 'limits');
  let lv = LEVELS[0];
  for (const l of LEVELS) if (n >= l.need) lv = l;
  const out = { star: false, priority: false, bump: false, ...lv, n, perDay: Math.min(MAX_PER_DAY, 1 + n) };
  // Wheel prizes: "+3 оголошення на день" for 7 days and "⭐ зірка" for 30 days.
  try {
    const { results } = await env.DB.prepare(
      "SELECT kind FROM wheel_coupons WHERE user_id = ? AND status = 'active' AND until > ? AND kind IN ('plus3','star')"
    ).bind(uid, now()).all();
    if (results.some((r) => r.kind === 'plus3')) { out.perDay += 3; out.wheelPlus = true; }
    if (results.some((r) => r.kind === 'star')) { out.star = true; out.wheelStar = true; }
  } catch (e) { /* table not created yet */ }
  return out;
}

// ───────────────────────────── owner settings (⚙️ Налаштування) ─────────────────────────────

export const CFG_DEFAULTS = {
  ai_on: '1',            // нейромережа-модератор
  ai_mode: 'auto',       // auto = видаляти сама при впевненості ≥85%, review = усе спершу адмінам
  night_on: '1',         // нічний режим, коли квоту нейромережі вичерпано
  newbie_hours: '24',    // обмеження новачків, годин; 0 = вимкнено
  newbie_mode: 'mute',   // mute = новачок не пише зовсім, text = лише текст
  welcome_on: '1',       // привітання нових учасників
  weekly_post_on: '1',   // недільний пост у групу
  captcha_on: '1',       // заявки в групу з капчею
  wheel_on: '1',         // 🎡 колесо фортуни
  donate_enabled: '1',   // донати (з'являються лише після 5 000 підписників каналу)
};

export async function getCfg(env, key) {
  const v = await getSetting(env, 'cfg_' + key);
  return v == null ? CFG_DEFAULTS[key] : String(v);
}

export const setCfg = (env, key, value) => setSetting(env, 'cfg_' + key, String(value));

// ───────────────────────────── events for statistics ─────────────────────────────

export async function logEvent(env, type, userId = null, ref = null) {
  try {
    await env.DB.prepare('INSERT INTO events (type, user_id, ref, created_at) VALUES (?, ?, ?, ?)')
      .bind(type, userId, ref == null ? null : String(ref), now()).run();
  } catch (e) { console.log('event error', e); }
}

// Kyiv local time (EET/EEST) without relying on Intl time zones.
export function kyivDate(ts = now()) {
  const d = new Date(ts * 1000);
  const y = d.getUTCFullYear();
  const lastSunday = (month) => {
    const end = new Date(Date.UTC(y, month + 1, 0, 1));
    return Date.UTC(y, month, end.getUTCDate() - end.getUTCDay(), 1) / 1000;
  };
  const summer = ts >= lastSunday(2) && ts < lastSunday(9);
  return new Date((ts + (summer ? 3 : 2) * 3600) * 1000); // read with getUTC*
}
export const MUTE_BAN_THRESHOLD = 130; // годин: більше — вічний бан
export const LINK_RE = /(https?:\/\/|www\.|t\.me\/|telegram\.me\/|\.(com|net|org|ru|ua|pl|de)\b)/i;

// ───────────────────────────── schema (new tables are created automatically) ─────────────────────────────

let schemaReady = false;
export async function ensureSchema(env) {
  if (schemaReady) return;
  const stmts = [
    `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)`,
    `CREATE TABLE IF NOT EXISTS admins (user_id INTEGER PRIMARY KEY, added_at INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS reports (id INTEGER PRIMARY KEY AUTOINCREMENT, target_id INTEGER, ad_id INTEGER,
       reason TEXT NOT NULL, note TEXT, msg_link TEXT, reporters TEXT NOT NULL DEFAULT '[]', count INTEGER NOT NULL DEFAULT 1,
       status TEXT NOT NULL DEFAULT 'open', taken_by INTEGER, decision TEXT, decided_by INTEGER,
       card_chat TEXT, card_msg_id INTEGER, created_at INTEGER NOT NULL, closed_at INTEGER)`,
    `CREATE INDEX IF NOT EXISTS idx_reports_status ON reports(status, target_id)`,
    `CREATE TABLE IF NOT EXISTS report_events (reporter_id INTEGER NOT NULL, created_at INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS punishments (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, type TEXT NOT NULL,
       hours INTEGER, until INTEGER, reason TEXT, by_id INTEGER, report_id INTEGER, created_at INTEGER NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS idx_pun_user ON punishments(user_id, created_at)`,
    `CREATE TABLE IF NOT EXISTS applications (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, answers TEXT NOT NULL,
       status TEXT NOT NULL DEFAULT 'pending', decided_by INTEGER, card_msg_id INTEGER, created_at INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS join_requests (user_id INTEGER PRIMARY KEY, chat_id TEXT NOT NULL, answer TEXT NOT NULL,
       options TEXT NOT NULL, tries INTEGER NOT NULL DEFAULT 0, lang TEXT, created_at INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS violations (user_id INTEGER NOT NULL, created_at INTEGER NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS idx_viol_user ON violations(user_id, created_at)`,
    `CREATE TABLE IF NOT EXISTS ref_links (user_id INTEGER NOT NULL, track TEXT NOT NULL, invite_link TEXT NOT NULL,
       created_at INTEGER NOT NULL, PRIMARY KEY (user_id, track))`,
    `CREATE INDEX IF NOT EXISTS idx_ref_links_link ON ref_links(invite_link)`,
    `CREATE TABLE IF NOT EXISTS referrals (id INTEGER PRIMARY KEY AUTOINCREMENT, inviter_id INTEGER NOT NULL, track TEXT NOT NULL,
       invitee_id INTEGER NOT NULL UNIQUE, status TEXT NOT NULL DEFAULT 'pending', joined_at INTEGER NOT NULL, counted_at INTEGER)`,
    `CREATE INDEX IF NOT EXISTS idx_ref_inviter ON referrals(inviter_id, track, status)`,
    `CREATE TABLE IF NOT EXISTS channel_seen (user_id INTEGER PRIMARY KEY, first_seen INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS ref_blocked (user_id INTEGER PRIMARY KEY, created_at INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS bumps (ad_id INTEGER NOT NULL, user_id INTEGER NOT NULL, created_at INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS admin_log (id INTEGER PRIMARY KEY AUTOINCREMENT, admin_id INTEGER, action TEXT NOT NULL,
       target_id INTEGER, details TEXT, created_at INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS admin_cache (user_id INTEGER PRIMARY KEY, is_admin INTEGER NOT NULL, checked_at INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL, user_id INTEGER, ref TEXT,
       created_at INTEGER NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS idx_events_type ON events(type, created_at)`,
    `CREATE INDEX IF NOT EXISTS idx_events_user ON events(user_id, type)`,
    `CREATE TABLE IF NOT EXISTS member_days (user_id INTEGER NOT NULL, day INTEGER NOT NULL, msgs INTEGER NOT NULL DEFAULT 0,
       replies INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (user_id, day))`,
    `CREATE INDEX IF NOT EXISTS idx_member_days_day ON member_days(day)`,
    `CREATE TABLE IF NOT EXISTS group_invites (invitee_id INTEGER PRIMARY KEY, inviter_id INTEGER NOT NULL,
       status TEXT NOT NULL DEFAULT 'pending', created_at INTEGER NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS idx_group_inv ON group_invites(inviter_id, status)`,
    `CREATE TABLE IF NOT EXISTS ai_examples (id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL, created_at INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS ai_log (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, text TEXT, confidence INTEGER,
       reason TEXT, created_at INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS group_recent (user_id INTEGER NOT NULL, ts INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS suspects (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, kind TEXT NOT NULL, detail TEXT,
       related TEXT, status TEXT NOT NULL DEFAULT 'open', hits INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER)`,
    `CREATE INDEX IF NOT EXISTS idx_suspects_user ON suspects(user_id, kind)`,
    `CREATE TABLE IF NOT EXISTS report_strikes (user_id INTEGER NOT NULL, created_at INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS wheel_spins (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, week INTEGER NOT NULL, slot INTEGER NOT NULL,
       sector TEXT, prize TEXT NOT NULL, roll REAL, chance REAL, status TEXT NOT NULL DEFAULT 'done', note TEXT, created_at INTEGER NOT NULL,
       UNIQUE(user_id, week, slot))`,
    `CREATE TABLE IF NOT EXISTS wheel_coupons (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, kind TEXT NOT NULL, spin_id INTEGER,
       status TEXT NOT NULL, ad_id INTEGER, created_at INTEGER NOT NULL, expires_at INTEGER, starts_at INTEGER, until INTEGER, used_at INTEGER)`,
    `CREATE INDEX IF NOT EXISTS idx_wheel_coupons_user ON wheel_coupons(user_id, status)`,
    `CREATE TABLE IF NOT EXISTS wheel_fund_log (id INTEGER PRIMARY KEY AUTOINCREMENT, delta INTEGER NOT NULL, reason TEXT, created_at INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS wheel_wait (user_id INTEGER PRIMARY KEY, created_at INTEGER NOT NULL, notified INTEGER NOT NULL DEFAULT 0)`,
    `CREATE TABLE IF NOT EXISTS raffles (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, status TEXT NOT NULL, prizes TEXT NOT NULL,
       started_at INTEGER NOT NULL, ends_at INTEGER, ended_at INTEGER, created_by INTEGER)`,
    `CREATE TABLE IF NOT EXISTS raffle_tickets (id INTEGER PRIMARY KEY AUTOINCREMENT, raffle_id INTEGER NOT NULL, inviter_id INTEGER NOT NULL, invitee_id INTEGER NOT NULL,
       status TEXT NOT NULL, spin_id INTEGER, created_at INTEGER NOT NULL, UNIQUE(raffle_id, invitee_id))`,
    `CREATE INDEX IF NOT EXISTS idx_raffle_tickets_inv ON raffle_tickets(raffle_id, inviter_id, status)`,
    `CREATE TABLE IF NOT EXISTS raffle_wins (id INTEGER PRIMARY KEY AUTOINCREMENT, raffle_id INTEGER NOT NULL, user_id INTEGER NOT NULL, spin_id INTEGER,
       months INTEGER NOT NULL, invitee_id INTEGER, status TEXT NOT NULL, reason TEXT, card_chat TEXT, card_msg_id INTEGER, decided_by INTEGER,
       decided_at INTEGER, paid_at INTEGER, paid_how TEXT, created_at INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS raffle_shadow (user_id INTEGER PRIMARY KEY, reason TEXT, created_at INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS site_hits (k TEXT PRIMARY KEY, day INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS login_ips (ip TEXT NOT NULL, user_id INTEGER NOT NULL, day INTEGER NOT NULL, PRIMARY KEY (ip, user_id, day))`,
    `CREATE INDEX IF NOT EXISTS idx_group_recent ON group_recent(ts)`,
    `CREATE TABLE IF NOT EXISTS ideas (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, source TEXT NOT NULL DEFAULT 'bot',
       kind TEXT, text TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'new', card_chat TEXT, card_msg_id INTEGER, created_at INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS alerts (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, category TEXT, country TEXT,
       city TEXT, created_at INTEGER NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS idx_alerts_user ON alerts(user_id)`,
    `CREATE TABLE IF NOT EXISTS admin_out (user_id INTEGER PRIMARY KEY, at INTEGER NOT NULL, reason TEXT)`,
    `CREATE TABLE IF NOT EXISTS promos (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, text TEXT NOT NULL, photo TEXT,
       status TEXT NOT NULL DEFAULT 'pending', month TEXT NOT NULL, msg_id INTEGER, created_at INTEGER NOT NULL, decided_at INTEGER)`,
  ];
  await env.DB.batch(stmts.map((s) => env.DB.prepare(s)));
  // New column for ads sent as ready-made text (fails harmlessly if it already exists).
  try { await env.DB.prepare('ALTER TABLE ads ADD COLUMN kind TEXT').run(); } catch (e) { /* already there */ }
  try { await env.DB.prepare('ALTER TABLE ads ADD COLUMN star INTEGER NOT NULL DEFAULT 0').run(); } catch (e) { /* already there */ }
  try { await env.DB.prepare('ALTER TABLE users ADD COLUMN last_seen INTEGER').run(); } catch (e) { /* already there */ }
  try { await env.DB.prepare('ALTER TABLE reports ADD COLUMN msg_chat TEXT').run(); } catch (e) { /* already there */ }
  try { await env.DB.prepare('ALTER TABLE ads ADD COLUMN views INTEGER NOT NULL DEFAULT 0').run(); } catch (e) { /* already there */ }
  try { await env.DB.prepare('ALTER TABLE ads ADD COLUMN contact_clicks INTEGER NOT NULL DEFAULT 0').run(); } catch (e) { /* already there */ }
  try { await env.DB.prepare('ALTER TABLE reports ADD COLUMN msg_id INTEGER').run(); } catch (e) { /* already there */ }
  try { await env.DB.prepare('ALTER TABLE reports ADD COLUMN msg_text TEXT').run(); } catch (e) { /* already there */ }
  try { await env.DB.prepare('ALTER TABLE ads ADD COLUMN tags TEXT').run(); } catch (e) { /* already there */ }
  try { await env.DB.prepare('ALTER TABLE ads ADD COLUMN subcat TEXT').run(); } catch (e) { /* already there */ }
  for (const q of ['ALTER TABLE ads ADD COLUMN ckeys TEXT', 'ALTER TABLE ads ADD COLUMN dup_note TEXT',
    'ALTER TABLE users ADD COLUMN sess_ver INTEGER NOT NULL DEFAULT 0', 'ALTER TABLE reports ADD COLUMN anon INTEGER NOT NULL DEFAULT 0']) {
    try { await env.DB.prepare(q).run(); } catch (e) { /* already there */ }
  }
  try { await env.DB.prepare('ALTER TABLE ads ADD COLUMN checked_at INTEGER').run(); } catch (e) { /* already there */ }
  try { await env.DB.prepare('ALTER TABLE users ADD COLUMN photo_url TEXT').run(); } catch (e) { /* already there */ }
  try { await env.DB.prepare('ALTER TABLE users ADD COLUMN photo_at INTEGER').run(); } catch (e) { /* already there */ }
  // Team (update 23): roles, curators, activity. Existing admins become moderators, active from today.
  for (const q of ['ALTER TABLE admins ADD COLUMN role TEXT', 'ALTER TABLE admins ADD COLUMN curator TEXT',
    'ALTER TABLE admins ADD COLUMN by_bot INTEGER NOT NULL DEFAULT 0', 'ALTER TABLE admins ADD COLUMN last_active INTEGER',
    'ALTER TABLE admins ADD COLUMN warned_at INTEGER']) {
    try { await env.DB.prepare(q).run(); } catch (e) { /* already there */ }
  }
  // Update 27: prepayment pledge, "sold" answers, author pages, verified authors, report proofs.
  for (const q of ['ALTER TABLE ads ADD COLUMN no_prepay INTEGER NOT NULL DEFAULT 0', 'ALTER TABLE ads ADD COLUMN sold_via TEXT',
    'ALTER TABLE ads ADD COLUMN sold_at INTEGER', 'ALTER TABLE users ADD COLUMN pub_id TEXT',
    'ALTER TABLE users ADD COLUMN verify_block INTEGER NOT NULL DEFAULT 0', 'ALTER TABLE reports ADD COLUMN photos TEXT',
    'ALTER TABLE ads ADD COLUMN map_mode TEXT', 'ALTER TABLE ads ADD COLUMN bump_lock INTEGER', 'ALTER TABLE ads ADD COLUMN map_addr TEXT', 'ALTER TABLE ads ADD COLUMN lat REAL', 'ALTER TABLE ads ADD COLUMN lon REAL']) {
    try { await env.DB.prepare(q).run(); } catch (e) { /* already there */ }
  }
  try { await env.DB.prepare('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_pub ON users(pub_id)').run(); } catch (e) { /* ok */ }
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS geo_cache (q TEXT PRIMARY KEY, lat REAL, lon REAL, at INTEGER NOT NULL)').run();
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS web_logins (token TEXT PRIMARY KEY, created_at INTEGER NOT NULL, user_id INTEGER,
    status TEXT NOT NULL DEFAULT 'new', vh TEXT, ua TEXT, country TEXT)`).run();
  if (!(await getSetting(env, 'team_v1'))) {
    await env.DB.prepare("UPDATE admins SET role = 'mod', last_active = ? WHERE role IS NULL").bind(now()).run();
    await setSetting(env, 'team_v1', String(now()));
  }
  // One-time: remove all test ads and start numbering from #00000001 (owner's decision, update 11).
  if (!(await getSetting(env, 'reset_ads_v1'))) {
    for (const q of ['DELETE FROM ads', 'DELETE FROM reports WHERE ad_id IS NOT NULL', 'DELETE FROM bumps',
      "DELETE FROM sqlite_sequence WHERE name = 'ads'"]) {
      try { await env.DB.prepare(q).run(); } catch (e) { console.log('reset', q, e.message); }
    }
    await setSetting(env, 'reset_ads_v1', String(now()));
  }
  schemaReady = true;
}

// ───────────────────────────── users, sessions, settings ─────────────────────────────

export async function upsertUser(env, from, { detect = true } = {}) {
  await env.DB.prepare(
    `INSERT INTO users (id, username, first_name, created_at, last_seen) VALUES (?1, ?2, ?3, ?4, ?4)
     ON CONFLICT(id) DO UPDATE SET username = ?2, first_name = ?3, last_seen = ?4`
  ).bind(from.id, from.username || null, from.first_name || '', now()).run();
  const user = await getUser(env, from.id);
  user.isOwner = isOwner(env, user.id);
  if (!user.isOwner && detect && !from.is_bot) await syncAdminStatus(env, user);
  user.isStaff = user.isOwner || (await isAdminId(env, user.id));
  return user;
}

// ───────────────────────────── automatic admin detection ─────────────────────────────

export const ADMIN_CMDS = [
  { command: 'start', description: 'Головне меню' },
  { command: 'ads', description: 'Оголошення на модерації' },
  { command: 'reports', description: 'Незавершені скарги' },
  { command: 'user', description: 'Картка користувача: /user @нік або ID' },
  { command: 'unban', description: 'Зняти бан або мут: /unban @нік або ID' },
  { command: 'log', description: 'Останні 20 рішень адмінів' },
  { command: 'promo', description: 'Пост про свій проєкт (раз на місяць)' },
];
export const OWNER_CMDS = [
  ...ADMIN_CMDS,
  { command: 'stats', description: 'Статистика спільноти' },
  { command: 'members', description: 'Статистика учасників' },
  { command: 'settings', description: 'Налаштування бота' },
  { command: 'applications', description: 'Заявки в адміни' },
  { command: 'team', description: 'Команда: ролі, куратори, активність' },
  { command: 'vote', description: 'Голосування в каналі адмінів' },
  { command: 'post', description: 'Новина в канал і групу' },
  { command: 'setup', description: 'Оновити службові пости і права' },
];

export const setStaffCommands = (env, uid, owner) =>
  tg(env, 'setMyCommands', { commands: owner ? OWNER_CMDS : ADMIN_CMDS, scope: { type: 'chat', chat_id: uid } });

const ADMIN_RECHECK = 10 * 60;      // адмінів перевіряємо раз на 10 хв
const MEMBER_RECHECK = 30 * 60;     // звичайних учасників — раз на 30 хв

// Checks the person's real status in the group, the channel and the admin channel.
// Returns { admin, conclusive, inAdminChat }.
export async function chatAdminStatus(env, uid) {
  const chats = [await groupId(env), env.CHANNEL_ID, env.ADMIN_CHAT_ID].filter(Boolean);
  let admin = false;
  let conclusive = chats.length > 0;
  let inAdminChat = false;
  for (const chatId of chats) {
    const r = await tg(env, 'getChatMember', { chat_id: chatId, user_id: uid });
    if (!r.ok) { conclusive = false; continue; }
    const s = r.result.status;
    if (s === 'administrator' || s === 'creator') admin = true;
    if (String(chatId) === String(env.ADMIN_CHAT_ID) && s !== 'left' && s !== 'kicked') inAdminChat = true;
  }
  return { admin, conclusive, inAdminChat };
}

// Keeps the bot's admin list in step with who is actually an admin in our chats.
export async function syncAdminStatus(env, user, force = false) {
  const cache = await env.DB.prepare('SELECT * FROM admin_cache WHERE user_id = ?').bind(user.id).first();
  const wait = cache && cache.is_admin ? ADMIN_RECHECK : MEMBER_RECHECK;
  if (!force && cache && cache.checked_at > now() - wait) return;

  const st = await chatAdminStatus(env, user.id);
  await env.DB.prepare(
    `INSERT INTO admin_cache (user_id, is_admin, checked_at) VALUES (?1, ?2, ?3)
     ON CONFLICT(user_id) DO UPDATE SET is_admin = ?2, checked_at = ?3`
  ).bind(user.id, st.admin ? 1 : 0, now()).run();

  const listed = await isAdminId(env, user.id);
  const lang = user.lang || 'ua';
  // Removed for inactivity or by the owner: not re-added just because Telegram still lists them as admin.
  const out = st.admin && !listed ? await env.DB.prepare('SELECT 1 AS x FROM admin_out WHERE user_id = ?').bind(user.id).first() : null;
  if (st.admin && !listed && !out) {
    await env.DB.prepare('INSERT INTO admins (user_id, added_at, last_active) VALUES (?1, ?2, ?2) ON CONFLICT(user_id) DO NOTHING').bind(user.id, now()).run();
    await setStaffCommands(env, user.id, false);
    await logAction(env, 0, 'admin_add', user.id, 'визначено автоматично');
    let link = '';
    if (!st.inAdminChat && env.ADMIN_CHAT_ID) {
      const r = await tg(env, 'createChatInviteLink', { chat_id: env.ADMIN_CHAT_ID, member_limit: 1, name: `admin ${user.id}` });
      if (r.ok) link = t(lang, 'admin_link', { link: r.result.invite_link });
    }
    await send(env, user.id, t(lang, 'admin_added', { link }), { reply_markup: mainMenu(lang, true) });
  } else if (!st.admin && listed && st.conclusive) {
    await env.DB.prepare('DELETE FROM admins WHERE user_id = ?').bind(user.id).run();
    await tg(env, 'deleteMyCommands', { scope: { type: 'chat', chat_id: user.id } });
    await logAction(env, 0, 'admin_remove', user.id, 'більше не адмін у чатах');
    await send(env, user.id, t(lang, 'admin_removed'), { reply_markup: mainMenu(lang, false) });
  }
}

export const getUser = (env, id) => env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();

export async function getSession(env, userId) {
  const row = await env.DB.prepare('SELECT * FROM sessions WHERE user_id = ?').bind(userId).first();
  return row ? { state: row.state, data: JSON.parse(row.data || '{}') } : { state: null, data: {} };
}

export async function setSession(env, userId, state, data) {
  await env.DB.prepare(
    `INSERT INTO sessions (user_id, state, data, updated_at) VALUES (?1, ?2, ?3, ?4)
     ON CONFLICT(user_id) DO UPDATE SET state = ?2, data = ?3, updated_at = ?4`
  ).bind(userId, state, JSON.stringify(data || {}), now()).run();
}

export const clearSession = (env, userId) => env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId).run();

export async function getSetting(env, key) {
  const r = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first();
  return r ? r.value : null;
}

export const setSetting = (env, key, value) =>
  env.DB.prepare('INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ?2')
    .bind(key, String(value)).run();

export const getAd = (env, id) => env.DB.prepare('SELECT * FROM ads WHERE id = ?').bind(id).first();

// ───────────────────────────── roles and log ─────────────────────────────

export const isOwner = (env, id) => String(id) === String(env.OWNER_ID);

export async function isAdminId(env, id) {
  const r = await env.DB.prepare('SELECT 1 AS x FROM admins WHERE user_id = ?').bind(id).first();
  return !!r;
}

export const isStaffId = async (env, id) => isOwner(env, id) || (await isAdminId(env, id));

export async function logAction(env, adminId, action, targetId, details = '') {
  await env.DB.prepare('INSERT INTO admin_log (admin_id, action, target_id, details, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(adminId, action, targetId || null, details, now()).run();
  // Every decision counts as activity (admins inactive for 30 days are removed automatically).
  if (adminId) await env.DB.prepare('UPDATE admins SET last_active = ?, warned_at = NULL WHERE user_id = ?').bind(now(), adminId).run();
}

export async function groupId(env) {
  return env.GROUP_ID || (await getSetting(env, 'group_id'));
}

// ───────────────────────────── keyboards and sending ─────────────────────────────

export function mainMenu(lang, staff = false) {
  const rows = [
    [{ text: t(lang, 'menu_new') }],
    [{ text: t(lang, 'menu_my') }, { text: t(lang, 'menu_report') }],
    [{ text: t(lang, 'menu_invite') }, { text: t(lang, 'menu_admin') }],
    [{ text: t(lang, 'menu_help') }, { text: t(lang, 'menu_idea') }],
  ];
  if (staff) rows.unshift([{ text: t(lang, 'menu_panel') }]);
  return { keyboard: rows, resize_keyboard: true, is_persistent: true };
}

export const menuFor = (env, user) => mainMenu(user.lang, !!user.isStaff);

export function navRow(lang, withBack = true) {
  const row = [];
  if (withBack) row.push({ text: t(lang, 'back'), callback_data: 'nav:back' });
  row.push({ text: t(lang, 'cancel'), callback_data: 'nav:cancel' });
  return row;
}

export function pairs(buttons, n = 2) {
  const rows = [];
  for (let i = 0; i < buttons.length; i += n) rows.push(buttons.slice(i, i + n));
  return rows;
}

export const send = (env, chatId, text, extra = {}) =>
  tg(env, 'sendMessage', { chat_id: chatId, text, disable_web_page_preview: true, ...extra });

export const sendHtml = (env, chatId, text, extra = {}) => send(env, chatId, text, { parse_mode: 'HTML', ...extra });

// ── Service chat «ВУС ✔» on the website: a copy of the bot's notifications (read-only for the person). ──
export const SYS_SQL = [
  `CREATE TABLE IF NOT EXISTS sys_notes (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, text TEXT NOT NULL, link TEXT, created_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_sys_notes ON sys_notes(user_id, id)`,
];
let sysReady = false;
export async function sysNote(env, uid, text, link = null) {
  try {
    if (!uid || Number(uid) < 0) return;
    if (!sysReady) { await env.DB.batch(SYS_SQL.map((q) => env.DB.prepare(q))); sysReady = true; }
    const clean = String(text || '').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim().slice(0, 2000);
    if (!clean) return;
    await env.DB.prepare('INSERT INTO sys_notes (user_id, text, link, created_at) VALUES (?, ?, ?, ?)').bind(Number(uid), clean, link, now()).run();
  } catch (e) { console.log('sysNote', e.message); }
}
// Service chat + push to the installed app. Returns how many devices got the push.
export async function sysPush(env, uid, text, link = null) {
  await sysNote(env, uid, text, link);
  const { sendPush, linkUrl } = await import('./site/push.js');
  return sendPush(env, uid, { title: 'ВУС', body: String(text || '').replace(/<[^>]+>/g, ''), url: linkUrl(link), tag: link || 'sys' });
}
// The same message in the bot, in the website's service chat and as a push. link: '/ad/123', '#cab', '#killall' or null.
// If the push reached the person's phone and the bot message has no buttons, the bot stays quiet (no double notices).
export async function sendSys(env, uid, text, extra = {}, link = null) {
  const pushed = await sysPush(env, uid, text, link);
  if (pushed > 0 && !(extra && extra.reply_markup)) return { ok: true, pushed };
  return send(env, uid, text, extra);
}

export const showMenu = (env, user, key = 'menu_hint') =>
  send(env, user.id, t(user.lang, key), { reply_markup: menuFor(env, user) });

export const removeButtons = (env, msg) =>
  tg(env, 'editMessageReplyMarkup', { chat_id: msg.chat.id, message_id: msg.message_id, reply_markup: { inline_keyboard: [] } });

export const answer = (env, cq, text, alert = false) =>
  tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, ...(text ? { text: String(text).slice(0, 190), show_alert: alert } : {}) });

export const whoName = (u) => (u ? (u.username ? '@' + u.username : u.first_name || String(u.id)) : '?');

export function userLabel(u, id) {
  if (!u) return `ID ${id}`;
  const name = esc(u.first_name || 'Користувач');
  const uname = u.username ? ` @${esc(u.username)}` : '';
  return `<a href="tg://user?id=${u.id}">${name}</a>${uname} (ID ${u.id})`;
}

// Finds a user by @username or numeric ID.
export async function findUser(env, query) {
  const q = String(query || '').trim();
  if (/^-?\d+$/.test(q)) return (await getUser(env, Number(q))) || { id: Number(q), first_name: '', username: null, unknown: true };
  const name = q.replace(/^@/, '').toLowerCase();
  if (!name) return null;
  return env.DB.prepare('SELECT * FROM users WHERE lower(username) = ?').bind(name).first();
}

// ───────────────────────────── post rendering ─────────────────────────────

// Keywords: comma-separated, a tag may have several words (joined with "_"), up to 10 × 25 chars.
export function normTags(input) {
  const out = [];
  for (let raw of String(input || '').split(',')) {
    const tag = raw.replace(/#/g, ' ').replace(/[^\p{L}\p{N}\s_-]/gu, ' ').trim().replace(/[\s_]+/g, '_').replace(/^[-_]+|[-_]+$/g, '').slice(0, 25);
    if (tag.length < 2 || !goodTag(tag)) continue;
    if (!out.some((x) => x.toLowerCase() === tag.toLowerCase())) out.push(tag);
    if (out.length >= 10) break;
  }
  return out;
}
// A phone number or other digits is not a keyword (e.g. "38068_718_0160").
function goodTag(tag) {
  if (/^[\d_+-]+$/.test(tag)) return false;
  return (tag.match(/\d/g) || []).length < 5;
}
export const tagList = (ad) => String((ad && ad.tags) || '').split(',').filter((x) => x && goodTag(x));
export const tagsLine = (ad) => tagList(ad).map((x) => '#' + x).join(' ');

// opts.album: links instead of buttons (Telegram albums can't have buttons).
// opts.more: the post shows only the first photo, link to all photos on the site.
export function buildPost(ad, env, opts = {}) {
  const cat = categoryByKey(ad.category);
  const tags = [hashtag(ad.country), hashtag(ad.city), cat ? '#' + cat.tag : '', subcatTag(ad.category, ad.subcat)].filter(Boolean).join(' ');
  const bot = env.BOT_USERNAME || 'vus_ua_bot';
  const userTags = tagsLine(ad);
  const footer = (userTags ? `🏷 ${esc(userTags)}\n\n` : '') + (ad.id ? `🔢 Оголошення #${padNo(ad.id)}\n` : '') +
    (ad.star ? '⭐ Активний учасник ВУС\n' : '') + (ad.no_prepay ? '✅ Без передоплати\n' : '') +
    (opts.more && ad.id && ad.on_site && env.SITE_URL ? `\n📷 <a href="${String(env.SITE_URL).replace(/\/$/, '')}/ad/${ad.id}">Усі фото (${opts.more})</a>\n` : '') +
    `\n➕ Подати своє оголошення безкоштовно: @${bot}` +
    (opts.album && ad.id ? `\n⚠️ <a href="https://t.me/${bot}?start=report_${ad.id}">Поскаржитися</a>` : '');

  // Ready-made text from the author.
  if (ad.kind === 'free') return `${tags}\n\n${esc(ad.body)}\n\n` + (ad.contact ? `📞 Контакт: ${esc(ad.contact)}\n\n` : '') + footer;

  const price = priceText(ad.price);
  const label = (cat && cat.pl && cat.pl.ua) || 'Ціна';
  return `${tags}\n\n<b>${esc(ad.title)}</b>\n\n` +
    (price ? `💰 ${label}: ${esc(price)}\n` : '') +
    `📍 Місце: ${esc(ad.city)}, ${esc(ad.country)}\n\n` +
    `${esc(ad.body)}\n\n` +
    (ad.contact ? `📞 Контакт: ${esc(ad.contact)}\n\n` : '') +
    footer;
}

export const plainLength = (html) => html.replace(/<[^>]+>/g, '').replace(/&(amp|lt|gt);/g, 'x').length;

export function channelKeyboard(env, adId) {
  const bot = env.BOT_USERNAME || 'vus_ua_bot';
  return {
    inline_keyboard: [[
      { text: '➕ Подати оголошення', url: `https://t.me/${bot}?start=new` },
      { text: '⚠️ Поскаржитися', url: `https://t.me/${bot}?start=report_${adId}` },
    ]],
  };
}

// Sends an ad to any chat. Returns { ids, kind, error }.
// Large photo preview above the text (the photo is served by the website at /img/<file_id>).
export const previewOpts = (env, fileId) => ({
  disable_web_page_preview: undefined,
  link_preview_options: { url: `${String(env.SITE_URL).replace(/\/$/, '')}/img/${encodeURIComponent(fileId)}`, prefer_large_media: true, show_above_text: true },
});

// The post text for the way the ad was published (used when editing it later).
export function postHtml(env, ad, kind) {
  const n = JSON.parse(ad.photos || '[]').length;
  if (kind === 'album') return buildPost(ad, env, { album: true });
  if (kind === 'preview' && n > 1) return buildPost(ad, env, { more: n });
  return buildPost(ad, env);
}

export async function sendPost(env, chatId, ad, keyboard) {
  const html = buildPost(ad, env);
  const photos = JSON.parse(ad.photos || '[]');
  const kbExtra = keyboard ? { reply_markup: keyboard } : {};
  const ids = [];
  let err = null;

  if (photos.length === 0) {
    const r = await sendHtml(env, chatId, html, kbExtra);
    if (r.ok) ids.push(r.result.message_id); else err = r.description;
    return { ids, kind: 'text', error: err };
  }

  const fits = plainLength(html) <= 1024;

  // One photo + text longer than a caption (1024): one text post with the photo as a large preview above the text.
  if (photos.length === 1 && !fits && env.SITE_URL) {
    const r = await sendHtml(env, chatId, html, { ...kbExtra, ...previewOpts(env, photos[0]) });
    if (r.ok) { ids.push(r.result.message_id); return { ids, kind: 'preview', error: null }; }
    err = r.description; // fall back to photo + text below
  }

  if (photos.length === 1 && fits) {
    const r = await tg(env, 'sendPhoto', { chat_id: chatId, photo: photos[0], caption: html, parse_mode: 'HTML', ...kbExtra });
    if (r.ok) ids.push(r.result.message_id); else err = r.description;
    return { ids, kind: 'photo', error: err };
  }

  // Several photos: always ONE post. An album with the text under the photos
  // (buttons become links, albums can't have buttons)…
  if (photos.length > 1) {
    const albumHtml = keyboard ? buildPost(ad, env, { album: true }) : html;
    if (plainLength(albumHtml) <= 1024) {
      const media = photos.map((p, i) => ({ type: 'photo', media: p, ...(i === 0 ? { caption: albumHtml, parse_mode: 'HTML' } : {}) }));
      const r = await tg(env, 'sendMediaGroup', { chat_id: chatId, media });
      if (r.ok) { r.result.forEach((m) => ids.push(m.message_id)); return { ids, kind: 'album', error: null }; }
      err = r.description;
    }
    // …or, when the text is too long for an album, one post with the first photo large
    // above the text and a link to all photos on the site.
    if (env.SITE_URL) {
      const moreHtml = ad.id ? buildPost(ad, env, { more: photos.length }) : html;
      const r = await sendHtml(env, chatId, moreHtml, { ...kbExtra, ...previewOpts(env, photos[0]) });
      if (r.ok) { ids.push(r.result.message_id); return { ids, kind: 'preview', error: null }; }
      err = r.description;
    }
  }

  // Last resort (should not happen): photo(s) first, text in a second message.
  if (photos.length === 1) {
    const r = await tg(env, 'sendPhoto', { chat_id: chatId, photo: photos[0] });
    if (r.ok) ids.push(r.result.message_id); else err = r.description;
  } else {
    const r = await tg(env, 'sendMediaGroup', { chat_id: chatId, media: photos.map((p) => ({ type: 'photo', media: p })) });
    if (r.ok) r.result.forEach((m) => ids.push(m.message_id)); else err = r.description;
  }
  const r = await sendHtml(env, chatId, html, kbExtra);
  if (r.ok) ids.push(r.result.message_id); else err = r.description;
  return { ids, kind: 'mixed', error: err };
}

export async function removeFromChannel(env, ad, { bumpedTo = null } = {}) {
  const ids = JSON.parse(ad.channel_msg_ids || '[]');
  if (!ids.length) return;
  let failed = false;
  for (const id of ids) {
    const r = await tg(env, 'deleteMessage', { chat_id: env.CHANNEL_ID, message_id: id });
    if (!r.ok && !/message to delete not found/i.test(r.description || '')) failed = true;
  }
  if (!failed) return;
  // Telegram lets bots delete channel posts only for 48 hours. After a bump the old post points to the new one.
  const html = bumpedTo
    ? `⬆️ <b>Оголошення піднято</b>\n\nАктуальна версія: ${postLink(env, bumpedTo)}`
    : '❌ <b>НЕАКТУАЛЬНО</b>\n\n' + postHtml(env, ad, ad.channel_kind);
  if (bumpedTo && ad.channel_kind !== 'text' && ad.channel_kind !== 'mixed' && ad.channel_kind !== 'preview') {
    await tg(env, 'editMessageCaption', { chat_id: env.CHANNEL_ID, message_id: ids[0], caption: html, parse_mode: 'HTML', reply_markup: { inline_keyboard: [] } });
    return;
  }
  if (ad.channel_kind === 'preview') {
    await tg(env, 'editMessageText', { chat_id: env.CHANNEL_ID, message_id: ids[0], text: html, parse_mode: 'HTML', ...previewOpts(env, JSON.parse(ad.photos || '[]')[0]) });
  } else if (ad.channel_kind === 'text' || ad.channel_kind === 'mixed') {
    await tg(env, 'editMessageText', { chat_id: env.CHANNEL_ID, message_id: ids[ids.length - 1], text: html, parse_mode: 'HTML', disable_web_page_preview: true });
  } else {
    await tg(env, 'editMessageCaption', { chat_id: env.CHANNEL_ID, message_id: ids[0], caption: html, parse_mode: 'HTML' });
  }
}

// Checks that published ads still exist in the channel (a post deleted there by hand is invisible to the bot).
// Silent check: the bot "re-sets" the same buttons on its own post. Nothing is sent anywhere, nobody is notified.
// Telegram answers "not modified" for a live post and "not found" for a deleted one. Each ad is checked about once an hour.
export async function checkChannelAds(env, limit = 10) {
  const { results } = await env.DB.prepare(
    "SELECT * FROM ads WHERE status = 'published' AND channel_msg_ids != '[]' AND COALESCE(checked_at, 0) < ? ORDER BY COALESCE(checked_at, 0) LIMIT ?"
  ).bind(now() - 3600, limit).all();
  let gone = 0;
  for (const ad of results) {
    const ids = JSON.parse(ad.channel_msg_ids || '[]');
    const msgId = ad.channel_kind === 'mixed' ? ids[ids.length - 1] : ids[0];
    const markup = ad.channel_kind === 'album' ? { inline_keyboard: [] } : channelKeyboard(env, ad.id);
    const r = await tg(env, 'editMessageReplyMarkup', { chat_id: env.CHANNEL_ID, message_id: msgId, reply_markup: markup });
    const d = r.description || '';
    const isGone = !r.ok && /message to edit not found|MESSAGE_ID_INVALID/i.test(d);
    if (isGone) {
      // A bump may have just replaced the post: only take the ad off if it still points to the vanished post.
      const res = await env.DB.prepare("UPDATE ads SET status = 'deleted', checked_at = ? WHERE id = ? AND status = 'published' AND channel_msg_ids = ? AND bump_lock IS NULL")
        .bind(now(), ad.id, ad.channel_msg_ids).run();
      if (!res.meta || !res.meta.changes) continue;
      await logEvent(env, 'ad_gone', ad.user_id, String(ad.id));
      if (env.OWNER_ID) {
        await tg(env, 'sendMessage', { chat_id: env.OWNER_ID, parse_mode: 'HTML', disable_web_page_preview: true,
          text: `🗑 Пост оголошення <b>#${String(ad.id).padStart(8, '0')}</b> «${esc(ad.title || '')}» зник з каналу, тому оголошення знято з сайту.\n\nЯкщо пост видалили ви або автор, нічого робити не треба. Якщо це помилка, натисніть «Відновити»: бот опублікує оголошення заново і поверне на сайт.`,
          reply_markup: { inline_keyboard: [[{ text: '♻️ Відновити', callback_data: `rst:${ad.id}` }]] } });
      }
      gone++;
    } else {
      await env.DB.prepare('UPDATE ads SET checked_at = ? WHERE id = ?').bind(now(), ad.id).run();
    }
  }
  return gone;
}

// Re-renders the channel post in place (after the star changes).
export async function refreshChannelPost(env, ad) {
  const ids = JSON.parse(ad.channel_msg_ids || '[]');
  if (!ids.length) return { ok: false, description: 'no post' };
  const html = postHtml(env, ad, ad.channel_kind);
  if (ad.channel_kind === 'preview') {
    return tg(env, 'editMessageText', { chat_id: env.CHANNEL_ID, message_id: ids[0], text: html, parse_mode: 'HTML',
      reply_markup: channelKeyboard(env, ad.id), ...previewOpts(env, JSON.parse(ad.photos || '[]')[0]) });
  } else if (ad.channel_kind === 'text' || ad.channel_kind === 'mixed') {
    return tg(env, 'editMessageText', { chat_id: env.CHANNEL_ID, message_id: ids[ids.length - 1], text: html, parse_mode: 'HTML',
      disable_web_page_preview: true, reply_markup: channelKeyboard(env, ad.id) });
  } else {
    return tg(env, 'editMessageCaption', { chat_id: env.CHANNEL_ID, message_id: ids[0], caption: html, parse_mode: 'HTML',
      ...(ad.channel_kind === 'photo' ? { reply_markup: channelKeyboard(env, ad.id) } : {}) });
  }
}

export function explainError(e) {
  const d = String(e || 'невідома помилка');
  if (/chat not found/i.test(d)) return 'канал не знайдено — перевір CHANNEL_ID у wrangler.toml';
  if (/not enough rights|administrator|CHAT_ADMIN_REQUIRED|need administrator/i.test(d)) return 'у бота немає прав публікації в каналі';
  if (/wrong file identifier/i.test(d)) return 'проблема з фото: ' + d;
  return d;
}

export async function publishAd(env, ad, byId) {
  const lv = await levelOf(env, ad.user_id);
  ad.star = lv.star ? 1 : 0; // значок ⭐ від 5 запрошень
  const { ids, kind, error } = await sendPost(env, env.CHANNEL_ID, ad, channelKeyboard(env, ad.id));
  if (!ids.length || error) {
    for (const id of ids) await tg(env, 'deleteMessage', { chat_id: env.CHANNEL_ID, message_id: id });
    return { ok: false, error: explainError(error) };
  }
  const ts = now();
  await env.DB.prepare(
    `UPDATE ads SET status = 'published', channel_msg_ids = ?, channel_kind = ?, moderated_by = ?,
     published_at = ?, expires_at = ?, reminded = 0, star = ? WHERE id = ?`
  ).bind(JSON.stringify(ids), kind, byId, ts, ts + lv.days * DAY, ad.star, ad.id).run();
  return { ok: true, ids };
}

export const postLink = (env, msgId) =>
  env.CHANNEL_USERNAME ? `https://t.me/${env.CHANNEL_USERNAME}/${msgId}` : `https://t.me/c/${String(env.CHANNEL_ID).replace(/^-100/, '')}/${msgId}`;

// Finds an ad by one of its message IDs in the channel.
export const adByChannelMsg = (env, msgId) =>
  env.DB.prepare(
    "SELECT * FROM ads WHERE instr(',' || trim(channel_msg_ids, '[]') || ',', ',' || ? || ',') > 0 ORDER BY id DESC LIMIT 1"
  ).bind(String(msgId)).first();

// ───────────────────────────── ad moderation card ─────────────────────────────

export function categoryLabel(ad, L = 'ua') {
  const cat = categoryByKey(ad.category);
  const sub = subcatByKey(ad.category, ad.subcat || 'other');
  return (cat ? (cat[L] || cat.ua) : ad.category) + (sub ? ' → ' + (sub[L] || sub.ua) : '');
}

export function adminCard(env, ad, author, statusLine = '') {
  return `🆕 <b>Оголошення #${padNo(ad.id)}</b> на модерації${ad.priority ? ' · ⚡ пріоритет' : ''}\n` +
    `Автор: ${userLabel(author, ad.user_id)}\n` +
    `Рубрика: ${categoryLabel(ad)}\n` +
    (ad.dup_note ? `${esc(ad.dup_note)}\n` : '') +
    `Сайт: ${ad.on_site ? 'так' : 'ні'}\n` +
    `────────────\n` +
    buildPost(ad, env) +
    (statusLine ? `\n────────────\n${statusLine}` : '');
}

export const modButtons = (id) => ({
  inline_keyboard: [[
    { text: '✅ Опублікувати', callback_data: `mod:ok:${id}` },
    { text: '❌ Відхилити', callback_data: `mod:no:${id}` },
  ]],
});

export async function sendAdminCard(env, ad, author, chatId = env.ADMIN_CHAT_ID) {
  if (!chatId) return console.log('ADMIN_CHAT_ID is not set');
  ad.priority = (await levelOf(env, ad.user_id)).priority ? 1 : 0;
  const photos = JSON.parse(ad.photos || '[]');
  if (photos.length === 1) await tg(env, 'sendPhoto', { chat_id: chatId, photo: photos[0] });
  if (photos.length > 1) await tg(env, 'sendMediaGroup', { chat_id: chatId, media: photos.map((p) => ({ type: 'photo', media: p })) });
  const r = await sendHtml(env, chatId, adminCard(env, ad, author), { reply_markup: modButtons(ad.id) });
  if (r.ok && String(chatId) === String(env.ADMIN_CHAT_ID)) {
    await env.DB.prepare('UPDATE ads SET admin_msg_id = ? WHERE id = ?').bind(r.result.message_id, ad.id).run();
  }
}

// ───────────────────────────── verified authors ─────────────────────────────
// "Перевірений автор": at least 10 published ads and never a single upheld report.
export const VERIFIED_ADS = 10;
export async function isVerified(env, uid) {
  const u = await env.DB.prepare('SELECT verify_block FROM users WHERE id = ?').bind(uid).first();
  if (!u || u.verify_block) return false;
  const c = await env.DB.prepare('SELECT COUNT(*) AS n FROM ads WHERE user_id = ? AND published_at IS NOT NULL').bind(uid).first();
  return c.n >= VERIFIED_ADS;
}
// Public id for author pages (does not reveal the Telegram id).
export async function ensurePubIds(env) {
  await env.DB.prepare("UPDATE users SET pub_id = lower(hex(randomblob(5))) WHERE pub_id IS NULL AND id IN (SELECT DISTINCT user_id FROM ads WHERE published_at IS NOT NULL)").run();
}

// ───────────────────────────── free bump (every 7 days per ad) ─────────────────────────────
export const BUMP_GAP = 7 * DAY;
export async function nextBumpAt(env, adId) {
  const last = await env.DB.prepare('SELECT MAX(created_at) AS ts FROM bumps WHERE ad_id = ?').bind(adId).first();
  return last && last.ts ? last.ts + BUMP_GAP : 0;
}
// Re-posts the ad in the channel (the old post is removed, so no duplicates) and moves it to the top of the site.
// Only one bump of an ad can run at a time: a double tap or a repeated Telegram update gets 'busy' instead of a second post.
export async function bumpAd(env, ad, { free = true } = {}) {
  const lock = await env.DB.prepare('UPDATE ads SET bump_lock = ? WHERE id = ? AND (bump_lock IS NULL OR bump_lock < ?)').bind(now(), ad.id, now() - 120).run();
  if (!lock.meta || !lock.meta.changes) return { ok: false, error: 'busy' };
  let bumpId = null;
  try {
    if (free) {
      if ((await nextBumpAt(env, ad.id)) > now()) return { ok: false, error: 'wait' };
      // Take the weekly bump before posting, so a parallel request sees it at once.
      bumpId = (await env.DB.prepare('INSERT INTO bumps (ad_id, user_id, created_at) VALUES (?, ?, ?)').bind(ad.id, ad.user_id, now()).run()).meta.last_row_id;
    }
    const fresh = await env.DB.prepare('SELECT * FROM ads WHERE id = ?').bind(ad.id).first();   // the caller's copy may be old
    if (!fresh || fresh.status !== 'published') { if (bumpId) await env.DB.prepare('DELETE FROM bumps WHERE id = ?').bind(bumpId).run(); return { ok: false, error: 'state' }; }
    // New post first, then the old one goes. If posting fails, the old post stays untouched.
    const r = await sendPost(env, env.CHANNEL_ID, fresh, channelKeyboard(env, fresh.id));
    if (!r.ids.length) { if (bumpId) await env.DB.prepare('DELETE FROM bumps WHERE id = ?').bind(bumpId).run(); return { ok: false, error: r.error || 'publish' }; }
    await env.DB.prepare('UPDATE ads SET channel_msg_ids = ?, channel_kind = ?, published_at = ?, checked_at = ? WHERE id = ?').bind(JSON.stringify(r.ids), r.kind, now(), now(), fresh.id).run();
    await removeFromChannel(env, fresh, { bumpedTo: r.kind === 'mixed' ? r.ids[r.ids.length - 1] : r.ids[0] });
    return { ok: true, ids: r.ids };
  } finally {
    await env.DB.prepare('UPDATE ads SET bump_lock = NULL WHERE id = ?').bind(ad.id).run();
  }
}

// Brings back an ad that was taken off by mistake (its channel post vanished): a new post in the channel, back on the site.
export async function restoreAd(env, id, by) {
  const ad = await env.DB.prepare('SELECT * FROM ads WHERE id = ?').bind(id).first();
  if (!ad) return { ok: false, msg: 'Оголошення не знайдено' };
  if (ad.status !== 'deleted') return { ok: false, msg: 'Відновити можна лише оголошення зі статусом «Видалено»' };
  if (ad.expires_at && ad.expires_at <= now()) return { ok: false, msg: 'Строк оголошення вже минув' };
  const r = await sendPost(env, env.CHANNEL_ID, ad, channelKeyboard(env, ad.id));
  if (!r.ids.length) return { ok: false, msg: 'Не вдалося опублікувати: ' + explainError(r.error) };
  await env.DB.prepare("UPDATE ads SET status = 'published', channel_msg_ids = ?, channel_kind = ?, checked_at = ? WHERE id = ? AND status = 'deleted'").bind(JSON.stringify(r.ids), r.kind, now(), ad.id).run();
  await logAction(env, by || 0, 'ad_restore', ad.user_id, `#${String(ad.id).padStart(8, '0')}`);
  return { ok: true, msg: 'Відновлено: оголошення знову на сайті й у каналі', link: postLink(env, r.ids[0]) };
}

// ───────────────────────────── bot profile texts ─────────────────────────────
// "What can this bot do?" (seen before pressing Start) and the short line in the bot profile. UA by default, RU and EN by app language.
export async function setBotTexts(env) {
  const ch = '@' + (env.CHANNEL_USERNAME || 'vus_ogoloshennya_ua');
  const chat = '@' + (env.GROUP_USERNAME || 'vus_chat');
  const site = String(env.SITE_URL || 'https://ogoloshennya.qr-tools.net').replace(/^https?:\/\//, '').replace(/\/$/, '');
  const T = {
    '': {
      d: `👋 Привіт! Це бот ВУС, Вільної Української Спільноти.\n\n📝 Тут можна безкоштовно подати оголошення: робота, житло, речі, послуги. Безкоштовно назавжди, без «топів» за гроші і без передоплат.\n\n✅ Кожне оголошення перевіряє модератор і публікує в каналі ${ch} та на сайті ${site}\n\n💬 Чат спільноти: ${chat}\n\nНатисніть «Почати» 👇`,
      s: `Безкоштовні оголошення для українців назавжди. Канал ${ch} · сайт ${site}`,
    },
    ru: {
      d: `👋 Привет! Это бот ВУС, Свободного Украинского Сообщества.\n\n📝 Здесь можно бесплатно подать объявление: работа, жильё, вещи, услуги. Бесплатно навсегда, без «топов» за деньги и без предоплат.\n\n✅ Каждое объявление проверяет модератор и публикует в канале ${ch} и на сайте ${site}\n\n💬 Чат сообщества: ${chat}\n\nНажмите «Старт» 👇`,
      s: `Бесплатные объявления для украинцев навсегда. Канал ${ch} · сайт ${site}`,
    },
    en: {
      d: `👋 Hi! This is the bot of VUS, a free Ukrainian community.\n\n📝 Post ads for free: jobs, housing, items, services. Free forever, no paid “top” spots and no prepayments.\n\n✅ A moderator checks every ad and publishes it in the channel ${ch} and on the website ${site}\n\n💬 Community chat: ${chat}\n\nPress “Start” 👇`,
      s: `Free ads for Ukrainians, forever. Channel ${ch} · website ${site}`,
    },
  };
  const out = [];
  for (const [lang, x] of Object.entries(T)) {
    const extra = lang ? { language_code: lang } : {};
    out.push((await tg(env, 'setMyDescription', { description: x.d.slice(0, 512), ...extra })).ok);
    out.push((await tg(env, 'setMyShortDescription', { short_description: x.s.slice(0, 120), ...extra })).ok);
  }
  return out.every(Boolean);
}
