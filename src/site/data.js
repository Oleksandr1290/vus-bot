// Data helpers for the website: active ads, counters, exchange rates, ordering.

import { tg, now, DAY, getSetting, setSetting, groupId, levelOf, ensurePubIds } from '../common.js';
import { COUNTRIES, CATEGORIES, categoryByKey, priceText, subcatsOf, subcatByKey } from '../data.js';

// Country → currency for the "≈ in local money" hint (rates from the National Bank of Ukraine).
export const CURRENCY = {
  PL: ['PLN', 'zł'], DE: ['EUR', '€'], CZ: ['CZK', 'Kč'], RO: ['RON', 'lei'], IT: ['EUR', '€'], ES: ['EUR', '€'],
  GB: ['GBP', '£'], US: ['USD', '$'], CA: ['CAD', 'C$'], FR: ['EUR', '€'], NL: ['EUR', '€'], AT: ['EUR', '€'],
  PT: ['EUR', '€'], IE: ['EUR', '€'], BE: ['EUR', '€'], SK: ['EUR', '€'], LT: ['EUR', '€'], LV: ['EUR', '€'],
  EE: ['EUR', '€'], MD: ['MDL', 'lei'], HU: ['HUF', 'Ft'], BG: ['BGN', 'лв'], SE: ['SEK', 'kr'], NO: ['NOK', 'kr'],
  DK: ['DKK', 'kr'], CH: ['CHF', 'CHF'], GE: ['GEL', '₾'], TR: ['TRY', '₺'], IL: ['ILS', '₪'],
};

export const countryByName = (ua) => COUNTRIES.find((c) => c.ua === ua);
export const slug = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export function cityLatin(countryUa, cityUa) {
  const c = countryByName(countryUa);
  const pair = c && c.cities.find((x) => x[0] === cityUa);
  return pair ? pair[1] : cityUa;
}

// Exchange rates: UAH per 1 unit, refreshed once a day.
export async function fxRates(env) {
  const day = new Date().toISOString().slice(0, 10);
  try {
    const cached = JSON.parse((await getSetting(env, 'fx')) || 'null');
    if (cached && cached.day === day) return cached.rates;
    const r = await fetch('https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?json', { cf: { cacheTtl: 3600 } });
    const list = await r.json();
    const rates = {};
    for (const x of list) if (x.cc && x.rate) rates[x.cc] = x.rate;
    if (Object.keys(rates).length) {
      await setSetting(env, 'fx', JSON.stringify({ day, rates }));
      return rates;
    }
    return cached ? cached.rates : {};
  } catch (e) {
    return {};
  }
}

// Members of the channel and the group, cached for 10 minutes.
export async function memberCounts(env) {
  try {
    const c = JSON.parse((await getSetting(env, 'site_counts')) || 'null');
    if (c && c.ts > now() - 600) return c;
  } catch (e) { /* refresh below */ }
  const ch = await tg(env, 'getChatMemberCount', { chat_id: env.CHANNEL_ID });
  const gid = await groupId(env);
  const gr = gid ? await tg(env, 'getChatMemberCount', { chat_id: gid }) : { ok: false };
  const out = { ch: ch.ok ? ch.result : null, gr: gr.ok ? gr.result : null, ts: now() };
  await setSetting(env, 'site_counts', JSON.stringify(out));
  return out;
}

export async function weekCounts(env) {
  const since = now() - 7 * DAY;
  const a = await env.DB.prepare('SELECT COUNT(*) AS n FROM ads WHERE published_at > ?').bind(since).first();
  const u = await env.DB.prepare('SELECT COUNT(*) AS n FROM users WHERE created_at > ?').bind(since).first();
  return { ads: a.n, users: u.n };
}

// Numbers behind a price code: 's:N', 'r:a:b', 'r:a:', 'r::b'.
function priceNums(p) {
  const s = String(p || '');
  if (s.startsWith('s:')) return { p: Number(s.slice(2)) || 0 };
  if (s.startsWith('r:')) {
    const [, a, b] = s.split(':');
    if (a && b) return { p: Number(a), p2: Number(b) };
    if (a) return { p: Number(a), from: true };
    if (b) return { p: Number(b), upto: true };
  }
  return { p: 0 };
}

const firstLine = (s) => String(s || '').split('\n').find((x) => x.trim()) || '';

// Shape of an ad as the website shows it (the contact is never included: it is revealed on request).
// Phone numbers written in the text are shown masked; the "Показати контакт" button reveals them (with limits).
const PHONE_IN_TEXT = /\+?\d[\d\s().\-]{7,18}\d/;
// Telegram contacts in the text: @nick, t.me/nick, telegram.me/nick (ВУС's own @vus_… links stay visible).
export const TG_IN_TEXT = /(?:https?:\/\/)?(?:t|telegram)\.me\/(?!vus_)([A-Za-z][A-Za-z0-9_]{3,31})\b|(?<![\w@.])@(?!vus_)([A-Za-z][A-Za-z0-9_]{3,31})\b/gi;
export function tgContacts(s) {
  const out = [];
  for (const m of String(s || '').matchAll(TG_IN_TEXT)) out.push('@' + (m[1] || m[2]));
  return out;
}
// Phones and Telegram contacts are hidden in the text and shown only after the "контакт" tab.
export function maskPhones(s) {
  return String(s || '')
    .replace(/\+?\d[\d\s().\-]{7,18}\d/g, (m) => (m.replace(/\D/g, '').length >= 9 ? m.slice(0, Math.min(6, m.length - 3)).trimEnd() + ' ••• •••' : m))
    .replace(TG_IN_TEXT, (m, a, b) => '@' + (a || b).slice(0, 2) + '•••');
}

export function publicAd(ad, inviteCount = 0) {
  const c = countryByName(ad.country);
  const photos = JSON.parse(ad.photos || '[]');
  const free = ad.kind === 'free';
  return {
    id: ad.id, sub: subcatByKey(ad.category, ad.subcat) ? ad.subcat : 'other', no: '#' + String(ad.id).padStart(8, '0'), tags: String(ad.tags || '').split(',').filter(Boolean), cat: ad.category, country: ad.country, cc: c ? c.code : null, city: ad.city,
    title: maskPhones(free ? firstLine(ad.body).slice(0, 90) : ad.title),
    text: maskPhones(ad.body || ''), free,
    price: free ? '' : (priceText(ad.price) || ''), ...priceNums(free ? '' : ad.price),
    ts: ad.published_at, h: Math.max(0, Math.floor((now() - ad.published_at) / 3600)),
    star: !!ad.star, boost: inviteCount, views: ad.views || 0,
    team: ad.team_mark == null ? null : String(ad.team_mark), // '' = команда ВУС, інакше місто/країна куратора
    photos: photos.map((p) => `/img/${encodeURIComponent(p)}`),
    hasContact: (!free && !!ad.contact) || PHONE_IN_TEXT.test(`${ad.title} ${ad.body}`) || tgContacts(`${ad.title} ${ad.body}`).length > 0, exp: ad.expires_at,
    // Author: public id + first name only (no @username, no Telegram id).
    au: ad.au_pid ? { id: ad.au_pid, name: String(ad.au_name || '').slice(0, 40) } : null,
    ver: !!ad.au_ver, noPrepay: !!ad.no_prepay,
    geo: ad.map_mode && ad.lat != null ? { lat: ad.lat, lon: ad.lon, x: ad.map_mode === 'exact' ? 1 : 0, place: ad.map_mode === 'exact' ? (ad.map_addr || '') : '' } : null,
    zero: !free && (ad.price === 'free' || ad.price === 's:0' || ad.category === 'free'),
  };
}

// Active ads shown on the website, newest first; authors with invites get a gentle boost.
export async function activeAds(env, limit = 500, authorPid = null) {
  await ensurePubIds(env);
  const { results } = await env.DB.prepare(
    `SELECT a.*, (SELECT COUNT(*) FROM referrals r WHERE r.inviter_id = a.user_id AND r.track = 'limits' AND r.status = 'counted') AS inv,
       CASE WHEN a.user_id = CAST(?3 AS INTEGER) THEN '' ELSE (SELECT COALESCE(m.curator, '') FROM admins m WHERE m.user_id = a.user_id) END AS team_mark,
       u.pub_id AS au_pid, u.first_name AS au_name,
       CASE WHEN COALESCE(u.verify_block, 0) = 0 AND (SELECT COUNT(*) FROM ads x WHERE x.user_id = a.user_id AND x.published_at IS NOT NULL) >= 10 THEN 1 ELSE 0 END AS au_ver
     FROM ads a LEFT JOIN users u ON u.id = a.user_id WHERE a.status = 'published' AND a.on_site = 1 AND (a.expires_at IS NULL OR a.expires_at > ?1)
       AND (?4 IS NULL OR u.pub_id = ?4)
     ORDER BY a.published_at DESC LIMIT ?2`
  ).bind(now(), limit, String(env.OWNER_ID || 0), authorPid).all();
  return results.map((a) => publicAd(a, a.inv || 0));
}

export async function oneAd(env, id) {
  await ensurePubIds(env);
  const a = await env.DB.prepare(
    `SELECT a.*, (SELECT COUNT(*) FROM referrals r WHERE r.inviter_id = a.user_id AND r.track = 'limits' AND r.status = 'counted') AS inv,
       CASE WHEN a.user_id = CAST(?2 AS INTEGER) THEN '' ELSE (SELECT COALESCE(m.curator, '') FROM admins m WHERE m.user_id = a.user_id) END AS team_mark,
       u.pub_id AS au_pid, u.first_name AS au_name,
       CASE WHEN COALESCE(u.verify_block, 0) = 0 AND (SELECT COUNT(*) FROM ads x WHERE x.user_id = a.user_id AND x.published_at IS NOT NULL) >= 10 THEN 1 ELSE 0 END AS au_ver
     FROM ads a LEFT JOIN users u ON u.id = a.user_id WHERE a.id = ?1`
  ).bind(Number(id), String(env.OWNER_ID || 0)).first();
  return a;
}

// Popular "category in city" pages for SEO links and the sitemap.
export function popularCombos(ads, max = 12) {
  const m = new Map();
  for (const a of ads) {
    if (!a.cc) continue;
    const k = `${a.cat}|${a.cc}|${a.city}`;
    m.set(k, (m.get(k) || 0) + 1);
  }
  return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, max).map(([k, n]) => {
    const [cat, cc, city] = k.split('|');
    const c = COUNTRIES.find((x) => x.code === cc);
    return { cat, cc, city, n, path: `/c/${cat}/${cc.toLowerCase()}/${slug(cityLatin(c ? c.ua : '', city))}` };
  });
}

// Subcategory pages with ads: /c/<category>/<subcategory>
export function subCombos(ads) {
  const m = new Map();
  for (const a of ads) { const k = `${a.cat}|${a.sub}`; m.set(k, (m.get(k) || 0) + 1); }
  return [...m.entries()].map(([k, n]) => { const [cat, sub] = k.split('|'); return { cat, sub, n, path: `/c/${cat}/${sub}` }; });
}

// /c/<category|all>/<subcategory?>/<country code>/<city slug?> → filter
export function parseLanding(parts) {
  parts = parts.filter(Boolean);
  const cat = parts[0];
  let sub = null;
  if (cat && categoryByKey(cat) && parts[1] && subcatByKey(cat, parts[1])) { sub = parts[1]; parts = [cat, ...parts.slice(2)]; }
  const [, cc, citySlug] = parts;
  const out = { cat: cat && (cat === 'all' || categoryByKey(cat)) ? cat : 'all', sub, country: null, city: null };
  const c = cc ? COUNTRIES.find((x) => x.code.toLowerCase() === cc.toLowerCase()) : null;
  if (c) {
    out.country = c.ua;
    if (citySlug) {
      const pair = c.cities.find((x) => slug(x[1]) === citySlug);
      if (pair) out.city = pair[0];
    }
  }
  return out;
}

export async function limitsFor(env, user) {
  const lv = await levelOf(env, user.id);
  if (user.isStaff) return { perDay: 999, left: 999, active: 999, lv };
  const day = await env.DB.prepare('SELECT COUNT(*) AS n, MIN(created_at) AS first FROM ads WHERE user_id = ? AND created_at > ?')
    .bind(user.id, now() - DAY).first();
  const act = await env.DB.prepare("SELECT COUNT(*) AS n FROM ads WHERE user_id = ? AND status IN ('pending','published')").bind(user.id).first();
  return {
    perDay: lv.perDay, left: Math.max(0, lv.perDay - day.n), activeNow: act.n, active: lv.active,
    nextAt: day.n >= lv.perDay ? day.first + DAY : null, lv,
  };
}

export { COUNTRIES, CATEGORIES };

// Author page: public profile (name, photo, since) — never the username or Telegram id.
export async function authorByPid(env, pid) {
  if (!/^[0-9a-f]{10}$/.test(String(pid || ''))) return null;
  const u = await env.DB.prepare('SELECT id, first_name, photo_url, photo_at, created_at, verify_block FROM users WHERE pub_id = ?').bind(pid).first();
  if (!u) return null;
  const c = await env.DB.prepare('SELECT COUNT(*) AS n FROM ads WHERE user_id = ? AND published_at IS NOT NULL').bind(u.id).first();
  return { pid, name: String(u.first_name || '').slice(0, 40), photo: u.photo_url || null, since: u.created_at, ver: !u.verify_block && c.n >= 10, total: c.n,
    _u: { id: u.id, photo_url: u.photo_url, photo_at: u.photo_at } };
}
