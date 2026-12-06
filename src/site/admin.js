// Owner-only admin panel API for the website (/api/admin/*). The same actions as the bot panel.

import {
  tg, now, DAY, t, esc, getUser, getAd, publishAd, removeFromChannel, sendPost, channelKeyboard, buildPost,
  adminCard, postLink, previewOpts, refreshChannelPost, logAction, logEvent, send, levelOf, adNo, whoName,
} from '../common.js';
import { notifyAlerts } from '../community.js';
import { closeReport, applyBan, deleteReportedAd, RR_UA } from '../staff.js';
import { publicAd, memberCounts } from './data.js';
import { SUSPECT_KIND } from '../protect.js';
import { chances, setChances, fund, addFund, sectors, decidePaid, unpin, weekSummary, winners, PRIZES, DEFAULT_CHANCES, wheelOn } from '../wheel.js';
import { getCfg, setCfg, bumpAd, restoreAd } from '../common.js';
import { nyGet, nySet, nyActive, nySeason } from './newyear.js';
import { raffleAdmin, createRaffle, endRaffle, activeRaffle, unshadow, updateRaffle } from '../raffle.js';
import { contentImport, contentList, contentDay, contentDone } from './content.js';

const REASONS = ['spam', 'forbidden', 'incomplete', 'duplicate', 'rules'];

function authorInfo(u, id) {
  return { id, name: u ? (u.first_name || '') : '', nick: u && u.username ? u.username : null, banned: !!(u && u.banned) };
}

async function fullAd(env, ad) {
  const author = await getUser(env, ad.user_id);
  const reports = await env.DB.prepare("SELECT COUNT(*) AS n FROM reports WHERE ad_id = ? AND status != 'closed'").bind(ad.id).first();
  const ids = JSON.parse(ad.channel_msg_ids || '[]');
  return {
    ...publicAd({ ...ad, published_at: ad.published_at || ad.created_at }),
    status: ad.status, reason: ad.reject_reason || null, contact: ad.contact || '', clicks: ad.contact_clicks || 0,
    created: ad.created_at, expires: ad.expires_at, onSite: !!ad.on_site, kind: ad.kind,
    channel: ids.length ? postLink(env, ids[0]) : null, openReports: reports ? reports.n : 0,
    author: authorInfo(author, ad.user_id),
  };
}

async function markAdminCard(env, ad, status) {
  if (!ad.admin_msg_id || !env.ADMIN_CHAT_ID) return;
  const author = await getUser(env, ad.user_id);
  await tg(env, 'editMessageText', { chat_id: env.ADMIN_CHAT_ID, message_id: ad.admin_msg_id, parse_mode: 'HTML',
    disable_web_page_preview: true, text: adminCard(env, ad, author, status) });
}

const siteLine = (env, ad) => (env.SITE_URL && ad.on_site ? `\n\n🌐 На сайті: ${env.SITE_URL}/ad/${ad.id}` : '');

async function stats(env) {
  const one = async (sql, ...b) => ((await env.DB.prepare(sql).bind(...b).first()) || {}).n || 0;
  const week = now() - 7 * DAY;
  const ev = (type) => one('SELECT COUNT(*) AS n FROM events WHERE type = ? AND created_at > ?', type, week);
  const counts = await memberCounts(env);
  return {
    channel: counts.ch, group: counts.gr,
    users: await one('SELECT COUNT(*) AS n FROM users'),
    active: await one("SELECT COUNT(*) AS n FROM ads WHERE status = 'published'"),
    pending: await one("SELECT COUNT(*) AS n FROM ads WHERE status = 'pending'"),
    reports: await one("SELECT COUNT(*) AS n FROM reports WHERE status != 'closed'"),
    suspects: await one("SELECT COUNT(*) AS n FROM suspects WHERE status = 'open'"),
    week: {
      ads: await one('SELECT COUNT(*) AS n FROM ads WHERE created_at > ?', week),
      published: await one('SELECT COUNT(*) AS n FROM ads WHERE published_at > ?', week),
      rejected: await ev('ad_rejected'),
      newUsers: await one('SELECT COUNT(*) AS n FROM users WHERE created_at > ?', week),
      siteViews: await ev('site_view'), adViews: await ev('ad_view'), contacts: await ev('contact_click'),
      siteAds: await ev('site_ad'), logins: await ev('site_login'),
    },
  };
}

export async function handleAdmin(env, request, path, owner, json, fail) {
  const method = request.method;
  const body = async () => { try { return await request.json(); } catch (e) { return {}; } };
  const staff = owner; // closeReport/applyBan expect a user row with id, username, first_name

  if (path === '/api/admin/stats') return json({ ok: true, stats: await stats(env) });

  if (path === '/api/admin/queue') {
    const { results } = await env.DB.prepare("SELECT * FROM ads WHERE status = 'pending' ORDER BY id LIMIT 50").all();
    const ads = [];
    for (const a of results) ads.push(await fullAd(env, a));
    return json({ ok: true, ads, reasons: REASONS.map((r) => ({ key: r, label: t('ua', `reason_${r}`) })) });
  }

  if (path === '/api/admin/reports') {
    const { results } = await env.DB.prepare("SELECT * FROM reports WHERE status != 'closed' ORDER BY id DESC LIMIT 50").all();
    const list = [];
    for (const r of results) {
      const target = r.target_id ? await getUser(env, r.target_id) : null;
      const ad = r.ad_id ? await getAd(env, r.ad_id) : null;
      list.push({
        id: r.id, reason: RR_UA[r.reason] || r.reason, note: r.note || '', count: r.count, created: r.created_at,
        msgText: r.msg_text || '', msgLink: r.msg_link || null,
        target: r.target_id ? authorInfo(target, r.target_id) : null,
        ad: ad ? { id: ad.id, no: '#' + adNo(ad.id), title: ad.title, status: ad.status } : null,
      });
    }
    return json({ ok: true, reports: list });
  }

  if (path === '/api/admin/wheel') {
    const { results: pending } = await env.DB.prepare("SELECT * FROM wheel_spins WHERE status = 'pending' ORDER BY id DESC LIMIT 20").all();
    const pend = [];
    for (const p of pending) pend.push({ id: p.id, prize: PRIZES[p.prize].short, note: p.note, ts: p.created_at, user: authorInfo(await getUser(env, p.user_id), p.user_id) });
    const pins = [];
    const { results: pr } = await env.DB.prepare("SELECT * FROM wheel_coupons WHERE kind = 'pin' AND status IN ('active','queued') ORDER BY id").all();
    for (const c of pr) pins.push({ id: c.id, status: c.status, ad: c.ad_id ? '#' + adNo(c.ad_id) : null, until: c.until, user: authorInfo(await getUser(env, c.user_id), c.user_id) });
    const { results: log } = await env.DB.prepare('SELECT * FROM wheel_fund_log ORDER BY id DESC LIMIT 10').all();
    return json({ ok: true, on: await wheelOn(env), chances: await chances(env), defaults: DEFAULT_CHANCES,
      prizes: Object.fromEntries(Object.entries(PRIZES).map(([k, v]) => [k, v.ua])), sectors: await sectors(env), fund: await fund(env),
      week: await weekSummary(env), pending: pend, pins, fundLog: log, winners: await winners(env, 10) });
  }
  if (path === '/api/admin/wheel/config' && method === 'POST') {
    const b = await body();
    if (b.on === true || b.on === false) await setCfg(env, 'wheel_on', b.on ? '1' : '0');
    if (b.chances && typeof b.chances === 'object') await setChances(env, b.chances);
    return json({ ok: true, msg: 'Збережено' });
  }
  if (path === '/api/admin/wheel/fund' && method === 'POST') {
    const b = await body();
    const d = Math.round(Number(b.delta) || 0);
    if (!d) return fail('delta');
    await addFund(env, d, `вручну власником: ${String(b.reason || '').slice(0, 100)}`);
    return json({ ok: true, msg: `Фонд: ${await fund(env)} ⭐` });
  }
  let w = path.match(/^\/api\/admin\/wheel\/spin\/(\d+)\/(give|deny)$/);
  if (w && method === 'POST') return json(await decidePaid(env, Number(w[1]), w[2] === 'give', owner.id));
  w = path.match(/^\/api\/admin\/wheel\/pin\/(\d+)\/unpin$/);
  if (w && method === 'POST') {
    const c = await env.DB.prepare('SELECT * FROM wheel_coupons WHERE id = ?').bind(Number(w[1])).first();
    if (!c) return fail('not_found', 404);
    if (c.status === 'active') await unpin(env, c, 'власник відкріпив');
    else await env.DB.prepare("UPDATE wheel_coupons SET status = 'new', ad_id = NULL WHERE id = ?").bind(c.id).run();
    return json({ ok: true, msg: 'Відкріплено' });
  }

  // 🎬 Content plan (owner only, like the whole admin API)
  if (path === '/api/admin/content') return json({ ok: true, days: await contentList(env) });
  if (path === '/api/admin/content/day') {
    const d = await contentDay(env, new URL(request.url).searchParams.get('d'));
    return d ? json({ ok: true, day: d }) : json({ ok: false, msg: 'День не знайдено' });
  }
  if (path === '/api/admin/content/import' && method === 'POST') return json(await contentImport(env, await body()));
  if (path === '/api/admin/content/done' && method === 'POST') { const b = await body(); return json(await contentDone(env, String(b.d || ''), !!b.done)); }

  // 🎁 Premium raffle
  if (path === '/api/admin/raffle') return json({ ok: true, ...(await raffleAdmin(env)) });
  if (path === '/api/admin/raffle/create' && method === 'POST') {
    const b = await body();
    return json(await createRaffle(env, owner.id, b));
  }
  if (path === '/api/admin/raffle/update' && method === 'POST') return json(await updateRaffle(env, owner.id, await body()));
  if (path === '/api/admin/raffle/end' && method === 'POST') {
    const ra = await activeRaffle(env);
    if (!ra) return json({ ok: false, msg: 'Активного розіграшу немає' });
    return json(await endRaffle(env, ra.id, owner.id));
  }
  if (path === '/api/admin/raffle/unshadow' && method === 'POST') {
    const b = await body();
    return json(await unshadow(env, Number(b.user), owner.id));
  }

  if (path === '/api/admin/newyear') {
    if (method === 'POST') {
      const s = await nySet(env, await body());
      return json({ ok: true, settings: s, active: nyActive(s), season: nySeason(), msg: 'Збережено' });
    }
    const s = await nyGet(env);
    return json({ ok: true, settings: s, active: nyActive(s), season: nySeason() });
  }

  if (path === '/api/admin/suspects') {
    const { results } = await env.DB.prepare("SELECT * FROM suspects WHERE status IN ('open','watch') ORDER BY updated_at DESC LIMIT 60").all();
    const info = async (id) => {
      const u = await getUser(env, id);
      const ads = await env.DB.prepare("SELECT COUNT(*) AS n FROM ads WHERE user_id = ? AND status IN ('pending','published')").bind(id).first();
      return { ...authorInfo(u, id), ads: ads.n };
    };
    const list = [];
    for (const r of results) {
      const related = [];
      for (const id of JSON.parse(r.related || '[]').slice(0, 10)) related.push(await info(id));
      list.push({ id: r.id, kind: r.kind, label: SUSPECT_KIND[r.kind] || r.kind, detail: r.detail, hits: r.hits, status: r.status,
        at: r.updated_at || r.created_at, user: await info(r.user_id), related });
    }
    return json({ ok: true, suspects: list });
  }

  let m = path.match(/^\/api\/admin\/suspect\/(\d+)\/(ok|watch|ban|banall)$/);
  if (m && method === 'POST') {
    const r = await env.DB.prepare('SELECT * FROM suspects WHERE id = ?').bind(Number(m[1])).first();
    if (!r) return fail('not_found', 404);
    if (m[2] === 'ok') {
      await env.DB.prepare("UPDATE suspects SET status = 'ok', updated_at = ? WHERE user_id = ? AND kind = ?").bind(now(), r.user_id, r.kind).run();
      return json({ ok: true, msg: 'Позначено: все гаразд' });
    }
    if (m[2] === 'watch') {
      await env.DB.prepare("UPDATE suspects SET status = 'watch', updated_at = ? WHERE id = ?").bind(now(), r.id).run();
      return json({ ok: true, msg: 'Стежимо: нові сигнали прийдуть вам у бот' });
    }
    const ids = m[2] === 'banall' ? [r.user_id, ...JSON.parse(r.related || '[]')] : [r.user_id];
    const out = [];
    for (const id of [...new Set(ids)]) {
      if (String(id) === String(owner.id)) continue;
      out.push(await applyBan(env, staff, id, 'spam', null, true));
      await env.DB.prepare("UPDATE suspects SET status = 'banned', updated_at = ? WHERE user_id = ? AND status IN ('open','watch')").bind(now(), id).run();
    }
    return json({ ok: true, msg: `Заблоковано акаунтів: ${out.length}` });
  }

  m = path.match(/^\/api\/admin\/report\/(\d+)\/(dismiss|delad|ban)$/);
  if (m && method === 'POST') {
    const rid = Number(m[1]);
    const rep = await env.DB.prepare('SELECT * FROM reports WHERE id = ?').bind(rid).first();
    if (!rep || rep.status === 'closed') return fail('not_found', 404);
    if (m[2] === 'dismiss') {
      await logAction(env, owner.id, 'reject_report', rep.target_id, `#${rid} (сайт)`);
      await closeReport(env, rid, 'reject', '✅ Відхилено, порушень немає (сайт)', staff);
      return json({ ok: true, msg: 'Скаргу відхилено' });
    }
    if (m[2] === 'delad') return json({ ok: true, msg: await deleteReportedAd(env, staff, rid) });
    if (!rep.target_id) return fail('no_target');
    return json({ ok: true, msg: await applyBan(env, staff, rep.target_id, rep.reason, rid, true) });
  }

  m = path.match(/^\/api\/admin\/ad\/(\d+)$/);
  if (m) {
    const ad = await getAd(env, Number(m[1]));
    if (!ad) return fail('not_found', 404);
    return json({ ok: true, ad: await fullAd(env, ad) });
  }

  m = path.match(/^\/api\/admin\/ad\/(\d+)\/(approve|reject|delete|extend|bump|star|ban|undel)$/);
  if (m && method === 'POST') {
    const ad = await getAd(env, Number(m[1]));
    if (!ad) return fail('not_found', 404);
    const act = m[2];
    const author = await getUser(env, ad.user_id);
    const who = esc(whoName(owner));

    if (act === 'undel') {
      const r = await restoreAd(env, ad.id, owner.id);
      return json(r.ok ? { ok: true, msg: r.msg } : { ok: false, msg: r.msg });
    }
    if (act === 'approve') {
      if (ad.status !== 'pending') return fail('state');
      const r = await publishAd(env, ad, owner.id);
      if (!r.ok) return fail('publish', 500, { msg: r.error });
      await notifyAlerts(env, ad, r.ids);
      await markAdminCard(env, ad, `✅ Опубліковано — ${who} (сайт)`);
      await logAction(env, owner.id, 'publish_ad', ad.user_id, `#${adNo(ad.id)}`);
      if (author) await send(env, author.id, t(author.lang || 'ua', 'published_user', { id: ad.id, link: postLink(env, r.ids[0]) }) + siteLine(env, ad));
      return json({ ok: true, msg: 'Опубліковано' });
    }
    if (act === 'reject') {
      if (ad.status !== 'pending') return fail('state');
      const { reason } = await body();
      const code = REASONS.includes(reason) ? reason : 'rules';
      await env.DB.prepare("UPDATE ads SET status = 'rejected', reject_reason = ?, moderated_by = ? WHERE id = ?").bind(code, owner.id, ad.id).run();
      await logEvent(env, 'ad_rejected', ad.user_id, code);
      await markAdminCard(env, ad, `❌ Відхилено (${t('ua', `reason_${code}`)}) — ${who} (сайт)`);
      await logAction(env, owner.id, 'reject_ad', ad.user_id, `#${adNo(ad.id)}`);
      if (author) await send(env, author.id, t(author.lang || 'ua', 'rejected_user', { id: ad.id, reason: t(author.lang || 'ua', `reason_${code}`) }));
      return json({ ok: true, msg: 'Відхилено' });
    }
    if (act === 'delete') {
      if (ad.status === 'deleted') return json({ ok: true, msg: 'Вже видалено' });
      if (ad.status === 'published') await removeFromChannel(env, ad);
      await env.DB.prepare("UPDATE ads SET status = 'deleted' WHERE id = ?").bind(ad.id).run();
      if (ad.status === 'pending') await markAdminCard(env, ad, `🗑 Видалено — ${who} (сайт)`);
      await logAction(env, owner.id, 'delete_ad', ad.user_id, `#${adNo(ad.id)} (сайт)`);
      if (author && author.id !== owner.id) await send(env, author.id, t(author.lang || 'ua', 'ad_removed_mod', { id: ad.id }));
      return json({ ok: true, msg: `#${adNo(ad.id)} видалено з каналу і сайту` });
    }
    if (act === 'extend') {
      if (ad.status !== 'published') return fail('state');
      const lv = await levelOf(env, ad.user_id);
      const exp = Math.max(ad.expires_at || 0, now()) + lv.days * DAY;
      await env.DB.prepare('UPDATE ads SET expires_at = ?, reminded = 0 WHERE id = ?').bind(exp, ad.id).run();
      await logAction(env, owner.id, 'extend_ad', ad.user_id, `#${adNo(ad.id)} (сайт)`);
      return json({ ok: true, msg: `Продовжено на ${lv.days} дн.` });
    }
    if (act === 'bump') {
      if (ad.status !== 'published') return fail('state');
      const r = await bumpAd(env, ad, { free: false });
      if (!r.ok) return fail(r.error === 'busy' ? 'busy' : 'publish', 500, { msg: r.error === 'busy' ? 'уже піднімається' : r.error });
      await logAction(env, owner.id, 'bump_ad', ad.user_id, `#${adNo(ad.id)} (сайт)`);
      return json({ ok: true, msg: 'Піднято нагору в каналі й на сайті' });
    }
    if (act === 'star') {
      ad.star = ad.star ? 0 : 1;
      await env.DB.prepare('UPDATE ads SET star = ? WHERE id = ?').bind(ad.star, ad.id).run();
      if (ad.status === 'published') await refreshChannelPost(env, ad);
      return json({ ok: true, msg: ad.star ? '⭐ Додано' : '⭐ Знято' });
    }
    if (act === 'ban') {
      if (String(ad.user_id) === String(owner.id)) return fail('self');
      return json({ ok: true, msg: await applyBan(env, staff, ad.user_id, 'rules', null, true) });
    }
  }
  return fail('not_found', 404);
}
