// 🎁 Telegram Premium raffle on the wheel page.
// The owner starts a raffle in the admin panel: end date + prizes (3/6/12 months, how many, chance of each).
// A person spins the raffle wheel only for friends invited by their own link after the start:
// 1 friend in the channel AND the group = 1 spin. Other sectors are the usual wheel prizes.
// A Premium win goes to the admin channel as a card; only the owner (or people the owner allowed) confirm or deny.
// Leaving before payout returns the prize to the raffle; leaving after payout puts the winner on the raffle blacklist
// (they can still spin, but can never win Premium again).

import {
  tg, now, esc, send, sendSys, sendHtml, getUser, getSetting, setSetting, logEvent, logAction, userLabel, findUser,
  isOwner, setSession, clearSession, kyivDate,
} from './common.js';
import { membership } from './community.js';
import { chances as wheelChances, settle, PRIZES } from './wheel.js';

export const RAF_MONTHS = [3, 6, 12];
export const RAF_STARS = { 3: 1000, 6: 1500, 12: 2500 };       // price of a Premium gift paid from the bot's Stars balance
export const rafKey = (m) => `raf${m}`;
export const RAF_LABEL = (m) => `💎 Telegram Premium на ${m} міс.`;
export const RAF_SHORT = (m) => `💎 Premium ${m} міс.`;
export const isRafKey = (k) => /^raf(3|6|12)$/.test(k || '');
const monthsOf = (k) => Number(String(k).slice(3));
// Normal prizes that make sense on the raffle wheel (no fund Premium, no "one more weekly spin").
const NORMAL = ['bump', 'plus3', 'nothing', 'extend', 'star', 'pin'];
const LIVE = ['review', 'confirmed', 'paid'];   // a win that holds a prize from the pool

const rand = () => crypto.getRandomValues(new Uint32Array(1))[0] / 4294967296;
const p2 = (x) => String(x).padStart(2, '0');
const dateStr = (ts) => { const d = kyivDate(ts); return `${p2(d.getUTCDate())}.${p2(d.getUTCMonth() + 1)}.${d.getUTCFullYear()}`; };
const dateTime = (ts) => { const d = kyivDate(ts); return `${dateStr(ts)} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`; };

// ───────────────────────────── raffle itself ─────────────────────────────

// Accepts both 0.1 and 0,1.
const num = (v) => { const n = Number(String(v == null ? '' : v).trim().replace(',', '.')); return Number.isFinite(n) ? n : 0; };
const badNum = (v) => { const sv = String(v == null ? '' : v).trim(); return sv !== '' && !Number.isFinite(Number(sv.replace(',', '.'))); };

function parsePrizes(raw) {
  let list = [];
  try { list = JSON.parse(raw || '[]'); } catch (e) { list = []; }
  return list.filter((p) => RAF_MONTHS.includes(Number(p.months))).map((p) => ({ months: Number(p.months), count: Math.max(0, Math.floor(num(p.count))), chance: Math.max(0, Math.min(100, num(p.chance))) }));
}

export async function activeRaffle(env) {
  const r = await env.DB.prepare("SELECT * FROM raffles WHERE status = 'active' ORDER BY id DESC LIMIT 1").first();
  if (!r) return null;
  if (r.ends_at && r.ends_at <= now()) { await endRaffle(env, r.id, 0); return null; }
  r.prizes = parsePrizes(r.prizes);
  return r;
}

// Prizes with what is still left in the pool.
export async function prizesLeft(env, raffle) {
  const out = [];
  for (const p of raffle.prizes) {
    const used = await env.DB.prepare(`SELECT COUNT(*) AS n FROM raffle_wins WHERE raffle_id = ? AND months = ? AND status IN ('review','confirmed','paid')`).bind(raffle.id, p.months).first();
    out.push({ ...p, left: Math.max(0, p.count - used.n) });
  }
  return out;
}

// Sectors of the raffle wheel: each Premium with its own chance, the rest shared by the usual prizes.
export async function raffleSectors(env, raffle) {
  const prizes = await prizesLeft(env, raffle);
  const list = [];
  let premTotal = 0;
  for (const p of prizes) {
    if (!p.left) continue;   // shown while gifts are left, even at 0%: the odds table says the real chance
    const w = Math.max(0, Math.min(p.chance, 100 - premTotal));
    premTotal += w;
    list.push({ key: rafKey(p.months), w, label: RAF_LABEL(p.months), short: RAF_SHORT(p.months) });
  }
  const c = await wheelChances(env);
  const normal = NORMAL.filter((k) => c[k] > 0);
  const nTotal = normal.reduce((s, k) => s + c[k], 0) || 1;
  const rest = Math.max(0, 100 - premTotal);
  for (const k of normal) if (rest > 0) list.push({ key: k, w: (c[k] / nTotal) * rest, label: PRIZES[k].ua, short: PRIZES[k].short });
  const total = list.reduce((s, x) => s + x.w, 0) || 1;
  return list.map((x) => ({ ...x, chance: Math.round((x.w / total) * 10000) / 100 }));
}

export async function createRaffle(env, by, input) {
  if (await activeRaffle(env)) return { ok: false, msg: 'Уже є активний розіграш. Спочатку завершіть його.' };
  const title = String(input.title || '').trim().slice(0, 80) || 'Розіграш Telegram Premium';
  const raw = Array.isArray(input.prizes) ? input.prizes : [];
  if (raw.some((p) => badNum(p.chance) || num(p.chance) < 0 || num(p.chance) > 100)) return { ok: false, msg: 'Шанс кожного призу має бути від 0 до 100%.' };
  const prizes = parsePrizes(JSON.stringify(input.prizes || [])).filter((p) => p.count > 0);
  if (!prizes.length) return { ok: false, msg: 'Додайте хоча б один приз: строк, кількість і шанс.' };
  const merged = {};
  for (const p of prizes) {
    if (!merged[p.months]) merged[p.months] = { ...p };
    else { merged[p.months].count += p.count; merged[p.months].chance = p.chance; }
  }
  const list = Object.values(merged);
  if (list.reduce((s, p) => s + p.chance, 0) > 100) return { ok: false, msg: 'Сума шансів Premium не може бути більшою за 100%.' };
  const ends = Number(input.ends_at);
  if (!Number.isFinite(ends) || ends <= now() + 3600) return { ok: false, msg: 'Вкажіть дату завершення в майбутньому.' };
  const r = await env.DB.prepare("INSERT INTO raffles (title, status, prizes, started_at, ends_at, created_by) VALUES (?, 'active', ?, ?, ?, ?)")
    .bind(title, JSON.stringify(list), now(), Math.floor(ends), by).run();
  await logAction(env, by, 'raffle_start', null, `${title}: ${list.map((p) => `${p.count}×${p.months} міс. (${p.chance}%)`).join(', ')}`);
  return { ok: true, id: r.meta.last_row_id, msg: 'Розіграш запущено' };
}

// Change gifts and chances of the running raffle without ending it.
export async function updateRaffle(env, by, input) {
  const ra = await activeRaffle(env);
  if (!ra) return { ok: false, msg: 'Активного розіграшу немає' };
  const raw = Array.isArray(input.prizes) ? input.prizes : [];
  if (raw.some((p) => badNum(p.chance) || num(p.chance) < 0 || num(p.chance) > 100)) return { ok: false, msg: 'Шанс кожного призу має бути від 0 до 100%.' };
  const list = parsePrizes(JSON.stringify(raw));
  if (list.reduce((s, p) => s + p.chance, 0) > 100) return { ok: false, msg: 'Сума шансів Premium не може бути більшою за 100%.' };
  for (const p of list) {
    const used = await env.DB.prepare("SELECT COUNT(*) AS n FROM raffle_wins WHERE raffle_id = ? AND months = ? AND status IN ('review','confirmed','paid')").bind(ra.id, p.months).first();
    if (p.count < used.n) return { ok: false, msg: `Premium на ${p.months} міс. уже виграли ${used.n} раз(и): кількість не може бути меншою.` };
  }
  const keep = list.filter((p) => p.count > 0);
  if (!keep.length) return { ok: false, msg: 'Залиште хоча б один приз.' };
  await env.DB.prepare('UPDATE raffles SET prizes = ? WHERE id = ?').bind(JSON.stringify(keep), ra.id).run();
  await logAction(env, by, 'raffle_edit', null, keep.map((p) => `${p.count}×${p.months} міс. (${p.chance}%)`).join(', '));
  return { ok: true, msg: 'Збережено' };
}

export async function endRaffle(env, id, by) {
  const r = await env.DB.prepare("UPDATE raffles SET status = 'ended', ended_at = ? WHERE id = ? AND status = 'active'").bind(now(), id).run();
  if (!r.meta || !r.meta.changes) return { ok: false, msg: 'Розіграш уже завершено' };
  const raffle = await env.DB.prepare('SELECT * FROM raffles WHERE id = ?').bind(id).first();
  await env.DB.prepare("UPDATE raffle_tickets SET status = 'expired' WHERE raffle_id = ? AND status = 'new'").bind(id).run();
  await logAction(env, by || 0, 'raffle_end', null, raffle.title);
  const { results } = await env.DB.prepare("SELECT w.*, u.first_name FROM raffle_wins w LEFT JOIN users u ON u.id = w.user_id WHERE w.raffle_id = ? AND w.status IN ('confirmed','paid') ORDER BY w.id").bind(id).all();
  let text = `🏁 <b>Розіграш «${esc(raffle.title)}» завершено.</b>\n\n`;
  text += results.length
    ? 'Переможці:\n' + results.map((w) => `🎉 ${esc((w.first_name || 'Учасник').split(' ')[0])} — Telegram Premium на ${w.months} міс.`).join('\n') + '\n\nВітаємо і дякуємо всім, хто запрошував друзів 💙💛'
    : 'Цього разу Premium нікому не випав. Дякуємо всім за участь 💙💛';
  await sendHtml(env, env.CHANNEL_ID, text);
  const review = await env.DB.prepare("SELECT COUNT(*) AS n FROM raffle_wins WHERE raffle_id = ? AND status = 'review'").bind(id).first();
  if (env.OWNER_ID) await send(env, env.OWNER_ID, `🏁 Розіграш «${raffle.title}» завершено. Переможців: ${results.length}.` + (review.n ? `\n⏳ Ще ${review.n} виграш(ів) чекають на ваше рішення в каналі адмінів.` : ''));
  return { ok: true, msg: 'Розіграш завершено' };
}

// ───────────────────────────── spins for friends ─────────────────────────────

// Friends invited by the person's own link after the start, now in the channel and the group, become tickets.
async function syncTickets(env, raffle, uid) {
  const { results } = await env.DB.prepare(
    `SELECT r.invitee_id FROM referrals r WHERE r.inviter_id = ? AND r.joined_at >= ? AND r.status IN ('pending','counted')
     AND r.invitee_id NOT IN (SELECT invitee_id FROM raffle_tickets WHERE raffle_id = ?) ORDER BY r.joined_at LIMIT 15`
  ).bind(uid, raffle.started_at, raffle.id).all();
  for (const r of results) {
    const banned = await env.DB.prepare('SELECT banned FROM users WHERE id = ?').bind(r.invitee_id).first();
    if (banned && banned.banned) continue;
    const m = await membership(env, r.invitee_id);
    if (!m.ch || !m.gr) continue;   // not yet in both: counted later, when they are
    await env.DB.prepare("INSERT INTO raffle_tickets (raffle_id, inviter_id, invitee_id, status, created_at) VALUES (?, ?, ?, 'new', ?) ON CONFLICT(raffle_id, invitee_id) DO NOTHING")
      .bind(raffle.id, uid, r.invitee_id, now()).run();
  }
}

export async function raffleInfo(env, raffle, uid) {
  await syncTickets(env, raffle, uid);
  const t = await env.DB.prepare("SELECT SUM(CASE WHEN status = 'new' THEN 1 ELSE 0 END) AS left, COUNT(*) AS total FROM raffle_tickets WHERE raffle_id = ? AND inviter_id = ?").bind(raffle.id, uid).first();
  const waiting = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM referrals WHERE inviter_id = ? AND joined_at >= ? AND status IN ('pending','counted')
     AND invitee_id NOT IN (SELECT invitee_id FROM raffle_tickets WHERE raffle_id = ?)`
  ).bind(uid, raffle.started_at, raffle.id).first();
  const won = await env.DB.prepare("SELECT months, status FROM raffle_wins WHERE raffle_id = ? AND user_id = ? AND status IN ('review','confirmed','paid') LIMIT 1").bind(raffle.id, uid).first();
  const link = await env.DB.prepare("SELECT invite_link FROM ref_links WHERE user_id = ? AND track != 'group' ORDER BY created_at LIMIT 1").bind(uid).first();
  return { left: t.left || 0, total: t.total || 0, waiting: waiting.n, won: won || null, link: link ? link.invite_link : null };
}

async function isShadow(env, uid) {
  return !!(await env.DB.prepare('SELECT 1 AS x FROM raffle_shadow WHERE user_id = ?').bind(uid).first());
}

function pick(list) {
  const total = list.reduce((s, x) => s + x.w, 0);
  const roll = rand();
  let acc = 0;
  for (const s of list) { acc += s.w / total; if (roll < acc) return { s, roll }; }
  return { s: list[list.length - 1], roll };
}

export async function raffleSpin(env, user) {
  const raffle = await activeRaffle(env);
  if (!raffle) return { ok: false, error: 'no_raffle' };
  const list = await raffleSectors(env, raffle);
  if (!list.length) return { ok: false, error: 'no_raffle' };

  // The owner spins without limits; nothing is saved or given.
  if (isOwner(env, user.id)) {
    const { s } = pick(list);
    return { ok: true, test: true, sector: s.key, prize: s.key, label: s.label, left: 999 };
  }
  if (user.banned) return { ok: false, error: 'banned' };
  const m = await membership(env, user.id);
  if (!m.ch || !m.gr) return { ok: false, error: 'membership' };

  await syncTickets(env, raffle, user.id);
  // Take the oldest ticket whose friend is still in the channel and the group.
  let ticket = null;
  for (let i = 0; i < 5 && !ticket; i++) {
    const tk = await env.DB.prepare("SELECT * FROM raffle_tickets WHERE raffle_id = ? AND inviter_id = ? AND status = 'new' ORDER BY id LIMIT 1").bind(raffle.id, user.id).first();
    if (!tk) return { ok: false, error: 'no_spins' };
    const fm = await membership(env, tk.invitee_id);
    if (!fm.ch || !fm.gr) { await env.DB.prepare("UPDATE raffle_tickets SET status = 'void' WHERE id = ? AND status = 'new'").bind(tk.id).run(); continue; }
    const r = await env.DB.prepare("UPDATE raffle_tickets SET status = 'used' WHERE id = ? AND status = 'new'").bind(tk.id).run();
    if (r.meta && r.meta.changes) ticket = tk;
    else return { ok: false, error: 'busy' };
  }
  if (!ticket) return { ok: false, error: 'no_spins' };

  const { s, roll } = pick(list);
  let key = s.key;
  if (isRafKey(key)) {
    // One Premium per person per raffle; the blacklist never wins; the pool may have run out a second ago.
    const already = await env.DB.prepare("SELECT 1 AS x FROM raffle_wins WHERE raffle_id = ? AND user_id = ? AND status IN ('review','confirmed','paid')").bind(raffle.id, user.id).first();
    const left = (await prizesLeft(env, raffle)).find((p) => p.months === monthsOf(key));
    if (already || (await isShadow(env, user.id)) || !left || left.left <= 0) key = 'bump';
  }
  const ins = await env.DB.prepare(
    "INSERT INTO wheel_spins (user_id, week, slot, sector, prize, roll, chance, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(user.id, -raffle.id, ticket.id, s.key, key, roll, s.chance, isRafKey(key) ? 'pending' : 'done', now()).run();
  const spinId = ins.meta.last_row_id;
  await env.DB.prepare('UPDATE raffle_tickets SET spin_id = ? WHERE id = ?').bind(spinId, ticket.id).run();
  await logEvent(env, 'raffle_spin', user.id, key);

  let note = null;
  if (isRafKey(key)) await premiumWin(env, raffle, user, spinId, monthsOf(key), ticket.invitee_id);
  else note = (await settle(env, user, spinId, key)).note || null;
  const info = await raffleInfo(env, raffle, user.id);
  const label = isRafKey(key) ? RAF_LABEL(monthsOf(key)) : PRIZES[key].ua;
  return { ok: true, spinId, sector: s.key === key ? s.key : key, prize: key, label, note, left: info.left, premium: isRafKey(key) };
}

// ───────────────────────────── Premium win: card for the admin channel ─────────────────────────────

async function activityOf(env, uid) {
  const msgs = await env.DB.prepare('SELECT COALESCE(SUM(msgs), 0) AS m FROM member_days WHERE user_id = ?').bind(uid).first();
  const ads = await env.DB.prepare("SELECT COUNT(*) AS n FROM ads WHERE user_id = ? AND status IN ('published','expired','sold')").bind(uid).first();
  const ev = await env.DB.prepare('SELECT COUNT(*) AS n FROM events WHERE user_id = ?').bind(uid).first();
  return { msgs: msgs.m, ads: ads.n, events: ev.n };
}

async function cardText(env, win) {
  const raffle = await env.DB.prepare('SELECT * FROM raffles WHERE id = ?').bind(win.raffle_id).first();
  const u = await getUser(env, win.user_id);
  const a = await activityOf(env, win.user_id);
  const since = u && u.created_at ? dateStr(u.created_at) : '?';
  const spins = await env.DB.prepare('SELECT COUNT(*) AS n FROM wheel_spins WHERE user_id = ? AND week = ?').bind(win.user_id, -win.raffle_id).first();
  const suspect = await env.DB.prepare("SELECT 1 AS x FROM suspects WHERE user_id = ? AND status IN ('open','watch')").bind(win.user_id).first();
  const shadow = await isShadow(env, win.user_id);
  let s = `🎁 <b>Розіграш «${esc(raffle.title)}»</b>\n💎 Виграш: <b>Telegram Premium на ${win.months} міс.</b>\n🕒 ${dateTime(win.created_at)} · виграш №${win.id}\n\n`;
  s += `👤 <b>Переможець:</b> ${userLabel(u, win.user_id)}\n`;
  s += `У боті з ${since} · повідомлень у групі: ${a.msgs} · оголошень: ${a.ads} · дій у боті: ${a.events}\n`;
  s += `Обертань у цьому розіграші: ${spins.n}\n`;
  if (suspect) s += '⚠️ Є в списку «Підозрілі»\n';
  if (shadow) s += '⛔ У чорному списку розіграшів\n';
  const { results } = await env.DB.prepare('SELECT * FROM raffle_tickets WHERE raffle_id = ? AND inviter_id = ? ORDER BY id LIMIT 12').bind(win.raffle_id, win.user_id).all();
  s += `\n👥 <b>Запросив у розіграші (${results.length}):</b>\n`;
  for (const tk of results) {
    const f = await getUser(env, tk.invitee_id);
    const fm = await membership(env, tk.invitee_id);
    const fa = await activityOf(env, tk.invitee_id);
    s += `${tk.invitee_id === win.invitee_id ? '🎟 ' : '• '}${userLabel(f, tk.invitee_id)}\n` +
      `   канал ${fm.ch ? '✅' : '❌'} · група ${fm.gr ? '✅' : '❌'} · повідомлень ${fa.msgs} · оголошень ${fa.ads} · дій у боті ${fa.events}\n`;
  }
  s += '\n🎟 — друг, за якого було це обертання.';
  return s;
}

const STATUS_LINE = {
  confirmed: (w, by) => `\n\n✅ <b>Підтверджено</b> (${by}). Чекає на вручення.`,
  paid: (w, by) => `\n\n🎁 <b>Вручено</b> (${by}).`,
  denied: (w, by) => `\n\n❌ <b>Відмовлено</b> (${by}): ${esc(w.reason || '')}\nПриз повернувся в розіграш.`,
  void: (w) => `\n\n↩️ <b>Скасовано:</b> ${esc(w.reason || '')}\nПриз повернувся в розіграш.`,
};

async function refreshCard(env, win, byName) {
  if (!win.card_chat || !win.card_msg_id) return;
  const text = (await cardText(env, win)) + (STATUS_LINE[win.status] ? STATUS_LINE[win.status](win, esc(byName || '')) : '');
  const kb = win.status === 'review' ? reviewButtons(win.id) : { inline_keyboard: [] };
  await tg(env, 'editMessageText', { chat_id: win.card_chat, message_id: win.card_msg_id, text: text.slice(0, 4000), parse_mode: 'HTML', disable_web_page_preview: true, reply_markup: kb });
}

const reviewButtons = (id) => ({ inline_keyboard: [[{ text: '✅ Підтвердити', callback_data: `raf:ok:${id}` }, { text: '❌ Відмовити', callback_data: `raf:no:${id}` }]] });

async function premiumWin(env, raffle, user, spinId, months, inviteeId) {
  const r = await env.DB.prepare("INSERT INTO raffle_wins (raffle_id, user_id, spin_id, months, invitee_id, status, created_at) VALUES (?, ?, ?, ?, ?, 'review', ?)")
    .bind(raffle.id, user.id, spinId, months, inviteeId, now()).run();
  const win = await env.DB.prepare('SELECT * FROM raffle_wins WHERE id = ?').bind(r.meta.last_row_id).first();
  const chat = env.ADMIN_CHAT_ID || env.OWNER_ID;
  const m = await sendHtml(env, chat, (await cardText(env, win)).slice(0, 4000), { reply_markup: reviewButtons(win.id) });
  if (m && m.ok) await env.DB.prepare('UPDATE raffle_wins SET card_chat = ?, card_msg_id = ? WHERE id = ?').bind(String(chat), m.result.message_id, win.id).run();
  await sendHtml(env, user.id, `🎁 Ви виграли в розіграші: <b>Telegram Premium на ${months} міс.</b>! 🎉\n\nЗараз ми перевіримо умови розіграшу і повідомимо вас. Будь ласка, залишайтеся в каналі й групі, і нехай ваші друзі теж залишаються, інакше приз повернеться в розіграш.`);
}

// ───────────────────────────── who may decide ─────────────────────────────

export async function judges(env) {
  try { return (JSON.parse((await getSetting(env, 'raffle_judges')) || '[]') || []).map(Number); } catch (e) { return []; }
}
export async function canJudge(env, uid) {
  return isOwner(env, uid) || (await judges(env)).includes(Number(uid));
}

// /raffleperm @нік — give or take the right to confirm raffle wins (owner only).
export async function onRafflePerm(env, owner, args) {
  const list = await judges(env);
  if (!args) {
    let s = '🎁 <b>Хто може підтверджувати виграші розіграшу</b>\n\nВласник — завжди.\n';
    for (const id of list) s += `• ${userLabel(await getUser(env, id), id)}\n`;
    s += '\n/raffleperm @нік — дати або забрати право.';
    return sendHtml(env, owner.id, s);
  }
  const u = await findUser(env, args.split(/\s+/)[0]);
  if (!u || u.unknown) return send(env, owner.id, 'Користувача не знайдено. Людина має хоч раз написати боту.');
  if (isOwner(env, u.id)) return send(env, owner.id, 'Власник і так може підтверджувати.');
  const has = list.includes(u.id);
  const next = has ? list.filter((x) => x !== u.id) : [...list, u.id];
  await setSetting(env, 'raffle_judges', JSON.stringify(next));
  await logAction(env, owner.id, 'raffle_perm', u.id, has ? 'забрано' : 'надано');
  return sendHtml(env, owner.id, has ? `➖ ${userLabel(u, u.id)} більше не може підтверджувати виграші.` : `✅ ${userLabel(u, u.id)} тепер може підтверджувати виграші розіграшу.`);
}

// ───────────────────────────── decisions ─────────────────────────────

const getWin = (env, id) => env.DB.prepare('SELECT * FROM raffle_wins WHERE id = ?').bind(id).first();

async function setSpinStatus(env, win, status) {
  if (win.spin_id) await env.DB.prepare('UPDATE wheel_spins SET status = ? WHERE id = ?').bind(status, win.spin_id).run();
}

// Prize goes back to the pool (denied or someone left before payout).
async function returnPrize(env, win, status, reason, by) {
  const r = await env.DB.prepare("UPDATE raffle_wins SET status = ?, reason = ?, decided_by = ?, decided_at = ? WHERE id = ? AND status IN ('review','confirmed')")
    .bind(status, reason, by || 0, now(), win.id).run();
  if (!r.meta || !r.meta.changes) return false;
  await setSpinStatus(env, win, status === 'denied' ? 'denied' : 'void');
  return true;
}

export async function confirmWin(env, id, by) {
  const win = await getWin(env, id);
  if (!win) return { ok: false, msg: 'Не знайдено' };
  if (win.status !== 'review') return { ok: false, msg: 'Уже вирішено' };
  // Both the winner and the friend of this spin must still be in the channel and the group.
  for (const uid of [win.user_id, win.invitee_id]) {
    const m = await membership(env, uid);
    if (!m.ch || !m.gr) {
      const who = uid === win.user_id ? 'переможець' : 'запрошений друг';
      await returnPrize(env, win, 'void', `${who} вийшов з каналу або групи`, by);
      const w2 = await getWin(env, id);
      await refreshCard(env, w2, '');
      await sendSys(env, win.user_id, `🎁 На жаль, виграш Telegram Premium скасовано: ${who === 'переможець' ? 'ви вийшли' : 'ваш запрошений друг вийшов'} з каналу або групи ВУС. Приз повернувся в розіграш.`);
      return { ok: false, msg: `Скасовано: ${who} вийшов` };
    }
  }
  const r = await env.DB.prepare("UPDATE raffle_wins SET status = 'confirmed', decided_by = ?, decided_at = ? WHERE id = ? AND status = 'review'").bind(by, now(), id).run();
  if (!r.meta || !r.meta.changes) return { ok: false, msg: 'Уже вирішено' };
  await setSpinStatus(env, win, 'done');
  await logAction(env, by, 'raffle_confirm', win.user_id, `виграш №${id}, ${win.months} міс.`);
  const u = await getUser(env, win.user_id);
  const judge = await getUser(env, by);
  await refreshCard(env, await getWin(env, id), judge ? (judge.first_name || judge.username || '') : '');
  const raffle = await env.DB.prepare('SELECT title FROM raffles WHERE id = ?').bind(win.raffle_id).first();
  await sendHtml(env, env.CHANNEL_ID, `🎉 <b>Переможець розіграшу «${esc(raffle.title)}»</b>\n\n${esc(((u && u.first_name) || 'Учасник').split(' ')[0])} виграє Telegram Premium на ${win.months} міс.!\n\nВітаємо 💙💛 Розіграш триває: запрошуйте друзів і крутіть колесо.`);
  await sendSys(env, win.user_id, `✅ Ваш виграш підтверджено: Telegram Premium на ${win.months} міс. Подарунок надійде найближчим часом. Будь ласка, залишайтеся з ВУС 💙💛`);
  if (env.OWNER_ID) {
    const nick = u && u.username ? `@${esc(u.username)}` : 'без @ніку';
    await sendHtml(env, env.OWNER_ID,
      `🎁 Треба вручити <b>Telegram Premium на ${win.months} міс.</b>\nКому: ${userLabel(u, win.user_id)} (${nick})\n\nМожна подарувати з балансу зірок бота (${RAF_STARS[win.months]} ⭐) або вручну у Telegram, а потім натиснути «Я подарував вручну».`,
      { reply_markup: { inline_keyboard: [[{ text: `🎁 З балансу бота (${RAF_STARS[win.months]} ⭐)`, callback_data: `raf:gift:${id}` }], [{ text: '✅ Я подарував вручну', callback_data: `raf:paid:${id}` }]] } });
  }
  return { ok: true, msg: 'Підтверджено' };
}

export async function denyWin(env, id, by, reason) {
  const win = await getWin(env, id);
  if (!win) return { ok: false, msg: 'Не знайдено' };
  if (win.status !== 'review') return { ok: false, msg: 'Уже вирішено' };
  const text = String(reason || '').trim().slice(0, 300) || 'умови розіграшу не виконано';
  if (!(await returnPrize(env, win, 'denied', text, by))) return { ok: false, msg: 'Уже вирішено' };
  await logAction(env, by, 'raffle_deny', win.user_id, `виграш №${id}: ${text}`);
  const judge = await getUser(env, by);
  await refreshCard(env, await getWin(env, id), judge ? (judge.first_name || judge.username || '') : '');
  await sendSys(env, win.user_id, `🎁 На жаль, виграш Telegram Premium не підтверджено.\nПричина: ${text}\n\nПриз повернувся в розіграш. Якщо вважаєте це помилкою, напишіть через /idea.`);
  return { ok: true, msg: 'Відмовлено' };
}

async function markPaid(env, id, by, how) {
  const r = await env.DB.prepare("UPDATE raffle_wins SET status = 'paid', paid_at = ?, paid_how = ? WHERE id = ? AND status = 'confirmed'").bind(now(), how, id).run();
  if (!r.meta || !r.meta.changes) return false;
  const win = await getWin(env, id);
  await logAction(env, by, 'raffle_paid', win.user_id, `виграш №${id}, ${win.months} міс., ${how}`);
  await refreshCard(env, win, how === 'bot' ? 'з балансу бота' : 'вручну');
  await sendSys(env, win.user_id, '🎁 Ваш Telegram Premium надіслано! Дякуємо, що ви з ВУС 💙💛');
  return true;
}

export async function giftFromBot(env, id, by) {
  const win = await getWin(env, id);
  if (!win || win.status !== 'confirmed') return { ok: false, msg: win && win.status === 'paid' ? 'Уже вручено' : 'Спочатку підтвердіть виграш' };
  const stars = RAF_STARS[win.months];
  const bal = await tg(env, 'getMyStarBalance', {});
  if (bal.ok && bal.result && Number(bal.result.amount) < stars) return { ok: false, msg: `На балансі бота ${bal.result.amount} ⭐, потрібно ${stars} ⭐` };
  const r = await tg(env, 'giftPremiumSubscription', { user_id: win.user_id, month_count: win.months, star_count: stars, text: 'Подарунок від спільноти ВУС 🎁' });
  if (!r.ok) return { ok: false, msg: `Telegram не прийняв: ${r.description || 'помилка'}` };
  await markPaid(env, id, by, 'bot');
  return { ok: true, msg: '🎁 Вручено з балансу бота' };
}

// ───────────────────────────── leaving the channel or the group ─────────────────────────────

// Called whenever someone leaves the channel or the group.
export async function raffleOnLeave(env, uid) {
  const { results } = await env.DB.prepare("SELECT * FROM raffle_wins WHERE (user_id = ? OR invitee_id = ?) AND status IN ('review','confirmed','paid')").bind(uid, uid).all();
  for (const win of results) {
    const who = uid === win.user_id ? 'переможець' : 'запрошений друг';
    if (win.status === 'paid') {
      // After payout: the winner can still spin, but never wins Premium again.
      await env.DB.prepare('INSERT INTO raffle_shadow (user_id, reason, created_at) VALUES (?, ?, ?) ON CONFLICT(user_id) DO NOTHING')
        .bind(win.user_id, `${who} вийшов після вручення (виграш №${win.id})`, now()).run();
      await logAction(env, 0, 'raffle_shadow', win.user_id, `${who} вийшов після вручення, виграш №${win.id}`);
      if (env.OWNER_ID) await sendHtml(env, env.OWNER_ID, `⛔ Розіграш: ${who} вийшов з каналу або групи після вручення Premium (виграш №${win.id}). ${userLabel(await getUser(env, win.user_id), win.user_id)} додано в чорний список розіграшів: брати участь може, вигравати Premium більше не буде.`);
      continue;
    }
    if (await returnPrize(env, win, 'void', `${who} вийшов з каналу або групи до вручення`, 0)) {
      await refreshCard(env, await getWin(env, win.id), '');
      await sendSys(env, win.user_id, `🎁 На жаль, виграш Telegram Premium скасовано: ${who === 'переможець' ? 'ви вийшли' : 'ваш запрошений друг вийшов'} з каналу або групи ВУС до вручення. Приз повернувся в розіграш.`);
      if (env.OWNER_ID) await send(env, env.OWNER_ID, `↩️ Розіграш: виграш №${win.id} скасовано, ${who} вийшов до вручення. Приз повернувся в розіграш.`);
    }
  }
  // Unused tickets for this friend are lost.
  await env.DB.prepare("UPDATE raffle_tickets SET status = 'void' WHERE invitee_id = ? AND status = 'new'").bind(uid).run();
}

// ───────────────────────────── bot buttons and the reason input ─────────────────────────────

export async function onRaffleButton(env, user, cq, parts) {
  const answer = (text, alert = false) => tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: text || '', show_alert: alert });
  const id = Number(parts[2]);
  if (parts[1] === 'ok' || parts[1] === 'no') {
    if (!(await canJudge(env, user.id))) return answer('Підтверджувати виграші може лише власник або люди з його дозволу.', true);
    if (parts[1] === 'ok') { const r = await confirmWin(env, id, user.id); return answer(r.msg); }
    const win = await getWin(env, id);
    if (!win || win.status !== 'review') return answer('Уже вирішено');
    await setSession(env, user.id, 'raf:reason', { win: id });
    const r = await send(env, user.id, `❌ Відмова у виграші №${id}.\nНапишіть причину одним повідомленням: її отримає учасник. /cancel — скасувати.`);
    return answer(r && r.ok ? 'Напишіть причину в особисті повідомлення бота' : 'Спочатку відкрийте бота в особистих повідомленнях', !(r && r.ok));
  }
  if (parts[1] === 'gift' || parts[1] === 'paid') {
    if (!isOwner(env, user.id)) return answer('Лише для власника', true);
    let msg;
    if (parts[1] === 'gift') msg = (await giftFromBot(env, id, user.id)).msg;
    else msg = (await markPaid(env, id, user.id, 'manual')) ? '✅ Позначено як вручене' : 'Уже вручено або не підтверджено';
    if (cq.message && /Вручено|Позначено/.test(msg)) await tg(env, 'editMessageReplyMarkup', { chat_id: cq.message.chat.id, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [] } });
    if (cq.message) await send(env, user.id, msg);
    return answer(msg);
  }
  return answer();
}

export async function onRaffleReason(env, user, session, msg) {
  const text = (msg.text || '').trim();
  if (!text) return send(env, user.id, 'Напишіть причину текстом або /cancel.');
  await clearSession(env, user.id);
  if (!(await canJudge(env, user.id))) return send(env, user.id, 'Немає права вирішувати виграші.');
  const r = await denyWin(env, session.data.win, user.id, text);
  return send(env, user.id, r.ok ? `❌ Відмовлено у виграші №${session.data.win}. Учасник отримав причину, приз повернувся в розіграш.` : r.msg);
}

// ───────────────────────────── cron (hourly) and public info ─────────────────────────────

export async function cronRaffle(env) {
  await activeRaffle(env);   // ends a raffle whose date has passed
}

export async function raffleWinners(env, raffleId) {
  const { results } = await env.DB.prepare("SELECT w.months, w.created_at, u.first_name FROM raffle_wins w LEFT JOIN users u ON u.id = w.user_id WHERE w.raffle_id = ? AND w.status IN ('confirmed','paid') ORDER BY w.id DESC LIMIT 20").bind(raffleId).all();
  return results.map((r) => ({ name: (r.first_name || 'Учасник').split(' ')[0].slice(0, 20), label: RAF_SHORT(r.months), ts: r.created_at }));
}

export async function raffleAdmin(env) {
  const active = await activeRaffle(env);
  const { results: past } = await env.DB.prepare("SELECT * FROM raffles WHERE status = 'ended' ORDER BY id DESC LIMIT 5").all();
  const { results: wins } = await env.DB.prepare('SELECT w.*, u.first_name, u.username FROM raffle_wins w LEFT JOIN users u ON u.id = w.user_id ORDER BY w.id DESC LIMIT 30').all();
  const { results: shadow } = await env.DB.prepare('SELECT s.*, u.first_name, u.username FROM raffle_shadow s LEFT JOIN users u ON u.id = s.user_id ORDER BY s.created_at DESC LIMIT 30').all();
  const jl = [];
  for (const id of await judges(env)) { const u = await getUser(env, id); jl.push({ id, name: u ? (u.first_name || u.username || String(id)) : String(id), nick: u && u.username }); }
  let stats = null;
  if (active) {
    const t = await env.DB.prepare("SELECT COUNT(*) AS n, COUNT(DISTINCT inviter_id) AS p, SUM(CASE WHEN status = 'used' THEN 1 ELSE 0 END) AS used FROM raffle_tickets WHERE raffle_id = ?").bind(active.id).first();
    stats = { friends: t.n || 0, people: t.p || 0, spins: t.used || 0 };
  }
  return {
    active: active ? { ...active, prizes: await prizesLeft(env, active), sectors: await raffleSectors(env, active), stats } : null,
    past: past.map((r) => ({ ...r, prizes: parsePrizes(r.prizes) })),
    wins: wins.map((w) => ({ id: w.id, raffle: w.raffle_id, months: w.months, status: w.status, reason: w.reason, ts: w.created_at, user: { id: w.user_id, name: w.first_name, nick: w.username } })),
    shadow: shadow.map((s) => ({ id: s.user_id, name: s.first_name, nick: s.username, reason: s.reason, ts: s.created_at })),
    judges: jl,
  };
}

export async function unshadow(env, uid, by) {
  await env.DB.prepare('DELETE FROM raffle_shadow WHERE user_id = ?').bind(uid).run();
  await logAction(env, by, 'raffle_unshadow', uid, '');
  return { ok: true, msg: 'Прибрано з чорного списку' };
}

