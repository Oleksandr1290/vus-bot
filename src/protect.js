// Protection against people who game the system: multi-accounts, duplicates, farmed invites, false reports.
// Nothing here bans anybody by itself: it limits, hints moderators and fills the owner's "Підозрілі" list.

import { tg, now, DAY, esc, send, getUser, adNo, kyivDate } from './common.js';

// ───────────────────────────── contacts as identity ─────────────────────────────

// Phones (last 9 digits) and @nicks found in the contact and the text. One contact = one person.
export function contactKeys(env, ...texts) {
  const own = [env.CHANNEL_USERNAME, env.GROUP_USERNAME, env.BOT_USERNAME].filter(Boolean).map((x) => x.toLowerCase());
  const keys = new Set();
  const all = texts.filter(Boolean).join(' \n ');
  for (const m of all.matchAll(/\+?\d[\d\s().\-]{7,18}\d/g)) {
    const d = m[0].replace(/\D/g, '');
    if (d.length >= 9 && d.length <= 15) keys.add(d.slice(-9));
  }
  for (const m of all.matchAll(/@([A-Za-z][A-Za-z0-9_]{3,31})/g)) {
    const n = m[1].toLowerCase();
    if (!own.includes(n)) keys.add('@' + n);
  }
  return [...keys].slice(0, 10);
}
export const packKeys = (keys) => (keys.length ? ',' + keys.join(',') + ',' : '');

async function adsByKeys(env, keys, sinceTs, statuses = null) {
  if (!keys.length) return [];
  const where = keys.map(() => 'ckeys LIKE ?').join(' OR ');
  const st = statuses ? ` AND status IN (${statuses.map(() => '?').join(',')})` : '';
  const { results } = await env.DB.prepare(
    `SELECT id, user_id, status, created_at FROM ads WHERE (${where}) AND created_at > ?${st} LIMIT 200`
  ).bind(...keys.map((k) => `%,${k},%`), sinceTs, ...(statuses || [])).all();
  return results;
}

// The daily and active limits count per contact: ads of other accounts with the same phone/nick add up.
// Returns null when allowed, otherwise { code: 'limit_day' | 'limit_active', n }.
export async function contactLimit(env, user, keys, lv) {
  if (user.isStaff || !keys.length) return null;
  const day = (await adsByKeys(env, keys, now() - DAY)).filter((a) => a.user_id !== user.id);
  const act = (await adsByKeys(env, keys, 0, ['pending', 'published'])).filter((a) => a.user_id !== user.id);
  if (!day.length && !act.length) return null;
  const own = await env.DB.prepare('SELECT COUNT(*) AS n FROM ads WHERE user_id = ? AND created_at > ?').bind(user.id, now() - DAY).first();
  const ownAct = await env.DB.prepare("SELECT COUNT(*) AS n FROM ads WHERE user_id = ? AND status IN ('pending','published')").bind(user.id).first();
  const others = [...new Set([...day, ...act].map((a) => a.user_id))];
  if (own.n + day.length >= lv.perDay) {
    await flagSuspect(env, user.id, 'same_contact', `ліміт обійдено іншим акаунтом з тим самим контактом`, others);
    return { code: 'limit_day', n: lv.perDay };
  }
  if (ownAct.n + act.length >= lv.active) {
    await flagSuspect(env, user.id, 'same_contact', `активні оголошення з тим самим контактом на інших акаунтах`, others);
    return { code: 'limit_active', n: lv.active };
  }
  return null;
}

// ───────────────────────────── duplicates ─────────────────────────────

const words = (s) => new Set(String(s || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter((w) => w.length >= 3));
function similarity(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const w of a) if (b.has(w)) inter++;
  return inter / (a.size + b.size - inter);
}

// After an ad is saved: store its contact keys and a hint for moderators if it repeats a recent ad.
export async function afterSubmit(env, ad) {
  const keys = contactKeys(env, ad.contact, ad.title, ad.body);
  const mine = words(`${ad.title} ${ad.body}`);
  const { results } = await env.DB.prepare(
    "SELECT id, user_id, title, body, ckeys FROM ads WHERE id != ? AND created_at > ? AND status != 'rejected' ORDER BY id DESC LIMIT 300"
  ).bind(ad.id, now() - 7 * DAY).all();
  const notes = [];
  const others = new Set();
  for (const o of results) {
    const sim = similarity(mine, words(`${o.title} ${o.body}`));
    const sameContact = keys.some((k) => (o.ckeys || '').includes(`,${k},`));
    const otherAcc = o.user_id !== ad.user_id;
    if (sim >= 0.8 || (sameContact && otherAcc)) {
      const what = sim >= 0.8 ? (sim > 0.97 ? 'повтор' : 'дуже схоже') : 'той самий контакт';
      notes.push(`⚠️ ${what} на #${adNo(o.id)} (${otherAcc ? 'інший акаунт' : 'той самий автор'}${sameContact && otherAcc ? ', той самий контакт' : ''})`);
      if (otherAcc) others.add(o.user_id);
    }
    if (notes.length >= 3) break;
  }
  const dup = notes.join('\n') || null;
  await env.DB.prepare('UPDATE ads SET ckeys = ?, dup_note = ? WHERE id = ?').bind(packKeys(keys), dup, ad.id).run();
  ad.ckeys = packKeys(keys);
  ad.dup_note = dup;
  if (others.size) await flagSuspect(env, ad.user_id, 'dup_ad', `оголошення #${adNo(ad.id)} повторює оголошення інших акаунтів`, [...others]);
  return ad;
}

// ───────────────────────────── group text normalization ─────────────────────────────

// Latin look-alikes → Cyrillic, spaced letters glued, decorative symbols removed. Used for stop words.
const LOOKALIKE = { a: 'а', b: 'в', c: 'с', e: 'е', h: 'н', i: 'і', k: 'к', m: 'м', o: 'о', p: 'р', t: 'т', x: 'х', y: 'у', '0': 'о', '3': 'з', '@': 'а' };
export function normalizeText(text) {
  let s = String(text || '').toLowerCase().normalize('NFKC');
  s = s.replace(/[\u{1F1E6}-\u{1F1FF}\u{1F100}-\u{1F1FF}\u{24B6}-\u{24E9}]/gu, '');                 // enclosed / regional letters
  // glue sequences of single letters separated by spaces/dots: "з а р о б і т о к" → "заробіток"
  s = s.replace(/(?:^|\s)((?:\p{L}[\s.\-_*·•]){3,}\p{L})(?=\s|$)/gu, (m, g) => ' ' + g.replace(/[\s.\-_*·•]/g, ''));
  const hasCyr = /[а-яіїєґ]/.test(s);
  if (hasCyr) s = s.replace(/[a-z0-9@]/g, (ch) => LOOKALIKE[ch] || ch);
  return s.replace(/\s+/g, ' ').trim();
}

// A display name used as an ad: links, @nicks, phone numbers or stop words.
export function nameLooksLikeAd(from, stopWords) {
  const name = `${from.first_name || ''} ${from.last_name || ''}`;
  if (/(https?:\/\/|t\.me\/|www\.|\.com\b|\.ru\b|@[A-Za-z0-9_]{4,})/i.test(name)) return true;
  if ((name.match(/\d/g) || []).length >= 7) return true;
  const n = normalizeText(name);
  return stopWords.some((w) => w.length >= 4 && n.includes(w));
}

// ───────────────────────────── suspects ─────────────────────────────

export const SUSPECT_KIND = {
  burst: '👥 Пачка запрошень',
  same_contact: '📞 Той самий контакт на кількох акаунтах',
  dup_ad: '📋 Повтор оголошення з іншого акаунта',
  wheel_multi: '🎡 Призи колеса з кількох акаунтів',
  false_reports: '🚩 Часто скаржиться безпідставно',
  contact_scrape: '🔎 Масово відкриває контакти',
  name_ad: '🏷 Реклама в імені',
  ip_multi: '🌐 Багато акаунтів з одного IP',
  ai_flood: '🤖 Флуд, що палить ліміт нейромережі',
};

// Adds or refreshes a record. "Все гаразд" (ok) for the same user and kind silences it for good.
export async function flagSuspect(env, userId, kind, detail, related = [], { urgent = false } = {}) {
  if (!userId) return;
  if (env.OWNER_ID && String(userId) === String(env.OWNER_ID)) return;
  const ok = await env.DB.prepare("SELECT 1 FROM suspects WHERE user_id = ? AND kind = ? AND status = 'ok'").bind(userId, kind).first();
  if (ok) return;
  const open = await env.DB.prepare("SELECT * FROM suspects WHERE user_id = ? AND kind = ? AND status IN ('open','watch')").bind(userId, kind).first();
  const rel = [...new Set([...(open ? JSON.parse(open.related || '[]') : []), ...related.map(Number)])].filter((x) => x && x !== userId && String(x) !== String(env.OWNER_ID)).slice(0, 30);
  if (open) {
    await env.DB.prepare('UPDATE suspects SET detail = ?, related = ?, hits = hits + 1, updated_at = ? WHERE id = ?')
      .bind(String(detail).slice(0, 300), JSON.stringify(rel), now(), open.id).run();
  } else {
    await env.DB.prepare('INSERT INTO suspects (user_id, kind, detail, related, status, hits, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)')
      .bind(userId, kind, String(detail).slice(0, 300), JSON.stringify(rel), 'open', now(), now()).run();
  }
  const watched = open && open.status === 'watch';
  if ((urgent || watched) && env.OWNER_ID) {
    const u = await getUser(env, userId);
    const who = u ? esc(`${u.first_name || ''}${u.username ? ' @' + u.username : ''}`) : '';
    await send(env, env.OWNER_ID, `⚠️ <b>${SUSPECT_KIND[kind] || kind}</b>\n${who} (ID ${userId})\n${esc(detail)}` +
      (env.SITE_URL ? `\n\n🛠 ${env.SITE_URL}/admin` : ''), { parse_mode: 'HTML' });
  }
}

// Once a day (10:00 Kyiv): a short digest for the owner, only if there is something new.
export async function cronSuspectDigest(env) {
  const k = kyivDate();
  if (k.getUTCHours() !== 10) return;
  const last = Number((await env.DB.prepare("SELECT value FROM settings WHERE key = 'suspect_digest_at'").first() || {}).value || 0);
  if (now() - last < 20 * 3600) return;
  await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('suspect_digest_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(String(now())).run();
  const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM suspects WHERE status = 'open' AND created_at > ?").bind(last || now() - DAY).first();
  if (!r.n || !env.OWNER_ID) return;
  await send(env, env.OWNER_ID, `⚠️ Нові підозрілі акаунти: ${r.n}` + (env.SITE_URL ? `\n🛠 Переглянути: ${env.SITE_URL}/admin?tab=suspects` : ''));
}

// Reminds the owner once to hide the member list when the group reaches 100 people (protects from DM spam).
export async function cronHideMembersHint(env, groupId) {
  if (!groupId || !env.OWNER_ID) return;
  const done = await env.DB.prepare("SELECT value FROM settings WHERE key = 'hint_hide_members'").first();
  if (done) return;
  const r = await tg(env, 'getChatMemberCount', { chat_id: groupId });
  if (!r.ok || r.result < 100) return;
  await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('hint_hide_members', '1') ON CONFLICT(key) DO NOTHING").run();
  await send(env, env.OWNER_ID, '🛡 У групі вже 100+ учасників.\n\nУвімкніть «Приховати учасників», щоб спамери не могли зібрати список людей і писати їм в особисті:\nгрупа → Змінити → Учасники → «Приховати учасників».');
}
