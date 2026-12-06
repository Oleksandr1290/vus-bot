// Website chats: a buyer and a seller talk about one ad, without showing phone numbers or @usernames.
// Plus the read-only service chat «ВУС ✔ · службові сповіщення» (texts come from sysNote() in common.js).
// Delivery is by short polling (no extra Cloudflare settings needed). The bot tells people about new messages.

import { now, DAY, send, getUser, getAd, logEvent, isOwner, SYS_SQL, sysPush } from '../common.js';
import { sendPush, deletePushOf } from './push.js';
import { membership } from '../community.js';
import { createReport } from '../staff.js';
import { priceText } from '../data.js';

const MAX_LEN = 1000;
const NOTIFY_GAP = 15 * 60;   // at most one bot message per chat in 15 minutes while unread
const ONLINE = 25;            // seconds: the other side has the chat open, no bot message needed
const TYPING = 6;             // seconds the "typing…" mark lives
const KEEP_CLOSED = 90 * DAY; // chats of closed ads are deleted after 90 days of silence
const KEEP_ANY = 365 * DAY;   // any chat silent for a year is deleted

// Links are not allowed in chats (phishing «payment / delivery» pages).
export const LINK_RE = /(https?:\/\/|www\.|t\.me\/|\b[a-z0-9-]{2,}\.(com|net|org|info|ru|ua|pl|de|ro|cz|eu|io|me|link|xyz|site|online|shop|top|click|app|page|ly)\b)/i;
// Words that usually come with prepayment scams: the message goes through, both sides see a warning.
export const RISK_RE = /(передоплат|предоплат|аванс|переказ\w* на карт|на карт[уы]|номер карт|реквізит|реквизит|код з смс|код из смс|смс[- ]?код|sms|cvv|cvc|prepay|prepayment|card number)/i;

let ready = false;
async function schema(env) {
  if (ready) return;
  await env.DB.batch([
    `CREATE TABLE IF NOT EXISTS chats (id INTEGER PRIMARY KEY AUTOINCREMENT, ad_id INTEGER NOT NULL, buyer_id INTEGER NOT NULL, seller_id INTEGER NOT NULL,
      created_at INTEGER NOT NULL, last_at INTEGER NOT NULL, last_text TEXT, last_from INTEGER,
      b_unread INTEGER NOT NULL DEFAULT 0, s_unread INTEGER NOT NULL DEFAULT 0, b_seen INTEGER NOT NULL DEFAULT 0, s_seen INTEGER NOT NULL DEFAULT 0,
      b_active INTEGER, s_active INTEGER, b_typing INTEGER, s_typing INTEGER, b_notified INTEGER, s_notified INTEGER, blocked_by INTEGER,
      UNIQUE (ad_id, buyer_id))`,
    `CREATE INDEX IF NOT EXISTS idx_chats_buyer ON chats(buyer_id, last_at)`,
    `CREATE INDEX IF NOT EXISTS idx_chats_seller ON chats(seller_id, last_at)`,
    `CREATE TABLE IF NOT EXISTS chat_msgs (id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id INTEGER NOT NULL, from_id INTEGER NOT NULL,
      text TEXT NOT NULL, risk INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS idx_chat_msgs ON chat_msgs(chat_id, id)`,
    `CREATE TABLE IF NOT EXISTS sys_seen (user_id INTEGER PRIMARY KEY, last_id INTEGER NOT NULL DEFAULT 0)`,
    `CREATE TABLE IF NOT EXISTS known_devices (user_id INTEGER NOT NULL, vh TEXT NOT NULL, first_at INTEGER NOT NULL, PRIMARY KEY (user_id, vh))`,
    ...SYS_SQL,
  ].map((s) => env.DB.prepare(s)));
  ready = true;
}

// ── names: nobody may look like the service; team members get a green mark ──
const LOOK = { a: 'а', b: 'в', c: 'с', e: 'е', h: 'н', k: 'к', m: 'м', o: 'о', p: 'р', t: 'т', x: 'х', y: 'у', i: 'і', '0': 'о', '3': 'з', '6': 'б' };
function looksOfficial(name) {
  const s = String(name || '').toLowerCase();
  const cyr = s.replace(/[a-z0-9]/g, (ch) => LOOK[ch] || ch).replace(/[^a-zа-яіїєґё]/g, '');
  const lat = s.replace(/[^a-z]/g, '');
  return /вус|вільнаукраїнськ|підтримк|поддержк|адмін|админ|модерат|служб|телеграм|телеграмм|офіц|офиц/.test(cyr) ||
    /vus|support|admin|moder|telegram|official|service/.test(lat);
}
async function teamIds(env, ids) {
  const out = new Set();
  for (const id of ids) if (isOwner(env, id)) out.add(id);
  if (!ids.length) return out;
  const { results } = await env.DB.prepare(`SELECT user_id FROM admins WHERE user_id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all();
  for (const r of results) out.add(r.user_id);
  return out;
}
function person(u, team, env = null) {
  // The owner stays anonymous in chats: people see «Адміністратор» with the team mark.
  if (u && env && isOwner(env, u.id)) return { name: 'Адміністратор', team: true, plain: false, photo: null };
  const name = String((u && (u.first_name || u.username)) || 'Учасник').slice(0, 40);
  return { name, team: !!team, plain: !team && looksOfficial(name), photo: (u && u.photo_url) || null };
}

const side = (c, uid) => (c.buyer_id === uid ? 'b' : c.seller_id === uid ? 's' : null);
const other = (s) => (s === 'b' ? 's' : 'b');
const adNo = (id) => '#' + String(id).padStart(8, '0');
const live = (ad) => ad && ad.status === 'published' && (!ad.expires_at || ad.expires_at > now());
function adBrief(ad) {
  if (!ad) return { id: null, no: '', title: '—', price: '', photo: null, live: false };
  let photo = null;
  try { const p = JSON.parse(ad.photos || '[]'); if (p[0]) photo = '/img/' + encodeURIComponent(p[0]); } catch (e) { /* none */ }
  const title = String(ad.kind === 'free' ? String(ad.body || '').split('\n')[0] : ad.title || '').slice(0, 90);
  return { id: ad.id, no: adNo(ad.id), title, price: ad.kind === 'free' ? '' : (priceText(ad.price) || ''), photo, live: live(ad) };
}

async function tooMany(env, type, who, max, secs) {
  const r = await env.DB.prepare('SELECT COUNT(*) AS n FROM events WHERE type = ? AND user_id = ? AND created_at > ?').bind(type, who, now() - secs).first();
  return r.n >= max;
}

export async function unreadCount(env, uid) {
  await schema(env);
  const r = await env.DB.prepare('SELECT COALESCE(SUM(CASE WHEN buyer_id = ?1 THEN b_unread ELSE s_unread END), 0) AS n FROM chats WHERE (buyer_id = ?1 OR seller_id = ?1) AND (blocked_by IS NULL OR blocked_by = ?1)').bind(uid).first();
  const s = await env.DB.prepare('SELECT COUNT(*) AS n FROM sys_notes WHERE user_id = ? AND id > COALESCE((SELECT last_id FROM sys_seen WHERE user_id = ?), 0)').bind(uid, uid).first();
  return (r.n || 0) + (s.n || 0);
}

async function listChats(env, u) {
  const { results } = await env.DB.prepare('SELECT * FROM chats WHERE buyer_id = ?1 OR seller_id = ?1 ORDER BY last_at DESC LIMIT 200').bind(u.id).all();
  const peerIds = [...new Set(results.map((c) => (c.buyer_id === u.id ? c.seller_id : c.buyer_id)))];
  const team = await teamIds(env, peerIds);
  const users = {};
  for (const id of peerIds) users[id] = await getUser(env, id);
  const ads = {};
  for (const c of results) if (!(c.ad_id in ads)) ads[c.ad_id] = await getAd(env, c.ad_id);
  const chats = results.map((c) => {
      const s = side(c, u.id), pid = c.buyer_id === u.id ? c.seller_id : c.buyer_id;
      return { id: c.id, role: s === 'b' ? 'buyer' : 'seller', ad: adBrief(ads[c.ad_id]), peer: person(users[pid], team.has(pid), env),
        last: c.last_text || '', lastMine: c.last_from === u.id, at: c.last_at, unread: c.blocked_by && c.blocked_by !== u.id ? 0 : c[s + '_unread'],
        blocked: c.blocked_by === u.id, typing: (c[other(s) + '_typing'] || 0) > now() - TYPING };
    });
  const last = await env.DB.prepare('SELECT text, created_at FROM sys_notes WHERE user_id = ? ORDER BY id DESC LIMIT 1').bind(u.id).first();
  const seen = await env.DB.prepare('SELECT last_id FROM sys_seen WHERE user_id = ?').bind(u.id).first();
  const un = await env.DB.prepare('SELECT COUNT(*) AS n FROM sys_notes WHERE user_id = ? AND id > ?').bind(u.id, seen ? seen.last_id : 0).first();
  return { ok: true, chats, sys: { last: last ? last.text.slice(0, 140) : '', at: last ? last.created_at : 0, unread: un.n || 0 } };
}

async function openChat(env, u, adId, b) {
  const ad = await getAd(env, adId);
  if (!live(ad) || !ad.on_site) return { ok: false, error: 'closed' };
  if (ad.user_id === u.id) return { ok: false, error: 'own' };
  const have = await env.DB.prepare('SELECT id FROM chats WHERE ad_id = ? AND buyer_id = ?').bind(ad.id, u.id).first();
  if (have) return { ok: true, id: have.id };
  if (!u.isStaff) {
    const m = await membership(env, u.id);
    if (!m.ch || !m.gr) return { ok: false, error: 'member', member: m };
  }
  // New accounts can start fewer chats: a wall for spammers who write to everyone.
  const fresh = !u.created_at || now() - u.created_at < DAY;
  if (await tooMany(env, 'chat_new', u.id, fresh ? 3 : 15, DAY)) return { ok: false, error: 'too_many' };
  const t = now();
  const r = await env.DB.prepare('INSERT INTO chats (ad_id, buyer_id, seller_id, created_at, last_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(ad_id, buyer_id) DO NOTHING')
    .bind(ad.id, u.id, ad.user_id, t, t).run();
  await logEvent(env, 'chat_new', u.id, ad.id);
  const row = await env.DB.prepare('SELECT id FROM chats WHERE ad_id = ? AND buyer_id = ?').bind(ad.id, u.id).first();
  return { ok: true, id: row.id, created: !!(r.meta && r.meta.changes) };
}

async function chatFor(env, u, id) {
  const c = await env.DB.prepare('SELECT * FROM chats WHERE id = ?').bind(id).first();
  if (!c || !side(c, u.id)) return null;
  return c;
}

async function readChat(env, u, c, after) {
  const s = side(c, u.id), o = other(s), t = now();
  const blockedMe = c.blocked_by && c.blocked_by !== u.id;
  const { results } = await env.DB.prepare('SELECT id, from_id, text, risk, created_at FROM chat_msgs WHERE chat_id = ? AND id > ? ORDER BY id LIMIT 300').bind(c.id, after).all();
  // Messages sent after the other side blocked me stay invisible to me only if they're theirs (they can't send anyway).
  const maxId = results.length ? results[results.length - 1].id : c[s + '_seen'];
  await env.DB.prepare(`UPDATE chats SET ${s}_unread = 0, ${s}_seen = MAX(${s}_seen, ?), ${s}_active = ? WHERE id = ?`).bind(maxId || 0, t, c.id).run();
  const ad = await getAd(env, c.ad_id);
  const pid = s === 'b' ? c.seller_id : c.buyer_id;
  const team = await teamIds(env, [pid]);
  return {
    ok: true, id: c.id, role: s === 'b' ? 'buyer' : 'seller', ad: adBrief(ad), peer: person(await getUser(env, pid), team.has(pid), env),
    msgs: results.map((m) => ({ id: m.id, me: m.from_id === u.id, text: m.text, risk: !!m.risk, at: m.created_at })),
    peerSeen: c[o + '_seen'] || 0, typing: !blockedMe && (c[o + '_typing'] || 0) > t - TYPING, online: !blockedMe && (c[o + '_active'] || 0) > t - ONLINE,
    blocked: c.blocked_by === u.id, readonly: !live(ad) ? 'closed' : blockedMe ? 'blocked' : c.blocked_by === u.id ? 'you_blocked' : null,
  };
}

async function sendMsg(env, u, c, text) {
  const s = side(c, u.id), o = other(s);
  text = String(text || '').replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim();
  if (!text) return { ok: false, error: 'empty' };
  if (text.length > MAX_LEN) return { ok: false, error: 'long' };
  if (LINK_RE.test(text)) return { ok: false, error: 'link' };
  if (c.blocked_by) return { ok: false, error: c.blocked_by === u.id ? 'you_blocked' : 'blocked' };
  const ad = await getAd(env, c.ad_id);
  if (!live(ad)) return { ok: false, error: 'closed' };
  if (await tooMany(env, 'chat_msg', u.id, 20, 60) || await tooMany(env, 'chat_msg', u.id, 400, DAY)) return { ok: false, error: 'slow' };
  const t = now(), risk = RISK_RE.test(text) ? 1 : 0;
  const r = await env.DB.prepare('INSERT INTO chat_msgs (chat_id, from_id, text, risk, created_at) VALUES (?, ?, ?, ?, ?)').bind(c.id, u.id, text, risk, t).run();
  const id = r.meta.last_row_id;
  await env.DB.prepare(`UPDATE chats SET last_at = ?, last_text = ?, last_from = ?, ${o}_unread = ${o}_unread + 1, ${s}_typing = NULL, ${s}_seen = ?, ${s}_active = ? WHERE id = ?`)
    .bind(t, text.slice(0, 200), u.id, id, t, c.id).run();
  await logEvent(env, 'chat_msg', u.id, c.id);
  // Tell the other side through the bot, unless they are looking at the chat right now.
  const away = (c[o + '_active'] || 0) < t - ONLINE;
  const quiet = (c[o + '_notified'] || 0) < t - NOTIFY_GAP || c[o + '_unread'] === 0;
  const pid = o === 'b' ? c.buyer_id : c.seller_id;
  // The installed app gets every message as a push (one notification per chat, replaced by the newest).
  let pushed = 0;
  if (away) {
    pushed = await sendPush(env, pid, { title: '💬 ' + person(u, u.isStaff, env).name, body: risk ? '⚠️ ' + adNo(c.ad_id) : text.slice(0, 200), url: `/chats?c=${c.id}`, tag: 'chat-' + c.id });
  }
  if (away && quiet && !pushed) {
    const peer = await getUser(env, pid);
    const L = (peer && peer.lang) || 'ua';
    const from = person(u, u.isStaff, env).name;
    const head = { ua: `💬 Нове повідомлення від ${from} щодо оголошення ${adNo(c.ad_id)}`, ru: `💬 Новое сообщение от ${from} по объявлению ${adNo(c.ad_id)}`, en: `💬 New message from ${from} about ad ${adNo(c.ad_id)}` }[L] || '';
    const btn = { ua: 'Відкрити чат', ru: 'Открыть чат', en: 'Open chat' }[L] || 'Відкрити чат';
    const body = risk ? '' : `\n\n«${text.slice(0, 300)}${text.length > 300 ? '…' : ''}»`;
    await send(env, pid, head + body, { reply_markup: { inline_keyboard: [[{ text: '💬 ' + btn, url: `${env.SITE_URL}/chats?c=${c.id}` }]] } }).catch(() => {});
    await env.DB.prepare(`UPDATE chats SET ${o}_notified = ? WHERE id = ?`).bind(t, c.id).run();
  }
  return { ok: true, msg: { id, me: true, text, risk: !!risk, at: t } };
}

async function reportChat(env, u, c, b) {
  if (await tooMany(env, 'chat_report', u.id, 10, DAY)) return { ok: false, error: 'too_many' };
  const s = side(c, u.id);
  const pid = s === 'b' ? c.seller_id : c.buyer_id;
  const reason = ['prepay', 'scam', 'spam', 'insult', 'other'].includes(b.reason) ? b.reason : 'other';
  // The transcript goes to moderators only with a report: chats are not read otherwise.
  const { results } = await env.DB.prepare('SELECT from_id, text, created_at FROM chat_msgs WHERE chat_id = ? ORDER BY id DESC LIMIT 40').bind(c.id).all();
  const lines = results.reverse().map((m) => {
    const d = new Date(m.created_at * 1000);
    const hh = String(d.getUTCDate()).padStart(2, '0') + '.' + String(d.getUTCMonth() + 1).padStart(2, '0') + ' ' + String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0');
    return `[${hh}] ${m.from_id === pid ? '⚠️ Порушник' : 'Скаржник'}: ${m.text}`;
  });
  const REASON = { prepay: 'prepay', scam: 'scam', spam: 'spam', insult: 'insult', other: 'other' };
  await logEvent(env, 'chat_report', u.id, c.id);
  await createReport(env, u, {
    targetId: pid, adId: c.ad_id, reason: REASON[reason],
    note: `Скарга з чату сайту #${c.id}${b.note ? ': ' + String(b.note).slice(0, 300) : ''}`,
    msgText: lines.join('\n').slice(-3500) || '(повідомлень немає)',
  });
  return { ok: true };
}

async function sysRead(env, u, after) {
  const { results } = await env.DB.prepare('SELECT id, text, link, created_at FROM sys_notes WHERE user_id = ? AND id > ? ORDER BY id DESC LIMIT 100').bind(u.id, after).all();
  const notes = results.reverse().map((n) => ({ id: n.id, text: n.text, link: n.link, at: n.created_at }));
  if (notes.length) {
    const top = notes[notes.length - 1].id;
    await env.DB.prepare('INSERT INTO sys_seen (user_id, last_id) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET last_id = MAX(last_id, excluded.last_id)').bind(u.id, top).run();
  }
  return { ok: true, notes };
}

// New device logged in to the website: a note in the bot and in the service chat with «Це не я».
export async function newDeviceLogin(env, user, vh, where) {
  await schema(env);
  const r = await env.DB.prepare('INSERT INTO known_devices (user_id, vh, first_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING').bind(user.id, vh, now()).run();
  if (!(r.meta && r.meta.changes)) return false;
  const first = await env.DB.prepare('SELECT COUNT(*) AS n FROM known_devices WHERE user_id = ?').bind(user.id).first();
  if (first.n <= 1) return false; // the very first login is not news
  const L = user.lang || 'ua';
  const text = {
    ua: `🔐 Новий вхід на сайт ВУС\n${where}\n\nЯкщо це були не ви, натисніть «Це не я»: усі входи на сайт буде завершено.`,
    ru: `🔐 Новый вход на сайт ВУС\n${where}\n\nЕсли это были не вы, нажмите «Это не я»: все входы на сайт будут завершены.`,
    en: `🔐 New login to the VUS website\n${where}\n\nIf this wasn't you, press "Not me": all website logins will be ended.`,
  }[L] || '';
  const btn = { ua: '🚫 Це не я', ru: '🚫 Это не я', en: '🚫 Not me' }[L] || '🚫 Це не я';
  await send(env, user.id, text, { reply_markup: { inline_keyboard: [[{ text: btn, callback_data: 'sec:killall' }]] } }).catch(() => {});
  await sysPush(env, user.id, text, '#killall');
  return true;
}

export async function handleChats(env, request, path, u, json, fail, body) {
  await schema(env);
  const method = request.method;
  const q = new URL(request.url).searchParams;
  if (path === '/api/chats/unread') return json({ ok: true, n: await unreadCount(env, u.id) });
  if (path === '/api/chats') return json(await listChats(env, u));
  if (path === '/api/chats/open' && method === 'POST') {
    const b = await body();
    const r = await openChat(env, u, Number(b.ad) || 0, b);
    return r.ok ? json(r) : json(r, r.error === 'member' ? 403 : 400);
  }
  if (path === '/api/sys') return json(await sysRead(env, u, Number(q.get('after')) || 0));
  const m = path.match(/^\/api\/chats\/(\d+)(?:\/(send|typing|block|report))?$/);
  if (!m) return fail('not_found', 404);
  const c = await chatFor(env, u, Number(m[1]));
  if (!c) return fail('not_found', 404);
  if (!m[2]) return json(await readChat(env, u, c, Number(q.get('after')) || 0));
  if (method !== 'POST') return fail('method', 405);
  const b = await body();
  if (m[2] === 'send') { const r = await sendMsg(env, u, c, b.text); return json(r, r.ok ? 200 : 400); }
  if (m[2] === 'typing') {
    const s = side(c, u.id);
    await env.DB.prepare(`UPDATE chats SET ${s}_typing = ?, ${s}_active = ? WHERE id = ?`).bind(now(), now(), c.id).run();
    return json({ ok: true });
  }
  if (m[2] === 'block') {
    if (b.on) { if (!c.blocked_by) await env.DB.prepare('UPDATE chats SET blocked_by = ? WHERE id = ?').bind(u.id, c.id).run(); }
    else await env.DB.prepare('UPDATE chats SET blocked_by = NULL WHERE id = ? AND blocked_by = ?').bind(c.id, u.id).run();
    return json({ ok: true });
  }
  const r = await reportChat(env, u, c, b);
  return json(r, r.ok ? 200 : 400);
}

// Hourly: old chats and old service notes go away.
export async function cronChats(env) {
  await schema(env);
  const t = now();
  const { results } = await env.DB.prepare(
    "SELECT c.id FROM chats c LEFT JOIN ads a ON a.id = c.ad_id WHERE c.last_at < ? OR (c.last_at < ? AND (a.id IS NULL OR a.status != 'published')) LIMIT 500"
  ).bind(t - KEEP_ANY, t - KEEP_CLOSED).all();
  for (const r of results) {
    await env.DB.batch([env.DB.prepare('DELETE FROM chat_msgs WHERE chat_id = ?').bind(r.id), env.DB.prepare('DELETE FROM chats WHERE id = ?').bind(r.id)]);
  }
  await env.DB.prepare('DELETE FROM sys_notes WHERE created_at < ?').bind(t - KEEP_CLOSED).run();
}

// /deletedata: the person's chats, messages, service notes and devices.
export async function deleteChatsOf(env, uid) {
  await schema(env);
  const { results } = await env.DB.prepare('SELECT id FROM chats WHERE buyer_id = ?1 OR seller_id = ?1').bind(uid).all();
  for (const r of results) await env.DB.prepare('DELETE FROM chat_msgs WHERE chat_id = ?').bind(r.id).run();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM chats WHERE buyer_id = ?1 OR seller_id = ?1').bind(uid),
    env.DB.prepare('DELETE FROM sys_notes WHERE user_id = ?').bind(uid),
    env.DB.prepare('DELETE FROM sys_seen WHERE user_id = ?').bind(uid),
    env.DB.prepare('DELETE FROM known_devices WHERE user_id = ?').bind(uid),
  ]);
  await deletePushOf(env, uid);
}
