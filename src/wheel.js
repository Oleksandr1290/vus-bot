// 🎡 Wheel of fortune (a page on the website): free weekly spins for community members, prizes from the platform itself,
// and Telegram Premium paid from the prize fund (50% of Stars donations).
// The result is always decided here on the server; the page only animates to it.

import {
  tg, now, DAY, esc, send, sendSys, getUser, getAd, getCfg, getSetting, setSetting, logEvent, logAction, kyivDate, adNo,
  removeFromChannel, sendPost, channelKeyboard, refreshChannelPost, levelOf, groupId, whoName,
  bumpAd, isOwner,
} from './common.js';
import { membership } from './community.js';
import { flagSuspect } from './protect.js';

export const WHEEL_MIN_DAYS = 7;       // in the channel and the group at least 7 days
const BONUS_MAX = 3;                   // bonus spins for counted friends per week
const EXTRA_MAX = 3;                   // "Ще одне обертання" per week
const COUPONS_MAX = 5;                 // unused coupons at most
const COUPON_DAYS = 60;
const PIN_DAYS = 7;
const PREMIUM_GAP = 182 * DAY;         // Premium at most once in 6 months per person
export const FUND_SHARE = 0.5;         // 50% of Stars donations go to the prize fund

export const PRIZES = {
  bump:    { ua: '⬆️ Підняти оголошення нагору', en: '⬆️ Bump an ad to the top', short: '⬆️ Підняти' },
  plus3:   { ua: '➕ +3 оголошення на день на тиждень', en: '➕ +3 ads a day for a week', short: '➕ +3/день' },
  nothing: { ua: '🙂 Пощастить наступного разу', en: '🙂 Better luck next time', short: '🙂 Не цього разу' },
  extend:  { ua: '📅 +30 днів до терміну оголошення', en: '📅 +30 days for an ad', short: '📅 +30 днів' },
  star:    { ua: '⭐ Зірка «Активний учасник» на 30 днів', en: '⭐ “Active member” star for 30 days', short: '⭐ Зірка' },
  extra:   { ua: '🔁 Ще одне обертання', en: '🔁 One more spin', short: '🔁 Ще раз' },
  pin:     { ua: '📌 Оголошення тижня: закріп у каналі на 7 днів', en: '📌 Ad of the week: pinned for 7 days', short: '📌 Закріп' },
  prem3:   { ua: '💎 Telegram Premium на 3 місяці', en: '💎 Telegram Premium for 3 months', short: '💎 Premium 3 міс.', stars: 1000, months: 3 },
  prem12:  { ua: '💎 Telegram Premium на 12 місяців', en: '💎 Telegram Premium for 12 months', short: '💎 Premium 12 міс.', stars: 2500, months: 12 },
};
export const DEFAULT_CHANCES = { bump: 25, plus3: 20, nothing: 20, extend: 15, star: 10, extra: 7, pin: 3, prem3: 1, prem12: 0.3 };
const PAID = new Set(['prem3', 'prem12']);

// ───────────────────────────── helpers ─────────────────────────────

// Week number, weeks start on Monday 00:00 Kyiv time.
export function weekOf(ts = now()) {
  const k = kyivDate(ts).getTime() / 1000;
  return Math.floor((k / DAY + 3) / 7);
}
const weekStart = (ts = now()) => { // unix ts of this Monday 00:00 Kyiv (approx. via the same shift)
  const k = kyivDate(ts).getTime() / 1000;
  const shift = k - ts;
  return (weekOf(ts) * 7 - 3) * DAY - shift;
};

export async function wheelOn(env) { return (await getCfg(env, 'wheel_on')) !== '0'; }

export async function chances(env) {
  let c = {};
  try { c = JSON.parse((await getSetting(env, 'wheel_prizes')) || '{}'); } catch (e) { c = {}; }
  const out = {};
  for (const k of Object.keys(PRIZES)) out[k] = Number.isFinite(Number(c[k])) ? Math.max(0, Number(c[k])) : DEFAULT_CHANCES[k];
  return out;
}

export async function setChances(env, input) {
  const cur = await chances(env);
  for (const k of Object.keys(PRIZES)) if (input[k] != null && Number.isFinite(Number(input[k]))) cur[k] = Math.min(100, Math.max(0, Number(input[k])));
  await setSetting(env, 'wheel_prizes', JSON.stringify(cur));
  return cur;
}

export async function fund(env) {
  const r = await env.DB.prepare('SELECT COALESCE(SUM(delta), 0) AS n FROM wheel_fund_log').first();
  return r.n;
}
export async function addFund(env, delta, reason) {
  await env.DB.prepare('INSERT INTO wheel_fund_log (delta, reason, created_at) VALUES (?, ?, ?)').bind(Math.round(delta), reason, now()).run();
}
// Called on every Stars donation: half goes to the prize fund.
export async function onDonationStars(env, userId, stars) {
  const part = Math.floor(stars * FUND_SHARE);
  if (part > 0) await addFund(env, part, `донат ${stars} ⭐ (ID ${userId})`);
}

// Sectors shown on the wheel (same for everybody): Premium appears only while the fund can pay for it.
export async function sectors(env) {
  const c = await chances(env);
  const f = await fund(env);
  const list = [];
  for (const k of ['bump', 'plus3', 'nothing', 'extend', 'star', 'extra', 'pin', 'prem3', 'prem12']) {
    if (!c[k]) continue;
    if (PAID.has(k) && f < PRIZES[k].stars) continue;
    list.push({ key: k, w: c[k] });
  }
  const total = list.reduce((s, x) => s + x.w, 0) || 1;
  return list.map((x) => ({ ...x, chance: Math.round((x.w / total) * 1000) / 10 }));
}

// Days since the person is in BOTH the channel and the group (as far as the bot knows).
async function memberSince(env, user) {
  const ch = await env.DB.prepare('SELECT first_seen FROM channel_seen WHERE user_id = ?').bind(user.id).first();
  const gr = await env.DB.prepare("SELECT MIN(created_at) AS t FROM events WHERE user_id = ? AND type IN ('gr_join','jr_ok')").bind(user.id).first();
  const base = user.created_at || now();
  return Math.max((ch && ch.first_seen) || base, (gr && gr.t) || base);
}

export async function eligibility(env, user) {
  if (user.banned) return { ok: false, reason: 'banned' };
  if (user.isStaff) return { ok: true };
  const m = await membership(env, user.id);
  if (!m.ch || !m.gr) return { ok: false, reason: 'membership', member: m };
  const since = await memberSince(env, user);
  const left = since + WHEEL_MIN_DAYS * DAY - now();
  if (left > 0) {
    await env.DB.prepare('INSERT INTO wheel_wait (user_id, created_at, notified) VALUES (?, ?, 0) ON CONFLICT(user_id) DO NOTHING').bind(user.id, now()).run();
    return { ok: false, reason: 'days', daysLeft: Math.ceil(left / DAY) };
  }
  return { ok: true };
}

// Spins this week: 1 regular + counted friends this week (max 3) + won "extra" spins − used.
export async function spinsInfo(env, uid) {
  const wk = weekOf();
  const ws = weekStart();
  const used = await env.DB.prepare('SELECT COUNT(*) AS n FROM wheel_spins WHERE user_id = ? AND week = ?').bind(uid, wk).first();
  const extra = await env.DB.prepare("SELECT COUNT(*) AS n FROM wheel_spins WHERE user_id = ? AND week = ? AND prize = 'extra'").bind(uid, wk).first();
  const friends = await env.DB.prepare("SELECT COUNT(*) AS n FROM referrals WHERE inviter_id = ? AND status = 'counted' AND counted_at >= ?").bind(uid, ws).first();
  const bonus = Math.min(BONUS_MAX, friends.n);
  const total = 1 + bonus + extra.n;
  return { week: wk, used: used.n, bonus, extra: extra.n, total, left: Math.max(0, total - used.n), nextWeekAt: ws + 7 * DAY };
}

const rand = () => crypto.getRandomValues(new Uint32Array(1))[0] / 4294967296;

// ───────────────────────────── the spin ─────────────────────────────

export async function spin(env, user) {
  if (!(await wheelOn(env))) return { ok: false, error: 'off' };
  // The owner spins without limits to test the wheel: nothing is saved or given.
  if (isOwner(env, user.id)) {
    const list = await sectors(env);
    const total = list.reduce((s, x) => s + x.w, 0);
    const roll = rand();
    let acc = 0, picked = list[list.length - 1];
    for (const s of list) { acc += s.w / total; if (roll < acc) { picked = s; break; } }
    return { ok: true, test: true, sector: picked.key, prize: picked.key, label: PRIZES[picked.key].ua, left: 999 };
  }
  const el = await eligibility(env, user);
  if (!el.ok) return { ok: false, error: el.reason, ...el };
  const info = await spinsInfo(env, user.id);
  if (info.left <= 0) return { ok: false, error: 'no_spins', nextWeekAt: info.nextWeekAt };

  const list = await sectors(env);
  const total = list.reduce((s, x) => s + x.w, 0);
  const roll = rand();
  let acc = 0, picked = list[list.length - 1];
  for (const s of list) { acc += s.w / total; if (roll < acc) { picked = s; break; } }

  // The slot number makes a double click harmless: the second insert fails on UNIQUE(user, week, slot).
  const slot = info.used + 1;
  let res;
  try {
    res = await env.DB.prepare(
      "INSERT INTO wheel_spins (user_id, week, slot, sector, prize, roll, chance, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'done', ?)"
    ).bind(user.id, info.week, slot, picked.key, picked.key, roll, picked.chance, now()).run();
  } catch (e) {
    return { ok: false, error: 'busy' };
  }
  const spinId = res.meta.last_row_id;
  const prize = await settle(env, user, spinId, picked.key);
  await logEvent(env, 'wheel_spin', user.id, prize.key);
  const after = await spinsInfo(env, user.id);
  return { ok: true, spinId, sector: picked.key, prize: prize.key, label: PRIZES[prize.key].ua, note: prize.note || null, left: after.left };
}

// Turns the drawn sector into the real prize, applying limits (substitutions keep public odds honest).
export async function settle(env, user, spinId, sector) {
  let key = sector;
  const set = (k, note = null) => ({ key: k, note });

  if (PAID.has(key)) {
    const last = await env.DB.prepare("SELECT MAX(created_at) AS t FROM wheel_spins WHERE user_id = ? AND prize IN ('prem3','prem12') AND status IN ('done','given','pending') AND id != ?").bind(user.id, spinId).first();
    const suspect = await env.DB.prepare("SELECT 1 FROM suspects WHERE user_id = ? AND status IN ('open','watch')").bind(user.id).first();
    if ((last && last.t && last.t > now() - PREMIUM_GAP) || (await fund(env)) < PRIZES[key].stars) key = 'bump';
    else return await paidPrize(env, user, spinId, key, !!suspect);
  }
  if (key === 'extra') {
    const wk = weekOf();
    const c = await env.DB.prepare("SELECT COUNT(*) AS n FROM wheel_spins WHERE user_id = ? AND week = ? AND prize = 'extra' AND id != ?").bind(user.id, wk, spinId).first();
    if (c.n >= EXTRA_MAX) key = 'bump';
  }
  if (key === 'pin') {
    const p = await env.DB.prepare("SELECT 1 FROM wheel_coupons WHERE user_id = ? AND kind = 'pin' AND created_at > ?").bind(user.id, now() - 30 * DAY).first();
    if (p) key = 'bump';
  }
  if (['bump', 'extend', 'pin'].includes(key)) {
    const c = await env.DB.prepare("SELECT COUNT(*) AS n FROM wheel_coupons WHERE user_id = ? AND status IN ('new','queued')").bind(user.id).first();
    if (c.n >= COUPONS_MAX) key = 'plus3';
  }
  if (key !== sector) await env.DB.prepare('UPDATE wheel_spins SET prize = ? WHERE id = ?').bind(key, spinId).run();

  if (key === 'nothing' || key === 'extra') return set(key);
  if (key === 'plus3' || key === 'star') {
    const days = key === 'plus3' ? 7 : 30;
    const cur = await env.DB.prepare("SELECT * FROM wheel_coupons WHERE user_id = ? AND kind = ? AND status = 'active' AND until > ?").bind(user.id, key, now()).first();
    if (cur) await env.DB.prepare('UPDATE wheel_coupons SET until = until + ? WHERE id = ?').bind(days * DAY, cur.id).run();
    else await env.DB.prepare("INSERT INTO wheel_coupons (user_id, kind, spin_id, status, created_at, until) VALUES (?, ?, ?, 'active', ?, ?)").bind(user.id, key, spinId, now(), now() + days * DAY).run();
    if (key === 'star') await starAllAds(env, user.id);
    await notifyWin(env, user, key);
    return set(key);
  }
  // bump / extend / pin → a coupon for one of the person's own ads.
  const res = await env.DB.prepare("INSERT INTO wheel_coupons (user_id, kind, spin_id, status, created_at, expires_at) VALUES (?, ?, ?, 'new', ?, ?)")
    .bind(user.id, key, spinId, now(), now() + COUPON_DAYS * DAY).run();
  const cid = res.meta.last_row_id;
  const ads = await ownPublished(env, user.id);
  if (ads.length === 1 && key !== 'bump') {
    const r = await useCoupon(env, user, cid, ads[0].id);
    await notifyWin(env, user, key, r.ok ? r.msg : null);
    return set(key, r.ok ? r.msg : null);
  }
  await notifyWin(env, user, key, null, cid, ads);
  return set(key);
}

async function ownPublished(env, uid) {
  const { results } = await env.DB.prepare("SELECT id, title FROM ads WHERE user_id = ? AND status = 'published' ORDER BY id DESC LIMIT 10").bind(uid).all();
  return results;
}

async function notifyWin(env, user, key, appliedMsg = null, couponId = null, ads = []) {
  const L = user.lang || 'ua';
  let text = `🎡 Ви виграли: <b>${esc(PRIZES[key][L] || PRIZES[key].ua)}</b>`;
  if (appliedMsg) text += `\n\n✅ ${esc(appliedMsg)}`;
  else if (couponId && ads.length) text += '\n\nОберіть оголошення, до якого застосувати приз:';
  else if (couponId) text += `\n\nПриз збережено як купон 🎟 на ${COUPON_DAYS} днів. Він застосується, коли ви подасте оголошення (або оберіть його в «Мій кабінет» на сайті).`;
  const kb = couponId && ads.length ? { inline_keyboard: ads.map((a) => [{ text: `#${adNo(a.id)} ${a.title.slice(0, 40)}`, callback_data: `wh:use:${couponId}:${a.id}` }]) } : undefined;
  await send(env, user.id, text, { parse_mode: 'HTML', ...(kb ? { reply_markup: kb } : {}) });
}

async function starAllAds(env, uid) {
  const { results } = await env.DB.prepare("SELECT * FROM ads WHERE user_id = ? AND status = 'published' AND star = 0").bind(uid).all();
  for (const ad of results) {
    ad.star = 1;
    await env.DB.prepare('UPDATE ads SET star = 1 WHERE id = ?').bind(ad.id).run();
    await refreshChannelPost(env, ad);
  }
}

// ───────────────────────────── coupons ─────────────────────────────

export async function useCoupon(env, user, couponId, adId) {
  const c = await env.DB.prepare('SELECT * FROM wheel_coupons WHERE id = ?').bind(couponId).first();
  if (!c || c.user_id !== user.id) return { ok: false, error: 'not_found' };
  if (c.status !== 'new') return { ok: false, error: 'used' };
  const ad = await getAd(env, adId);
  // A prize works only for the winner's own published ad.
  if (!ad || ad.user_id !== user.id || ad.status !== 'published') return { ok: false, error: 'ad' };
  // The same ad (same phone/nick) can't collect prizes from several accounts in one week.
  if (ad.ckeys) {
    const keys = ad.ckeys.split(',').filter(Boolean);
    if (keys.length) {
      const where = keys.map(() => 'a.ckeys LIKE ?').join(' OR ');
      const other = await env.DB.prepare(
        `SELECT c.user_id FROM wheel_coupons c JOIN ads a ON a.id = c.ad_id WHERE c.user_id != ? AND c.used_at > ? AND (${where}) LIMIT 1`
      ).bind(user.id, now() - 7 * DAY, ...keys.map((k) => `%,${k},%`)).first();
      if (other) {
        await flagSuspect(env, user.id, 'wheel_multi', `приз колеса для #${adNo(ad.id)}, яке вже отримувало приз з іншого акаунта`, [other.user_id]);
        return { ok: false, error: 'week_limit' };
      }
    }
  }
  let msg;
  if (c.kind === 'bump') {
    const r = await bumpAd(env, ad, { free: false }); // a prize: out of turn, does not use the weekly free bump
    if (!r.ok) return { ok: false, error: 'publish' };
    msg = `Оголошення #${adNo(ad.id)} піднято нагору в каналі й на сайті.`;
  } else if (c.kind === 'extend') {
    await env.DB.prepare('UPDATE ads SET expires_at = MAX(COALESCE(expires_at, ?), ?) + ?, reminded = 0 WHERE id = ?').bind(now(), now(), 30 * DAY, ad.id).run();
    msg = `Оголошення #${adNo(ad.id)} продовжено на 30 днів.`;
  } else if (c.kind === 'pin') {
    await env.DB.prepare("UPDATE wheel_coupons SET status = 'queued', ad_id = ?, used_at = ? WHERE id = ?").bind(ad.id, now(), c.id).run();
    await processPins(env);
    const now2 = await env.DB.prepare('SELECT status FROM wheel_coupons WHERE id = ?').bind(c.id).first();
    return { ok: true, msg: now2.status === 'active' ? `Оголошення #${adNo(ad.id)} закріплено в каналі на 7 днів.` : `Оголошення #${adNo(ad.id)} стоїть у черзі на закріп і буде закріплене автоматично.` };
  }
  await env.DB.prepare("UPDATE wheel_coupons SET status = 'used', ad_id = ?, used_at = ? WHERE id = ?").bind(ad.id, now(), c.id).run();
  await logEvent(env, 'wheel_use', user.id, `${c.kind}:${ad.id}`);
  return { ok: true, msg };
}

// One pinned "Оголошення тижня" at a time; the next one waits. Unpinned automatically after 7 days.
export async function processPins(env) {
  const { results: done } = await env.DB.prepare("SELECT * FROM wheel_coupons WHERE kind = 'pin' AND status = 'active' AND until < ?").bind(now()).all();
  for (const c of done) await unpin(env, c, 'термін минув');
  const active = await env.DB.prepare("SELECT 1 FROM wheel_coupons WHERE kind = 'pin' AND status = 'active'").first();
  if (active) return;
  const { results: queue } = await env.DB.prepare("SELECT * FROM wheel_coupons WHERE kind = 'pin' AND status = 'queued' ORDER BY used_at LIMIT 5").all();
  for (const c of queue) {
    const ad = await getAd(env, c.ad_id);
    if (!ad || ad.status !== 'published') {           // ad gone: the prize goes back as a coupon
      await env.DB.prepare("UPDATE wheel_coupons SET status = 'new', ad_id = NULL WHERE id = ?").bind(c.id).run();
      continue;
    }
    const rep = await env.DB.prepare("SELECT 1 FROM reports WHERE ad_id = ? AND status != 'closed'").bind(ad.id).first();
    if (rep) continue;                                   // waits until the report is closed
    const ids = JSON.parse(ad.channel_msg_ids || '[]');
    const r = await tg(env, 'pinChatMessage', { chat_id: env.CHANNEL_ID, message_id: ids[0], disable_notification: true });
    if (!r.ok) continue;
    await env.DB.prepare("UPDATE wheel_coupons SET status = 'active', starts_at = ?, until = ? WHERE id = ?").bind(now(), now() + PIN_DAYS * DAY, c.id).run();
    const u = await getUser(env, c.user_id);
    if (u) await sendSys(env, u.id, `📌 Ваше оголошення #${adNo(ad.id)} закріплено в каналі на 7 днів. Вітаємо!`, {}, `/ad/${ad.id}`);
    if (env.OWNER_ID) {
      await send(env, env.OWNER_ID, `📌 Колесо: закріплено #${adNo(ad.id)} «${esc(ad.title)}» на тиждень.\nПереможець: ${esc(whoName(u))}`,
        { parse_mode: 'HTML', reply_markup: { inline_keyboard: [[{ text: '📌 Відкріпити', callback_data: `wh:unpin:${c.id}` }]] } });
    }
    return;
  }
}

export async function unpin(env, c, why) {
  const ad = await getAd(env, c.ad_id);
  const ids = ad ? JSON.parse(ad.channel_msg_ids || '[]') : [];
  if (ids.length) await tg(env, 'unpinChatMessage', { chat_id: env.CHANNEL_ID, message_id: ids[0] });
  await env.DB.prepare("UPDATE wheel_coupons SET status = 'used', until = ? WHERE id = ?").bind(now(), c.id).run();
  await logEvent(env, 'wheel_unpin', c.user_id, why);
}

// ───────────────────────────── Telegram Premium ─────────────────────────────

async function paidPrize(env, user, spinId, key, isSuspect) {
  const p = PRIZES[key];
  const member = await env.DB.prepare('SELECT COALESCE(SUM(msgs), 0) AS m FROM member_days WHERE user_id = ?').bind(user.id).first();
  const ads = await env.DB.prepare("SELECT COUNT(*) AS n FROM ads WHERE user_id = ? AND status IN ('published','expired')").bind(user.id).first();
  const days = Math.floor((now() - (await memberSince(env, user))) / DAY);
  const fundBefore = await fund(env);
  const checks = [
    { ok: true, line: `У каналі та групі: ${days} дн.` },
    { ok: member.m > 0 || ads.n > 0, line: `Активність: ${member.m} повідомлень, ${ads.n} оголошень` },
    { ok: !isSuspect, line: isSuspect ? 'Є в списку «Підозрілі»' : 'Пов’язаних акаунтів не знайдено' },
    { ok: true, line: 'Premium за останні 6 міс.: не вигравав(ла)' },
  ];
  const allOk = checks.every((c) => c.ok);
  await env.DB.prepare("UPDATE wheel_spins SET status = ? WHERE id = ?").bind(allOk ? 'done' : 'pending', spinId).run();
  let result;
  if (allOk) result = await givePremium(env, user, spinId, key);
  const report = await paidReport(env, user, spinId, key, checks, fundBefore, result);
  await send(env, env.OWNER_ID, report, {
    parse_mode: 'HTML',
    ...(allOk && result && result.ok ? {} : { reply_markup: { inline_keyboard: [[{ text: '🎁 Вручити', callback_data: `wh:give:${spinId}` }, { text: '✖️ Відмовити', callback_data: `wh:deny:${spinId}` }]] } }),
  });
  const L = user.lang || 'ua';
  await send(env, user.id, `🎡 Ви виграли: <b>${esc(p[L] || p.ua)}</b>! 🎉\n\n` + (allOk && result && result.ok
    ? 'Подарунок уже надіслано на ваш акаунт Telegram.'
    : 'Приз буде вручено після перевірки. Ми повідомимо вас.'), { parse_mode: 'HTML' });
  return { key };
}

export async function givePremium(env, user, spinId, key) {
  const p = PRIZES[key];
  const bal = await tg(env, 'getMyStarBalance', {});
  if (bal.ok && bal.result && Number(bal.result.amount) < p.stars) {
    await env.DB.prepare("UPDATE wheel_spins SET status = 'pending', note = ? WHERE id = ?").bind('недостатньо зірок на балансі бота', spinId).run();
    return { ok: false, error: `на балансі бота ${bal.result.amount} ⭐, потрібно ${p.stars}` };
  }
  const r = await tg(env, 'giftPremiumSubscription', { user_id: user.id, month_count: p.months, star_count: p.stars, text: 'Подарунок від спільноти ВУС 🎡' });
  if (!r.ok) {
    await env.DB.prepare("UPDATE wheel_spins SET status = 'pending', note = ? WHERE id = ?").bind(String(r.description || 'помилка').slice(0, 200), spinId).run();
    return { ok: false, error: r.description || 'помилка Telegram' };
  }
  await addFund(env, -p.stars, `${p.short} → ID ${user.id} (обертання №${spinId})`);
  await env.DB.prepare("UPDATE wheel_spins SET status = 'given', note = NULL WHERE id = ?").bind(spinId).run();
  await logAction(env, 0, 'wheel_premium', user.id, `${p.short}, обертання №${spinId}`);
  return { ok: true };
}

async function paidReport(env, user, spinId, key, checks, fundBefore, result) {
  const p = PRIZES[key];
  const sp = await env.DB.prepare('SELECT * FROM wheel_spins WHERE id = ?').bind(spinId).first();
  const city = await env.DB.prepare('SELECT city FROM ads WHERE user_id = ? ORDER BY id DESC LIMIT 1').bind(user.id).first();
  const tot = await env.DB.prepare("SELECT COUNT(*) AS n FROM wheel_spins WHERE prize IN ('prem3','prem12') AND status = 'given'").first();
  const spent = await env.DB.prepare("SELECT COALESCE(-SUM(delta), 0) AS n FROM wheel_fund_log WHERE delta < 0").first();
  const d = kyivDate(sp.created_at);
  const p2 = (x) => String(x).padStart(2, '0');
  let s = `💎 <b>Виграш ${esc(p.short)}</b>\n👤 ${esc(whoName(user))} (ID ${user.id})${city ? ', ' + esc(city.city) : ''}\n`;
  for (const c of checks) s += `${c.ok ? '✅' : '❌'} ${esc(c.line)}\n`;
  s += `🎲 Обертання №${spinId} · ${p2(d.getUTCDate())}.${p2(d.getUTCMonth() + 1)} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())} · шанс ${sp.chance}%\n`;
  s += `💰 Фонд: ${fundBefore} ⭐ → ${await fund(env)} ⭐\n`;
  if (result && result.ok) s += '🎁 Telegram підтвердив вручення: ✅\n';
  else if (result) s += `⚠️ Не вручено автоматично: ${esc(result.error)}\n`;
  else s += '⏸ Не вручено автоматично, бо не всі перевірки пройдено. Вирішіть кнопками нижче.\n';
  s += `\n📊 Усього платних призів: ${tot.n} · витрачено ${spent.n} ⭐`;
  return s;
}

// Owner buttons from the report and the admin panel.
export async function decidePaid(env, spinId, give, by) {
  const sp = await env.DB.prepare('SELECT * FROM wheel_spins WHERE id = ?').bind(spinId).first();
  if (!sp || !PAID.has(sp.prize)) return { ok: false, msg: 'Не знайдено' };
  if (sp.status === 'given') return { ok: true, msg: 'Вже вручено' };
  if (sp.status === 'denied') return { ok: true, msg: 'Вже відмовлено' };
  const user = await getUser(env, sp.user_id);
  if (!give) {
    await env.DB.prepare("UPDATE wheel_spins SET status = 'denied' WHERE id = ?").bind(spinId).run();
    await logAction(env, by, 'wheel_deny', sp.user_id, `обертання №${spinId}`);
    if (user) await send(env, user.id, '🎡 На жаль, перевірку виграшу не пройдено, і приз не може бути вручено. Якщо вважаєте це помилкою, напишіть через /idea.');
    return { ok: true, msg: 'Відмовлено' };
  }
  if ((await fund(env)) < PRIZES[sp.prize].stars) return { ok: false, msg: 'У фонді недостатньо зірок' };
  const r = await givePremium(env, user, spinId, sp.prize);
  if (r.ok && user) await send(env, user.id, '🎁 Ваш Telegram Premium надіслано! Дякуємо, що ви з ВУС.');
  return { ok: r.ok, msg: r.ok ? '🎁 Вручено' : `Помилка: ${r.error}` };
}

// ───────────────────────────── public info ─────────────────────────────

export async function winners(env, limit = 20) {
  const { results } = await env.DB.prepare(
    "SELECT s.prize, s.created_at, u.first_name, (SELECT city FROM ads WHERE user_id = s.user_id ORDER BY id DESC LIMIT 1) AS city FROM wheel_spins s LEFT JOIN users u ON u.id = s.user_id WHERE s.prize != 'nothing' AND s.status NOT IN ('denied','pending','void') ORDER BY s.id DESC LIMIT ?"
  ).bind(limit).all();
  const label = (k) => (PRIZES[k] ? PRIZES[k].short : /^raf\d+$/.test(k) ? `💎 Premium ${k.slice(3)} міс.` : k);
  return results.map((r) => ({ name: (r.first_name || 'Учасник').split(' ')[0].slice(0, 20), city: r.city || null, prize: r.prize, label: label(r.prize), ts: r.created_at }));
}

export async function weekSummary(env) {
  const wk = weekOf() ;
  const r = await env.DB.prepare("SELECT COUNT(*) AS spins, SUM(CASE WHEN prize != 'nothing' THEN 1 ELSE 0 END) AS prizes, SUM(CASE WHEN prize = 'pin' THEN 1 ELSE 0 END) AS pins FROM wheel_spins WHERE week = ?").bind(wk).first();
  return { spins: r.spins || 0, prizes: r.prizes || 0, pins: r.pins || 0 };
}

export async function couponsOf(env, uid) {
  const { results } = await env.DB.prepare(
    "SELECT * FROM wheel_coupons WHERE user_id = ? AND (status IN ('new','queued') OR (status = 'active' AND until > ?)) ORDER BY id DESC LIMIT 20"
  ).bind(uid, now()).all();
  return results.map((c) => ({ id: c.id, kind: c.kind, label: PRIZES[c.kind].ua, status: c.status, until: c.until, expires: c.expires_at, ad: c.ad_id }));
}

// ───────────────────────────── cron (hourly) ─────────────────────────────

export async function cronWheel(env) {
  if (!(await wheelOn(env))) return;
  await processPins(env);
  await env.DB.prepare("UPDATE wheel_coupons SET status = 'expired' WHERE status = 'new' AND expires_at < ?").bind(now()).run();
  // Coupons waiting for an ad: if the person now has exactly one published ad, extend/pin apply by themselves.
  const { results } = await env.DB.prepare("SELECT * FROM wheel_coupons WHERE status = 'new' AND kind IN ('extend','pin') LIMIT 50").all();
  for (const c of results) {
    const ads = await ownPublished(env, c.user_id);
    if (ads.length !== 1) continue;
    const u = await getUser(env, c.user_id);
    if (!u) continue;
    const r = await useCoupon(env, u, c.id, ads[0].id);
    if (r.ok) await sendSys(env, u.id, `🎟 Ваш приз з колеса застосовано: ${r.msg}`);
  }
  // People who opened the wheel too early: tell them when it opens.
  const { results: waiting } = await env.DB.prepare('SELECT * FROM wheel_wait WHERE notified = 0 LIMIT 50').all();
  for (const w of waiting) {
    const u = await getUser(env, w.user_id);
    if (!u) continue;
    if (now() - (await memberSince(env, u)) < WHEEL_MIN_DAYS * DAY) continue;
    await env.DB.prepare('UPDATE wheel_wait SET notified = 1 WHERE user_id = ?').bind(u.id).run();
    const url = env.SITE_URL ? `${env.SITE_URL}/koleso` : null;
    await sendSys(env, u.id, '🎡 Колесо фортуни для вас відкрите! Крутіть раз на тиждень і отримуйте бонусні обертання за друзів.',
      url ? { reply_markup: { inline_keyboard: [[{ text: '🎡 Крутити колесо', url }]] } } : {}, '/koleso');
  }
}

// ───────────────────────────── bot buttons ─────────────────────────────

export async function onWheelButton(env, user, cq, parts) {
  const answer = (text) => tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: text || '' });
  const isOwner = env.OWNER_ID && String(user.id) === String(env.OWNER_ID);
  if (parts[1] === 'use') {
    const r = await useCoupon(env, user, Number(parts[2]), Number(parts[3]));
    if (r.ok && cq.message) await tg(env, 'editMessageReplyMarkup', { chat_id: cq.message.chat.id, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [] } });
    if (r.ok) await send(env, user.id, `✅ ${r.msg}`);
    return answer(r.ok ? 'Готово' : r.error === 'week_limit' ? 'Це оголошення вже отримувало приз цього тижня' : 'Не вдалося застосувати');
  }
  if (!isOwner) return answer();
  if (parts[1] === 'give' || parts[1] === 'deny') {
    const r = await decidePaid(env, Number(parts[2]), parts[1] === 'give', user.id);
    if (r.ok && cq.message) await tg(env, 'editMessageReplyMarkup', { chat_id: cq.message.chat.id, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [] } });
    if (cq.message) await send(env, user.id, r.msg);
    return answer(r.msg);
  }
  if (parts[1] === 'unpin') {
    const c = await env.DB.prepare('SELECT * FROM wheel_coupons WHERE id = ?').bind(Number(parts[2])).first();
    if (c && c.status === 'active') await unpin(env, c, 'власник відкріпив');
    if (cq.message) await tg(env, 'editMessageReplyMarkup', { chat_id: cq.message.chat.id, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [] } });
    return answer('Відкріплено');
  }
  return answer();
}
