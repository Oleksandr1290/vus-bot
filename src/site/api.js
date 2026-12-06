// JSON API of the website.

import {
  tg, now, DAY, t, getUser, upsertUser, logEvent, logAction, getAd, publishAd, sendAdminCard, postLink,
  removeFromChannel, send, sendSys, sendHtml, esc, isOwner, normTags, refreshChannelPost, postHtml, plainLength,
} from '../common.js';
import { handleChats, newDeviceLogin } from './chat.js';
import { handlePush, deletePushOf } from './push.js';
import { handleAdmin } from './admin.js';
import { contactKeys, contactLimit, afterSubmit, flagSuspect } from '../protect.js';
import { parsePrice, categoryByKey, subcatByKey, COUNTRIES } from '../data.js';
import { membership, notifyAlerts, createIdea, donationsOn } from '../community.js';
import { createReport } from '../staff.js';
import { verifyTelegramLogin, makeSessionCookie, clearSessionCookie, sessionUserId, sessionCheck, visitorHash, newLoginToken } from './auth.js';
import { LOGIN_TTL } from '../weblogin.js';
import { wheelOn, sectors, fund, eligibility, spinsInfo, spin, useCoupon, winners, couponsOf, PRIZES } from '../wheel.js';
// Premium prizes cost real money: their chance is not published (the owner sees it in the admin panel).
const PAID_KEY = (k) => /^(raf|prem)\d+$/.test(k);
import { activeRaffle, raffleSectors, prizesLeft, raffleInfo, raffleSpin, raffleWinners } from '../raffle.js';
import { limitsFor, publicAd, oneAd, countryByName, tgContacts } from './data.js';
import { LEVELS, BUMP_GAP, nextBumpAt, bumpAd } from '../common.js';
import { placeAd } from '../geo.js';
import { adTextViolation } from '../guard.js';

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });
const fail = (code, status = 400, extra = {}) => json({ ok: false, error: code, ...extra }, status);

export async function currentUser(env, request) {
  const s = await sessionUserId(env, request);
  if (!s) return null;
  const u = await getUser(env, s.uid);
  if (!u || u.banned || (u.sess_ver || 0) !== s.ver) return null;
  u.isOwner = isOwner(env, u.id);
  const a = await env.DB.prepare('SELECT 1 FROM admins WHERE user_id = ?').bind(u.id).first();
  u.isStaff = u.isOwner || !!a;
  return u;
}

// Profile photo: taken from Telegram through the bot (served by the site at /img/<file_id>),
// with the photo link from the login widget as a fallback. Rechecked at most once a day.
export async function refreshPhoto(env, u, loginUrl, force = false) {
  if (!force && u.photo_at && now() - u.photo_at < 86400) return u.photo_url || null;
  let photo = null;
  try {
    const r = await tg(env, 'getUserProfilePhotos', { user_id: u.id, limit: 1 });
    const sizes = r.ok && r.result && r.result.photos && r.result.photos[0];
    if (sizes && sizes.length) photo = '/img/' + (sizes[1] || sizes[0]).file_id;
  } catch (e) { /* keep the fallback */ }
  if (!photo && /^https:\/\/[^\s"'<>]+$/.test(loginUrl || '')) photo = loginUrl;
  if (!photo && !force && u.photo_url) photo = u.photo_url;
  await env.DB.prepare('UPDATE users SET photo_url = ?, photo_at = ? WHERE id = ?').bind(photo, now(), u.id).run();
  u.photo_url = photo;
  return photo;
}

async function meInfo(env, u) {
  await refreshPhoto(env, u, null);
  const m = u.isStaff ? { ch: true, gr: true } : await membership(env, u.id);
  const lim = await limitsFor(env, u);
  return {
    ok: true, user: { id: u.id, name: u.first_name || u.username || 'Учасник', nick: u.username || null, lang: u.lang || null, staff: !!u.isStaff,
      owner: !!u.isOwner, photo: u.photo_url || null, pub: u.pub_id || null },
    member: m, limits: { perDay: lim.perDay, left: lim.left, active: lim.active, activeNow: lim.activeNow, nextAt: lim.nextAt },
  };
}

// Rate limit by event type and visitor fingerprint.
async function tooMany(env, type, who, max, secs = DAY) {
  const r = await env.DB.prepare('SELECT COUNT(*) AS n FROM events WHERE type = ? AND ref = ? AND created_at > ?').bind(type, who, now() - secs).first();
  return r.n >= max;
}

// Counts a view/contact once a day per device and ad (honest numbers for authors).
async function firstToday(env, key) {
  const day = Math.floor(now() / DAY);
  const r = await env.DB.prepare('INSERT INTO site_hits (k, day) VALUES (?, ?) ON CONFLICT(k) DO NOTHING').bind(`${day}:${key}`, day).run();
  return !!(r.meta && r.meta.changes);
}

// The contact field plus phone numbers written in the text (they are masked on the page).
function revealContact(ad) {
  const parts = [ad.contact || ''];
  for (const m of `${ad.title} ${ad.body}`.matchAll(/\+?\d[\d\s().\-]{7,18}\d/g)) if (m[0].replace(/\D/g, '').length >= 9) parts.push(m[0].trim());
  parts.push(...tgContacts(`${ad.title} ${ad.body}`));
  const seen = new Set();
  return parts.filter((x) => { const k = String(x).toLowerCase(); if (!x || seen.has(k)) return false; seen.add(k); return true; }).join(' · ');
}

// Owner/admin login alert, and many accounts from one network in a day → "Підозрілі".
// "Safari, iOS (в Telegram)": browser, system and whether the page is open inside the Telegram app.
export function uaLabel(request) {
  const ua = request.headers.get('user-agent') || '';
  const inTg = /Telegram/i.test(ua) || (/iPhone|iPad/.test(ua) && !/Safari\//.test(ua)) || /; wv\)/.test(ua);
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /CriOS|Chrome\//.test(ua) ? 'Chrome' : /FxiOS|Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'браузер';
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  return `${browser}${os ? ', ' + os : ''}${inTg ? ' (у вбудованому браузері Telegram)' : ''}`;
}

// Tells the owner exactly where a website login went wrong (at most 5 reports a day per visitor).
async function loginProblem(env, request, stage, why, uid = null) {
  const vh = await visitorHash(env, request);
  if (await tooMany(env, 'login_diag', vh, 5)) return;
  await logEvent(env, 'login_diag', uid, vh);
  const STAGE = {
    server: '❌ Помилка на сервері під час входу',
    cookie_lost: '🍪 Вхід пройшов, але браузер не зберіг cookie входу',
    session_lost: '🚪 Людину «вибило»: раніше вона входила, а тепер сайт її не впізнає',
    login_failed: '⚠️ Вхід не вдався в браузері',
    bot_login_failed: '⚠️ Вхід через бота не вдався',
  };
  const WHY = { no_cookie: 'cookie немає', broken_cookie: 'cookie пошкоджена', expired: 'термін cookie минув', bad_signature: 'підпис cookie не збігається',
    old_session: 'сесію завершено («Це не я» або «Вийти всюди»)', banned: 'користувач заблокований', no_user: 'користувача немає в базі' };
  if (!env.OWNER_ID) return;
  await send(env, env.OWNER_ID, `🛠 Діагностика входу на сайт\n\n${STAGE[stage] || stage}\nПричина: ${WHY[why] || String(why || '—').slice(0, 300)}\nБраузер: ${uaLabel(request)}\nКраїна: ${request.headers.get('cf-ipcountry') || '?'}` +
    (uid ? `\nTelegram ID: ${uid}` : ''));
}

async function noteLogin(env, request, user) {
  const day = Math.floor(now() / DAY);
  const ipHash = await visitorHash(env, request);
  if (user.isStaff) return ownerAlert();
  await env.DB.prepare('INSERT INTO login_ips (ip, user_id, day) VALUES (?, ?, ?) ON CONFLICT DO NOTHING').bind(ipHash, user.id, day).run();
  const c = await env.DB.prepare('SELECT COUNT(*) AS n FROM login_ips WHERE ip = ? AND day = ?').bind(ipHash, day).first();
  if (c.n === 5 || c.n === 10 || c.n === 20) {
    const { results } = await env.DB.prepare('SELECT user_id FROM login_ips WHERE ip = ? AND day = ?').bind(ipHash, day).all();
    await flagSuspect(env, user.id, 'ip_multi', `з однієї мережі за добу увійшли ${c.n} акаунтів`, results.map((r) => r.user_id));
  }
  return ownerAlert();

  async function ownerAlert() {
  if (!isOwner(env, user.id)) return;
  const country = request.headers.get('cf-ipcountry') || '?';
  await send(env, user.id, `🔐 Новий вхід в адмін-панель сайту\n${uaLabel(request)} · країна: ${country}\n\nЯкщо це були не ви, натисніть кнопку: усі входи на сайт буде завершено.`,
    { reply_markup: { inline_keyboard: [[{ text: '🚫 Це не я, завершити всі сесії', callback_data: 'sec:killall' }]] } });
  }
}

// Photos from the website are stored in Telegram: send to the admin channel silently, keep file_id, delete the message.
async function uploadPhoto(env, file) {
  const fd = new FormData();
  fd.append('chat_id', String(env.ADMIN_CHAT_ID));
  fd.append('disable_notification', 'true');
  fd.append('photo', file, file.name || 'photo.jpg');
  const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendPhoto`, { method: 'POST', body: fd }).then((x) => x.json()).catch(() => ({ ok: false }));
  if (!r.ok) return null;
  await tg(env, 'deleteMessage', { chat_id: env.ADMIN_CHAT_ID, message_id: r.result.message_id });
  const sizes = r.result.photo || [];
  return sizes.length ? sizes[sizes.length - 1].file_id : null;
}

async function submitFromSite(env, request, u) {
  const form = await request.formData();
  const f = (k) => String(form.get(k) || '').trim();
  const mode = f('mode') === 'free' ? 'free' : 'form';
  const country = COUNTRIES.find((c) => c.code === f('cc'));
  const cat = categoryByKey(f('cat'));
  const city = f('city').slice(0, 60);
  if (!country || !cat || !city) return fail('fields');
  const sub = subcatByKey(cat.key, f('subcat'));
  if (!sub) return fail('subcat');
  if (f('noprepay') !== '1') return fail('prepay'); // ВУС не публікує оголошення з передоплатою

  const replaceId = Number(f('replace')) || null;
  const old = replaceId ? await getAd(env, replaceId) : null;
  if (replaceId && (!old || old.user_id !== u.id)) return fail('not_found', 404);
  // A published ad is edited in place (the channel post is edited, nothing is re-posted). Rejected / expired ads
  // are posted again as new ones and follow the usual limits.
  const inPlace = !!(old && old.status === 'published');

  if (!u.isStaff) {
    const m = await membership(env, u.id);
    if (!m.ch || !m.gr) return fail('membership', 403, { member: m });
    const lim = await limitsFor(env, u);
    if (!inPlace && lim.left <= 0) return fail('limit_day', 429, { nextAt: lim.nextAt, perDay: lim.perDay });
    if (!inPlace && lim.activeNow >= lim.active) return fail('limit_active', 429, { active: lim.active });
  }

  let title = '', body = '', price = 'none', contact = '';
  if (mode === 'free') {
    body = f('text').slice(0, 3500);
    if (body.length < 10) return fail('text');
    title = (body.split('\n').find((x) => x.trim()) || '').slice(0, 60);
  } else {
    title = f('title').slice(0, 80);
    body = f('text').slice(0, 3000);
    if (title.length < 3 || body.length < 5) return fail('text');
    if (cat.price !== 'none') {
      if (f('neg') === '1') price = 'neg';
      else if (cat.price === 'range') {
        const a = Number(f('from').replace(/\D/g, '')) || 0, b = Number(f('to').replace(/\D/g, '')) || 0;
        price = a && b ? `r:${Math.min(a, b)}:${Math.max(a, b)}` : a ? `r:${a}:` : b ? `r::${b}` : 'neg';
      } else {
        price = parsePrice(f('price')) || (cat.key === 'free' ? 'free' : 'neg');
        if (price.startsWith('r:')) price = `s:${price.split(':').filter(Boolean)[1] || price.split(':')[2]}`;
      }
    }
  }
  // A contact is required for every ad, a ready-made text too.
  const parts = [];
  if (f('tg') === '1' && u.username) parts.push('@' + u.username);
  const phone = f('phone');
  if (phone) {
    if (!/^\+?[\d\s()\-]{7,20}$/.test(phone)) return fail('phone');
    parts.push(phone);
  }
  if (!parts.length && old && old.contact) parts.push(old.contact); // editing: the contact stays as it was
  if (!parts.length) return fail('contact');
  contact = parts.join(' · ');

  if (!inPlace) {
    const cl = await contactLimit(env, u, contactKeys(env, contact, title, body), (await limitsFor(env, u)).lv);
    if (cl) return fail(cl.code === 'limit_day' ? 'limit_contact_day' : 'limit_contact_active', 429, { n: cl.n });
  }

  // ── edit in place ──
  if (inPlace) {
    const mapMode0 = f('site') === '0' ? null : f('map');
    if (!u.isStaff) {
      await env.DB.prepare('CREATE TABLE IF NOT EXISTS ad_edits (ad_id INTEGER NOT NULL, created_at INTEGER NOT NULL)').run();
      const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM ad_edits WHERE ad_id = ? AND created_at > ?').bind(old.id, now() - DAY).first();
      if (n && n.n >= 5) return fail('edit_limit', 429);
      if (await adTextViolation(env, `${title}\n${body}`)) return fail('edit_bad');
    }
    const fresh = { ...old, country: country.ua, city, category: cat.key, subcat: sub.key, title, body, price, contact,
      on_site: f('site') === '0' ? 0 : 1, tags: normTags(f('tags')).join(',') || null };
    const cap = old.channel_kind === 'photo' || old.channel_kind === 'album' ? 1024 : 4096;
    if (plainLength(postHtml(env, fresh, old.channel_kind)) > cap) return fail('edit_long', 400, { max: cap });
    const r = await refreshChannelPost(env, fresh);
    if (!r.ok && !/not modified/i.test(r.description || '')) return fail('edit_tg', 502);
    await env.DB.prepare('UPDATE ads SET country = ?, city = ?, category = ?, subcat = ?, title = ?, body = ?, price = ?, contact = ?, on_site = ?, tags = ? WHERE id = ?')
      .bind(fresh.country, fresh.city, fresh.category, fresh.subcat, fresh.title, fresh.body, fresh.price, fresh.contact, fresh.on_site, fresh.tags, old.id).run();
    await env.DB.prepare('INSERT INTO ad_edits (ad_id, created_at) VALUES (?, ?)').bind(old.id, now()).run().catch(() => {});
    let note = null;
    if (mapMode0 === 'city' || mapMode0 === 'exact') {
      const g = await placeAd(env, old.id, { country: country.ua, city, mode: mapMode0, addr: f('mapaddr').slice(0, 120) });
      if (g.fellBack) note = g.mode ? 'fallback' : 'none';
    } else {
      await env.DB.prepare('UPDATE ads SET map_mode = NULL, lat = NULL, lon = NULL, map_addr = NULL WHERE id = ?').bind(old.id).run();
    }
    await afterSubmit(env, await getAd(env, old.id));
    await logEvent(env, 'site_edit', u.id, old.id);
    if (!u.isStaff && env.ADMIN_CHAT_ID) {
      const ids = JSON.parse(old.channel_msg_ids || '[]');
      await sendHtml(env, env.ADMIN_CHAT_ID, `✏️ Автор змінив оголошення <b>#${String(old.id).padStart(8, '0')}</b> «${esc(title.slice(0, 80))}» (пост змінено на місці)` + (ids.length ? `\n<a href="${postLink(env, ids[0])}">Відкрити пост</a>` : ''), { disable_web_page_preview: true });
    }
    return json({ ok: true, id: old.id, published: true, edited: true, mapNote: note });
  }

  const photos = [];
  for (const file of form.getAll('photos').slice(0, 10)) {
    if (!file || typeof file === 'string' || !file.size) continue;
    if (file.size > 10 * 1024 * 1024) return fail('photo_big');
    const id = await uploadPhoto(env, file);
    if (id) photos.push(id);
  }
  if (old && !photos.length) photos.push(...JSON.parse(old.photos || '[]'));

  const res = await env.DB.prepare(
    `INSERT INTO ads (user_id, kind, country, city, category, subcat, title, body, price, photos, contact, on_site, tags, no_prepay, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'pending', ?)`
  ).bind(u.id, mode, country.ua, city, cat.key, sub.key, title, body, price, JSON.stringify(photos), contact, f('site') === '0' ? 0 : 1,
    normTags(f('tags')).join(',') || null, now()).run();
  const id = res.meta.last_row_id;
  await logEvent(env, 'site_ad', u.id, id);
  // Map only with the author's consent; exact place not found → city only.
  let mapNote = null;
  const mapMode = f('site') === '0' ? null : f('map');
  if (mapMode === 'city' || mapMode === 'exact') {
    const g = await placeAd(env, id, { country: country.ua, city, mode: mapMode, addr: f('mapaddr').slice(0, 120) });
    if (g.fellBack) mapNote = g.mode ? 'fallback' : 'none';
  }

  if (old) {
    await env.DB.prepare("UPDATE ads SET status = 'deleted' WHERE id = ?").bind(old.id).run();
  }

  const ad = await afterSubmit(env, await getAd(env, id));
  const L = u.lang || 'ua';
  if (u.isOwner) {
    const r = await publishAd(env, ad, u.id);
    if (r.ok) {
      await notifyAlerts(env, ad, r.ids);
      await sendSys(env, u.id, t(L, 'published_user', { id, link: postLink(env, r.ids[0]) }), {}, `/ad/${id}`);
      return json({ ok: true, id, published: true, mapNote });
    }
  }
  await sendAdminCard(env, ad, u);
  await sendSys(env, u.id, t(L, 'submitted', { id }), {}, '#cab');
  return json({ ok: true, id, published: false, mapNote });
}

async function myData(env, u) {
  const { results } = await env.DB.prepare("SELECT a.*, (SELECT MAX(b.created_at) FROM bumps b WHERE b.ad_id = a.id) AS last_bump FROM ads a WHERE a.user_id = ? AND a.status != 'deleted' ORDER BY a.id DESC LIMIT 30").bind(u.id).all();
  const lim = await limitsFor(env, u);
  const next = LEVELS.slice(2).find((l) => l.need > lim.lv.n);
  const link = await env.DB.prepare("SELECT invite_link FROM ref_links WHERE user_id = ? AND track = 'limits'").bind(u.id).first();
  const { results: alerts } = await env.DB.prepare('SELECT * FROM alerts WHERE user_id = ? ORDER BY id').bind(u.id).all();
  return json({
    ok: true,
    ads: results.map((a) => ({
      ...publicAd({ ...a, published_at: a.published_at || a.created_at }), status: a.status, reason: a.reject_reason || null,
      clicks: a.contact_clicks || 0, contact: a.contact, bumpAt: a.last_bump ? a.last_bump + BUMP_GAP : 0, daysLeft: a.expires_at ? Math.max(0, Math.ceil((a.expires_at - now()) / DAY)) : null,
      raw: { title: a.title, body: a.body, price: a.price, kind: a.kind, tags: a.tags || '', subcat: a.subcat || 'other', map: a.map_mode || '', mapaddr: a.map_addr || '' },
    })),
    level: { n: lim.lv.n, perDay: lim.perDay, active: lim.active, days: lim.lv.days, star: lim.lv.star, priority: lim.lv.priority, bump: lim.lv.bump,
      next: next ? { need: next.need, level: next.level } : null },
    refLink: link ? link.invite_link : null,
    alerts: alerts.map((a) => ({ id: a.id, cat: a.category, country: a.country, city: a.city })),
  });
}

export async function handleApi(env, request, path) {
  const method = request.method;
  const u = await currentUser(env, request);
  const body = async () => { try { return await request.json(); } catch (e) { return {}; } };

  if (path.startsWith('/api/admin/')) {
    if (!u || !u.isOwner) return fail('forbidden', 403);
    return handleAdmin(env, request, path, u, json, fail);
  }

  if (path === '/api/login' && method === 'POST') {
    const tgUser = await verifyTelegramLogin(env, await body());
    if (!tgUser) return fail('login', 401);
    let user = null;
    try {
      user = await upsertUser(env, { id: tgUser.id, first_name: tgUser.first_name, username: tgUser.username }, { detect: true });
      if (user.banned) return fail('banned', 403);
      await noteLogin(env, request, user);
      if (!isOwner(env, user.id)) await newDeviceLogin(env, user, (uaLabel(request) + '|' + (request.headers.get('cf-ipcountry') || '?')).slice(0, 80), `${uaLabel(request)} · ${request.headers.get('cf-ipcountry') || '?'}`).catch(() => {});
      await refreshPhoto(env, user, tgUser.photo_url, true);
      user.isOwner = isOwner(env, user.id);
      await logEvent(env, 'site_login', user.id);
      return json(await meInfo(env, user), 200, { 'set-cookie': await makeSessionCookie(env, user.id, user.sess_ver || 0, user.isStaff) });
    } catch (e) {
      await loginProblem(env, request, 'server', e && e.message, user ? user.id : tgUser.id).catch(() => {});
      return fail('server', 500);
    }
  }

  // Log in through the bot: 1) the site gets a one-time code, 2) the person confirms it in the bot, 3) the site picks up the session.
  if (path === '/api/blogin/start' && method === 'POST') {
    const vh = await visitorHash(env, request);
    if (await tooMany(env, 'blogin', vh, 20, 3600)) return fail('too_many', 429);
    await logEvent(env, 'blogin', null, vh);
    const token = newLoginToken();
    await env.DB.prepare('INSERT INTO web_logins (token, created_at, vh, ua, country) VALUES (?, ?, ?, ?, ?)')
      .bind(token, now(), vh, uaLabel(request), request.headers.get('cf-ipcountry') || null).run();
    await env.DB.prepare('DELETE FROM web_logins WHERE created_at < ?').bind(now() - DAY).run();
    return json({ ok: true, token, url: `https://t.me/${env.BOT_USERNAME}?start=wl_${token}` });
  }
  if (path === '/api/blogin/poll') {
    const token = new URL(request.url).searchParams.get('t') || '';
    const row = /^[0-9a-f]{32}$/.test(token) ? await env.DB.prepare('SELECT * FROM web_logins WHERE token = ?').bind(token).first() : null;
    if (!row || now() - row.created_at > LOGIN_TTL + 60) return fail('expired', 410);
    if (row.status === 'denied') return fail('denied', 403);
    if (row.status === 'used') return fail('expired', 410);
    if (row.status !== 'confirmed') return json({ ok: true, wait: true });
    // One use only: the first browser that picks the code up gets the session.
    const r = await env.DB.prepare("UPDATE web_logins SET status = 'used' WHERE token = ? AND status = 'confirmed'").bind(token).run();
    if (!(r.meta && r.meta.changes)) return fail('expired', 410);
    try {
      const user = await getUser(env, row.user_id);
      if (!user || user.banned) return fail('banned', 403);
      user.isOwner = isOwner(env, user.id);
      const a = await env.DB.prepare('SELECT 1 FROM admins WHERE user_id = ?').bind(user.id).first();
      user.isStaff = user.isOwner || !!a;
      await noteLogin(env, request, user);
      await logEvent(env, 'site_login_bot', user.id);
      return json(await meInfo(env, user), 200, { 'set-cookie': await makeSessionCookie(env, user.id, user.sess_ver || 0, user.isStaff) });
    } catch (e) {
      await loginProblem(env, request, 'server', e && e.message, row.user_id).catch(() => {});
      return fail('server', 500);
    }
  }
  // The browser reports a login problem it noticed (cookie not kept, "kicked out" later…).
  if (path === '/api/diag' && method === 'POST') {
    const b = await body();
    const stage = ['cookie_lost', 'session_lost', 'login_failed', 'bot_login_failed'].includes(b.stage) ? b.stage : 'login_failed';
    const chk = await sessionCheck(env, request);
    await loginProblem(env, request, stage, b.why || (chk.ok ? 'cookie є, але сесію не прийнято' : chk.why), chk.ok ? chk.uid : null);
    return json({ ok: true });
  }
  // 🎡 Wheel: public part (sectors, odds, fund, winners) + personal part when logged in.
  if (path === '/api/wheel') {
    const out = { ok: true, on: await wheelOn(env), sectors: (await sectors(env)).map((x) => ({ key: x.key, chance: PAID_KEY(x.key) ? null : x.chance, label: PRIZES[x.key].ua, short: PRIZES[x.key].short })),
      fund: await fund(env), winners: await winners(env, 15), me: null };
    if (u) {
      const el = await eligibility(env, u);
      const ads = await env.DB.prepare("SELECT id, title FROM ads WHERE user_id = ? AND status = 'published' ORDER BY id DESC LIMIT 10").bind(u.id).all();
      out.me = { eligible: el, spins: el.ok ? await spinsInfo(env, u.id) : null, coupons: await couponsOf(env, u.id), ads: ads.results };
      if (u.isOwner) out.me.spins = { test: true, left: 999, bonus: 0 };
    }
    const ra = await activeRaffle(env);
    out.raffle = ra ? { id: ra.id, title: ra.title } : null;
    return json(out);
  }
  // 🎁 Premium raffle: spins only for friends invited after the start.
  if (path === '/api/raffle') {
    const ra = await activeRaffle(env);
    if (!ra) return json({ ok: true, raffle: null });
    const out = { ok: true, raffle: { id: ra.id, title: ra.title, ends_at: ra.ends_at, started_at: ra.started_at, prizes: (await prizesLeft(env, ra)).map((p) => ({ months: p.months, count: p.count, left: p.left })) },
      sectors: (await raffleSectors(env, ra)).map((x) => ({ key: x.key, chance: PAID_KEY(x.key) ? null : Math.round(x.chance * 10) / 10, label: x.label, short: x.short })), winners: await raffleWinners(env, ra.id), me: null };
    if (u) {
      if (u.isOwner) out.me = { test: true, left: 999 };
      else {
        const m = u.banned ? { ch: false, gr: false } : await membership(env, u.id);
        out.me = { member: m.ch && m.gr, banned: !!u.banned, ...(m.ch && m.gr ? await raffleInfo(env, ra, u.id) : { left: 0 }) };
      }
    }
    return json(out);
  }
  if (path === '/api/raffle/spin' && method === 'POST') {
    if (!u) return fail('auth', 401);
    return json(await raffleSpin(env, u));
  }
  if (path === '/api/wheel/spin' && method === 'POST') {
    if (!u) return fail('auth', 401);
    return json(await spin(env, u));
  }
  if (path === '/api/wheel/use' && method === 'POST') {
    if (!u) return fail('auth', 401);
    const b = await body();
    return json(await useCoupon(env, u, Number(b.coupon), Number(b.ad)));
  }

  if (path === '/api/logout' && method === 'POST') return json({ ok: true }, 200, { 'set-cookie': clearSessionCookie() });
  if (path === '/api/logout-all' && method === 'POST') {
    if (u) { await env.DB.prepare('UPDATE users SET sess_ver = sess_ver + 1 WHERE id = ?').bind(u.id).run(); await deletePushOf(env, u.id); }
    return json({ ok: true }, 200, { 'set-cookie': clearSessionCookie() });
  }
  if (path === '/api/me') {
    if (u) return json(await meInfo(env, u));
    // Not logged in: say why (no cookie, expired, session ended…) so the page can report a lost session.
    const chk = await sessionCheck(env, request);
    let why = chk.ok ? 'no_user' : chk.why;
    if (chk.ok) { const x = await getUser(env, chk.uid); why = !x ? 'no_user' : x.banned ? 'banned' : 'old_session'; }
    return json({ ok: true, user: null, why });
  }

  // Contact reveal and view counters (no login needed).
  let m = path.match(/^\/api\/ad\/(\d+)\/(contact|view)$/);
  if (m && method === 'POST') {
    const ad = await getAd(env, Number(m[1]));
    if (!ad || ad.status !== 'published') return fail('not_found', 404);
    const who = await visitorHash(env, request);
    if (m[2] === 'view') {
      if (await firstToday(env, `v:${ad.id}:${who}`)) {
        await env.DB.prepare('UPDATE ads SET views = COALESCE(views, 0) + 1 WHERE id = ?').bind(ad.id).run();
        await logEvent(env, 'ad_view', null, ad.id);
      }
      return json({ ok: true });
    }
    // At most 30 contacts an hour from one device: enough for a person, a wall for a harvesting script.
    if (await tooMany(env, 'contact_open', who, 30, 3600)) {
      if (u) await flagSuspect(env, u.id, 'contact_scrape', 'понад 30 відкритих контактів за годину');
      return fail('too_many', 429);
    }
    await logEvent(env, 'contact_open', u ? u.id : null, who);
    if (await firstToday(env, `c:${ad.id}:${who}`)) {
      await env.DB.prepare('UPDATE ads SET contact_clicks = COALESCE(contact_clicks, 0) + 1 WHERE id = ?').bind(ad.id).run();
      await logEvent(env, 'contact_click', null, ad.id);
    }
    return json({ ok: true, contact: revealContact(ad) });
  }

  m = path.match(/^\/api\/ad\/(\d+)\/report$/);
  if (m && method === 'POST') {
    const ad = await getAd(env, Number(m[1]));
    if (!ad) return fail('not_found', 404);
    const who = await visitorHash(env, request);
    if (await tooMany(env, 'site_report', who, u ? 10 : 3)) return fail(u ? 'too_many' : 'login_more', 429);
    const b = await body();
    const reason = ['scam', 'spam', 'forbidden', 'other'].includes(b.reason) ? b.reason : 'other';
    await logEvent(env, 'site_report', u ? u.id : null, who);
    await createReport(env, u || { id: 0 }, { targetId: ad.user_id, adId: ad.id, reason, note: `З сайту${b.note ? ': ' + String(b.note).slice(0, 300) : ''}` });
    return json({ ok: true });
  }

  if (path === '/api/idea' && method === 'POST') {
    const who = await visitorHash(env, request);
    if (await tooMany(env, 'site_idea', who, 5)) return fail('too_many', 429);
    const b = await body();
    const text = String(b.text || '').trim();
    if (text.length < 3) return fail('text');
    await logEvent(env, 'site_idea', u ? u.id : null, who);
    await createIdea(env, u ? u.id : null, text, 'site', String(b.kind || '').slice(0, 20) || null);
    return json({ ok: true });
  }

  // Everything below needs login.
  if (!u) return fail('auth', 401);
  if (u.banned) return fail('banned', 403);

  if (path.startsWith('/api/push/')) return handlePush(env, request, path, u, json, fail, body);
  if (path === '/api/chats' || path.startsWith('/api/chats/') || path === '/api/sys') return handleChats(env, request, path, u, json, fail, body);
  if (path === '/api/membership') return json({ ok: true, member: u.isStaff ? { ch: true, gr: true } : await membership(env, u.id) });
  if (path === '/api/ads' && method === 'POST') return submitFromSite(env, request, u);
  if (path === '/api/my') return myData(env, u);

  m = path.match(/^\/api\/my\/(\d+)\/(extend|delete|sold|bump)$/);
  if (m && method === 'POST') {
    const ad = await getAd(env, Number(m[1]));
    if (!ad || ad.user_id !== u.id) return fail('not_found', 404);
    if (m[2] === 'bump') {
      if (ad.status !== 'published') return fail('state');
      const next = await nextBumpAt(env, ad.id);
      if (next > now()) return json({ ok: false, error: 'wait', at: next });
      const r = await bumpAd(env, ad);
      return r.ok ? json({ ok: true }) : fail(r.error || 'publish');
    }
    if (m[2] === 'sold') {
      // Off the website, the channel post stays; the answer goes into the weekly stats.
      if (!['published', 'expired'].includes(ad.status) || ad.sold_via) return fail('state');
      const b = await body();
      const via = ['vus', 'other', 'none'].includes(b.via) ? b.via : 'none';
      await env.DB.prepare("UPDATE ads SET status = 'sold', sold_via = ?, sold_at = ? WHERE id = ?").bind(via, now(), ad.id).run();
      await logEvent(env, 'ad_sold_' + via, u.id, ad.id);
      return json({ ok: true, via });
    }
    if (m[2] === 'extend') {
      if (ad.status !== 'published') return fail('state');
      const lim = await limitsFor(env, u);
      const exp = now() + lim.lv.days * DAY;
      await env.DB.prepare('UPDATE ads SET expires_at = ?, reminded = 0 WHERE id = ?').bind(exp, ad.id).run();
      await logEvent(env, 'ad_extended', u.id, ad.id);
      return json({ ok: true, days: lim.lv.days });
    }
    if (ad.status === 'published') await removeFromChannel(env, ad);
    await env.DB.prepare("UPDATE ads SET status = 'deleted' WHERE id = ?").bind(ad.id).run();
    await logEvent(env, 'ad_deleted_author', u.id, ad.id);
    return json({ ok: true });
  }

  m = path.match(/^\/api\/alerts\/(\d+)\/delete$/);
  if (m && method === 'POST') {
    await env.DB.prepare('DELETE FROM alerts WHERE id = ? AND user_id = ?').bind(Number(m[1]), u.id).run();
    return json({ ok: true });
  }

  return fail('not_found', 404);
}
