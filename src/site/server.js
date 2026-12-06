// Website router: runs in the same worker as the bot, on its own domain (SITE_URL).

import { tg, getSetting, logEvent } from '../common.js';
import { donationsOn } from '../community.js';
import { handleApi, currentUser, refreshPhoto } from './api.js';
import { activeAds, oneAd, publicAd, fxRates, memberCounts, weekCounts, popularCombos, subCombos, parseLanding, authorByPid } from './data.js';
import { ICONS } from './icons.js';
import SW_JS from './sw.js.txt';
import { homePage, adPage, docPage, sitemap, adminPage, wheelPage, authorPage, mapPage, chatsPage, ASSET_VERSION } from './page.js';
import { SITE_T } from './i18n.js';
import { curators } from '../team.js';
import { nyGet, nyActive, nyInject } from './newyear.js';
import APP_CSS from './app.css.txt';
import APP_JS from './app.js.txt';
import NY_CSS from './ny.css.txt';
import NY_JS from './ny.js.txt';

const LANGS = ['ua', 'en']; // Russian removed from the website (owner's decision)

export function siteHosts(env) {
  const main = env.SITE_URL ? new URL(env.SITE_URL).hostname : null;
  const aliases = String(env.SITE_ALIASES || '').split(',').map((s) => s.trim()).filter(Boolean);
  return { main, aliases };
}

export function isSiteRequest(env, url) {
  const { main, aliases } = siteHosts(env);
  return url.hostname === main || aliases.includes(url.hostname);
}

function langOf(request, url) {
  const q = url.searchParams.get('lang');
  if (LANGS.includes(q)) return q;
  const c = (request.headers.get('cookie') || '').match(/(?:^|;\s*)vus_lang=(ua|en)/);
  if (c) return c[1];
  const al = (request.headers.get('accept-language') || '').toLowerCase();
  if (al.startsWith('en')) return 'en';
  return 'ua';
}

const html = (body, status = 200) => new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });

async function donateInfo(env) {
  if (!(await donationsOn(env))) return { on: false };
  return { on: true, mono: (await getSetting(env, 'donate_mono')) || null, paypal: (await getSetting(env, 'donate_paypal')) || null };
}

// Telegram photo by file_id, cached at the edge for a week.
async function photo(env, request, fileId, ctx) {
  const cache = caches.default;
  const key = new Request(new URL(request.url).toString());
  const hit = await cache.match(key);
  if (hit) return hit;
  const f = await tg(env, 'getFile', { file_id: decodeURIComponent(fileId) });
  if (!f.ok) return new Response('not found', { status: 404 });
  const img = await fetch(`https://api.telegram.org/file/bot${env.BOT_TOKEN}/${f.result.file_path}`);
  if (!img.ok) return new Response('not found', { status: 404 });
  const res = new Response(img.body, { headers: { 'content-type': img.headers.get('content-type') || 'image/jpeg', 'cache-control': 'public, max-age=604800, immutable' } });
  if (ctx) ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

export async function handleSite(request, env, ctx) {
  const url = new URL(request.url);
  const { main, aliases } = siteHosts(env);

  // Old domain → new domain (keeps links and search positions).
  if (aliases.includes(url.hostname) && main) {
    return Response.redirect(`https://${main}${url.pathname}${url.search}`, 301);
  }

  const path = url.pathname.replace(/\/+$/, '') || '/';
  if (path.startsWith('/api/')) return handleApi(env, request, path);

  if (path === '/assets/app.css') {
    return new Response(APP_CSS, { headers: { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'public, max-age=31536000, immutable' } });
  }
  if (path === '/assets/app.js') {
    return new Response(`window.VUS_T=${JSON.stringify(SITE_T)};\n${APP_JS}`, {
      headers: { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'public, max-age=31536000, immutable' },
    });
  }
  if (path === '/assets/ny.css') {
    return new Response(NY_CSS, { headers: { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'public, max-age=31536000, immutable' } });
  }
  if (path === '/assets/ny.js') {
    return new Response(NY_JS, { headers: { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'public, max-age=31536000, immutable' } });
  }
  if (path.startsWith('/img/')) return photo(env, request, path.slice(5), ctx);
  // ── installable app (PWA) ──
  if (path === '/manifest.webmanifest') {
    return new Response(JSON.stringify({
      name: 'ВУС — Вільна Українська Спільнота', short_name: 'ВУС', id: '/', start_url: '/?src=app', scope: '/', display: 'standalone',
      background_color: '#0E1A33', theme_color: '#0E1A33', lang: 'uk', description: 'Безкоштовні оголошення українців в Україні та за кордоном',
      icons: [
        { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
        { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ],
      shortcuts: [
        { name: 'Чати', url: '/chats', icons: [{ src: '/icon-192.png', sizes: '192x192' }] },
        { name: 'Подати оголошення', url: '/?post=1', icons: [{ src: '/icon-192.png', sizes: '192x192' }] },
      ],
    }), { headers: { 'content-type': 'application/manifest+json; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
  }
  if (path === '/sw.js') {
    return new Response(SW_JS, { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache', 'service-worker-allowed': '/' } });
  }
  if (ICONS[path]) {
    const bin = Uint8Array.from(atob(ICONS[path]), (c) => c.charCodeAt(0));
    return new Response(bin, { headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=604800' } });
  }
  if (path === '/offline') {
    return new Response(`<!doctype html><html lang="uk"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#0E1A33"><title>Немає інтернету · ВУС</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0E1A33;color:#EEF2F7;font:17px/1.5 system-ui,sans-serif;text-align:center;padding:24px;box-sizing:border-box}
.n{background:#fff;color:#1B201D;max-width:340px;padding:28px 24px 22px;position:relative;box-shadow:0 18px 30px -18px rgba(0,0,0,.6);transform:rotate(-1deg)}
.n:before{content:"";position:absolute;top:-12px;left:50%;width:84px;height:24px;margin-left:-42px;background:rgba(255,255,255,.6);transform:rotate(-3deg)}
b{display:block;font:900 30px/1.1 Arial Black,Arial,sans-serif;color:#1D6B4C;margin-bottom:10px}button{margin-top:16px;border:0;border-radius:12px;padding:12px 20px;font:600 16px system-ui;background:#1D6B4C;color:#fff}</style></head>
<body><div class="n"><b>ВУС</b>Немає інтернету.<br>Перевірте зв’язок і спробуйте ще раз.<br><button onclick="location.reload()">Спробувати знову</button></div></body></html>`,
      { headers: { 'content-type': 'text/html; charset=utf-8' } });
  }
  // Google Search Console: proof of ownership for ogoloshennya.qr-tools.net (keep it, Google rechecks it).
  if (path === '/google840eec95ef4de412.html') {
    return new Response('google-site-verification: google840eec95ef4de412.html', { headers: { 'content-type': 'text/html; charset=utf-8' } });
  }
  if (path === '/robots.txt') {
    return new Response(`User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /admin\nSitemap: ${env.SITE_URL || ''}/sitemap.xml\n`, { headers: { 'content-type': 'text/plain' } });
  }

  const lang = langOf(request, url);
  const donate = await donateInfo(env);
  // 🎄 New Year decoration (admin panel → «🎄 Новий рік»); never on the admin page itself.
  let ny = null;
  try { const s = await nyGet(env); if (nyActive(s)) ny = s; } catch (e) { ny = null; }
  const page = (body, status) => html(ny ? nyInject(body, ny, ASSET_VERSION) : body, status);

  if (path === '/sitemap.xml') {
    const ads = await activeAds(env, 2000);
    return new Response(sitemap(env, ads, popularCombos(ads, 200).concat(subCombos(ads))), { headers: { 'content-type': 'application/xml; charset=utf-8' } });
  }
  if (path === '/rules' || path === '/privacy' || path === '/faq') return page(docPage(env, { lang, kind: path.slice(1), donate }));
  if (path === '/map') return page(mapPage(env, { lang, ads: await activeAds(env), donate }));
  const am = path.match(/^\/author\/([0-9a-f]{10})$/);
  if (am) {
    const author = await authorByPid(env, am[1]);
    if (!author) return page(adPage(env, { lang, ad: null, donate }), 404);
    author.photo = await refreshPhoto(env, author._u, null).catch(() => author.photo); // from Telegram, at most once a day
    const ads = await activeAds(env, 100, am[1]);
    return page(authorPage(env, { lang, author, ads, fx: await fxRates(env), donate }));
  }

  if (path === '/koleso') return page(wheelPage(env, { lang, donate }));
  if (path === '/chats') return page(chatsPage(env, { lang, donate }));

  if (path === '/admin') {
    const u = await currentUser(env, request);
    if (!u || !u.isOwner) return page(adPage(env, { lang, ad: null, donate }), 404);
    const adId = Number(url.searchParams.get('ad')) || null;
    const tab = ['queue', 'reports', 'suspects', 'wheel', 'raffle', 'newyear', 'content', 'find', 'stats'].includes(url.searchParams.get('tab')) ? url.searchParams.get('tab') : null;
    return html(adminPage(env, { lang, adId, tab }));
  }

  let m = path.match(/^\/ad\/(\d+)$/);
  if (m) {
    const raw = await oneAd(env, m[1]);
    const live = raw && raw.status === 'published' && raw.on_site && (!raw.expires_at || raw.expires_at > Math.floor(Date.now() / 1000));
    const fx = await fxRates(env);
    if (!live) return page(adPage(env, { lang, ad: null, donate }), 404);
    const ad = publicAd(raw, raw.inv || 0);
    const all = await activeAds(env, 300);
    const similar = all.filter((a) => a.id !== ad.id && (a.cat === ad.cat || a.city === ad.city)).slice(0, 5);
    await logEvent(env, 'site_view', null, 'ad');
    return page(adPage(env, { lang, ad, raw, fx, similar, donate }));
  }

  let preset = null;
  m = path.match(/^\/c\/(.+)$/);
  if (m) {
    preset = parseLanding(m[1].split('/'));
    preset.path = path;
  } else if (path !== '/') {
    return page(adPage(env, { lang, ad: null, donate }), 404);
  }

  const [ads, fx, counts, week] = await Promise.all([activeAds(env), fxRates(env), memberCounts(env), weekCounts(env)]);
  await logEvent(env, 'site_view', null, preset ? 'landing' : 'home');
  const cur = preset && (preset.city || preset.country) ? await curators(env) : [];
  return page(homePage(env, { lang, ads, fx, counts, week, popular: popularCombos(ads), preset, donate, curators: cur }));
}

export { ASSET_VERSION };
