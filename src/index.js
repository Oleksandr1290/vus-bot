// ВУС bot — entry point: routing, ad form, "My ads", ad moderation, cron.

import {
  tg, esc, now, fmtDate, t, DAY, AD_LIFETIME, LIMIT_PER_DAY, LIMIT_ACTIVE, MAX_PHOTOS, LINK_RE,
  ensureSchema, upsertUser, getUser, getSession, setSession, clearSession, getAd,
  isOwner, isStaffId, logAction, logEvent,
  menuFor, navRow, pairs, send, sendSys, sysPush, sendHtml, showMenu, removeButtons, answer, whoName,
  sendPost, removeFromChannel, publishAd, postLink, adminCard, modButtons, sendAdminCard, channelKeyboard,
  adNo, normTags, tagList, tagsLine, checkChannelAds, categoryLabel, groupId,
} from './common.js';
import { menuKeyOf, LANGS } from './i18n.js';
import { COUNTRIES, CATEGORIES, countryByCode, categoryByKey, parsePrice, subcatsOf, subcatByKey } from './data.js';
import {
  startReport, onReportInput, onReportButton, openReport,
  startApplication, onApplicationInput,
  showPanel, onStaffCommand, onStaffInput, onStaffButton,
  onGroupMessage, onGroupEdit, onChatMember, onAdminChange,
} from './staff.js';
import { cronWeekly } from './stats.js';
import { cronNight } from './ai.js';
import { isSiteRequest, handleSite } from './site/server.js';
import { contactKeys, contactLimit, afterSubmit, cronSuspectDigest, cronHideMembersHint } from './protect.js';
import { onWheelButton, cronWheel, wheelOn } from './wheel.js';
import { onRaffleButton, onRaffleReason, cronRaffle } from './raffle.js';
import { cronChats } from './site/chat.js';
import { cronTeam } from './team.js';
import { placeAd } from './geo.js';
import { onWebLoginStart, onWebLoginButton } from './weblogin.js';
import {
  requireMembership, askIdea, onIdeaText, onIdeaButton, onIdeaReplyInput, askDeleteData, onDeleteDataButton,
  showDonate, onDonateButton, onPreCheckout, onPayment, cronDonations, donationsOn,
  showAlerts, alertFromStart, onAlertButton, notifyAlerts,
} from './community.js';
import { onJoinRequest, onCaptchaButton, cronGuard } from './guard.js';
import { showInvite, onRefButton, onChannelMember, cronReferral } from './referral.js';
import { levelOf, nextBumpAt, bumpAd, setBotTexts, restoreAd } from './common.js';

// ───────────────────────────── entry points ─────────────────────────────

export default {
  async fetch(request, env, ctx) {
    const siteUrl = new URL(request.url);
    if (isSiteRequest(env, siteUrl)) {
      await ensureSchema(env);
      return handleSite(request, env, ctx);
    }
    const url = new URL(request.url);

    if (url.pathname === '/webhook' && request.method === 'POST') {
      if (request.headers.get('X-Telegram-Bot-Api-Secret-Token') !== env.WEBHOOK_SECRET) {
        return new Response('forbidden', { status: 403 });
      }
      const update = await request.json();
      try {
        await ensureSchema(env);
        await handleUpdate(update, env);
      } catch (e) {
        console.log('update error', e && e.stack ? e.stack : e);
      }
      return new Response('ok');
    }

    if (url.pathname === '/register') {
      if (url.searchParams.get('key') !== env.WEBHOOK_SECRET) return new Response('forbidden', { status: 403 });
      await ensureSchema(env);
      const hook = await tg(env, 'setWebhook', {
        url: `${url.origin}/webhook`,
        secret_token: env.WEBHOOK_SECRET,
        allowed_updates: ['message', 'edited_message', 'callback_query', 'chat_member', 'my_chat_member', 'chat_join_request', 'pre_checkout_query'],
      });
      const cmds = [];
      const pub = (a, b, c, d, e, f) => [
        { command: 'start', description: a }, { command: 'alerts', description: b }, { command: 'idea', description: c },
        { command: 'koleso', description: f }, { command: 'donate', description: d }, { command: 'deletedata', description: e },
      ];
      cmds.push(await tg(env, 'setMyCommands', { commands: pub('Головне меню', 'Сповіщення про нові оголошення', 'Запропонувати ідею', 'Подякувати ВУС', 'Видалити мої дані', 'Колесо фортуни') }));
      cmds.push(await tg(env, 'setMyCommands', { commands: pub('Главное меню', 'Уведомления о новых объявлениях', 'Предложить идею', 'Поблагодарить ВУС', 'Удалить мои данные', 'Колесо фортуны'), language_code: 'ru' }));
      cmds.push(await tg(env, 'setMyCommands', { commands: pub('Main menu', 'New-ad alerts', 'Suggest an idea', 'Thank VUS', 'Delete my data', 'Wheel of fortune'), language_code: 'en' }));
      const texts = await setBotTexts(env); // the text people see before pressing Start
      return Response.json({ webhook: hook, commands: cmds.map((c) => c.ok), description: texts });
    }

    return new Response('ВУС bot is running');
  },

  async scheduled(event, env, ctx) {
    // The trigger runs every 5 minutes: night mode is checked every time, the rest once an hour.
    const minute = new Date(event.scheduledTime || Date.now()).getUTCMinutes();
    ctx.waitUntil(ensureSchema(env).then(async () => {
      await cronNight(env);
      try { await checkChannelAds(env, 10); } catch (e) { console.log('checkChannelAds', e.message); }
      if (minute < 5) {
        await runCron(env);
        try {
          await cronSuspectDigest(env);
          await cronWheel(env);
          await cronRaffle(env);
          await cronTeam(env);
          await cronChats(env);
          await cronHideMembersHint(env, await groupId(env));
          const day = Math.floor(Date.now() / 86400000);
          await env.DB.prepare('DELETE FROM site_hits WHERE day < ?').bind(day - 1).run();
          await env.DB.prepare('DELETE FROM login_ips WHERE day < ?').bind(day - 2).run();
        } catch (e) { console.log('protect cron', e.message); }
      }
      else await cronWeekly(env);
    }));
  },
};

async function handleUpdate(update, env) {
  const m = update.message;
  if (m && m.chat.type === 'private') return onPrivateMessage(m, env);
  if (m && (m.chat.type === 'supergroup' || m.chat.type === 'group')) return onGroupMessage(env, m);
  const em = update.edited_message;
  if (em && (em.chat.type === 'supergroup' || em.chat.type === 'group')) return onGroupEdit(env, em);
  if (update.chat_member) {
    if (String(update.chat_member.chat.id) === String(env.CHANNEL_ID)) {
      await onAdminChange(env, update.chat_member);
      return onChannelMember(env, update.chat_member);
    }
    return onChatMember(env, update.chat_member);
  }
  if (update.chat_join_request) return onJoinRequest(env, update.chat_join_request);
  if (update.pre_checkout_query) return onPreCheckout(env, update.pre_checkout_query);
  if (update.callback_query) return onCallback(update.callback_query, env);
}

// ───────────────────────────── private messages ─────────────────────────────

const langPicker = () => ({
  inline_keyboard: [[
    { text: '🇺🇦 Українська', callback_data: 'lang:ua' },
    { text: 'Русский', callback_data: 'lang:ru' },
    { text: '🇬🇧 English', callback_data: 'lang:en' },
  ]],
});

// Link to the ad on the website (when it is shown there).
let env_SITE = '';
const siteLine = (env, ad) => (env.SITE_URL && ad.on_site ? `\n\n🌐 На сайті: ${env.SITE_URL}/ad/${ad.id}` : '');

async function onPrivateMessage(msg, env) {
  env_SITE = env.SITE_URL || '';
  const user = await upsertUser(env, msg.from);
  const text = (msg.text || '').trim();

  if (user.banned && !user.isStaff) return send(env, user.id, t(user.lang || 'ua', 'banned'));
  if (msg.successful_payment) return onPayment(env, user, msg);

  if (text.startsWith('/start')) {
    await clearSession(env, user.id);
    const payload = text.split(' ')[1] || '';
    if (!user.lang) return send(env, user.id, t('ua', 'choose_lang'), { reply_markup: langPicker() });
    if (payload === 'new') return startAd(env, user);
    if (payload.startsWith('sub-')) return alertFromStart(env, user, payload);
    if (payload === 'idea') return askIdea(env, user);
    if (payload === 'donate') return showDonate(env, user);
    if (payload === 'invite') return showInvite(env, user);
    if (payload.startsWith('report_')) return startReport(env, user, payload.slice(7));
    if (payload.startsWith('prepay_')) return startReport(env, user, payload.slice(7), 'prepay');
    if (payload.startsWith('wl_')) return onWebLoginStart(env, user, payload.slice(3));
    if (payload.startsWith('rep_') && user.isStaff) return openReport(env, user, payload.slice(4));
    return showMenu(env, user, 'welcome');
  }

  if (!user.lang) return send(env, user.id, t('ua', 'choose_lang'), { reply_markup: langPicker() });

  if (text === '/cancel') {
    await clearSession(env, user.id);
    return showMenu(env, user, 'cancelled');
  }

  // Admin commands: /ads, /reports, /user, /unban, /stats, /log, /applications, /post, /setup
  if (text.startsWith('/')) {
    const [rawCmd, ...rest] = text.slice(1).split(/\s+/);
    const cmd = rawCmd.split('@')[0].toLowerCase();
    // Commands for everyone.
    if (cmd === 'idea') { await clearSession(env, user.id); return askIdea(env, user); }
    if (cmd === 'alerts') { await clearSession(env, user.id); return showAlerts(env, user); }
    if (cmd === 'donate') return showDonate(env, user);
    if (cmd === 'koleso') return showWheelLink(env, user);
    if (cmd === 'deletedata') { await clearSession(env, user.id); return askDeleteData(env, user); }
    if (user.isStaff) {
      await clearSession(env, user.id);
      const handled = await onStaffCommand(env, user, cmd, rest.join(' ').trim());
      if (handled !== false) return;
    }
    return showMenu(env, user);
  }

  // Ad lookup by full number: #00000012
  if (/^#\d{8}$/.test(text)) return showAdByNumber(env, user, Number(text.slice(1)));

  // A menu button always wins, even in the middle of a form.
  const menuKey = menuKeyOf(text);
  if (menuKey) {
    await clearSession(env, user.id);
    return onMenu(env, user, menuKey);
  }

  const session = await getSession(env, user.id);
  const st = session.state || '';
  if (st.startsWith('ad:')) return onAdInput(env, user, session, msg);
  if (st.startsWith('rep:')) return onReportInput(env, user, session, msg);
  if (st === 'raf:reason') return onRaffleReason(env, user, session, msg);
  if (st.startsWith('app:')) return onApplicationInput(env, user, session, msg);
  if (st.startsWith('idea:')) return onIdeaText(env, user, msg);
  if (st === 'adm:idea_reply' && user.isOwner) return onIdeaReplyInput(env, user, session, msg);
  if (st.startsWith('adm:') && user.isStaff) return onStaffInput(env, user, session, msg);

  return showMenu(env, user);
}

async function showAdByNumber(env, user, id) {
  const ad = await getAd(env, id);
  const L = user.lang || 'ua';
  const visible = ad && (ad.status === 'published' || user.isOwner || ad.user_id === user.id);
  if (!visible) return send(env, user.id, t(L, 'ad_not_found_no', { id }));
  await sendPost(env, user.id, ad, null);
  const rows = [];
  if (ad.status === 'published' && ad.channel_msg_ids !== '[]') rows.push([{ text: '📢 Telegram', url: postLink(env, JSON.parse(ad.channel_msg_ids)[0]) }]);
  if (env.SITE_URL && ad.status === 'published' && ad.on_site) rows.push([{ text: '🌐 Сайт', url: `${env.SITE_URL}/ad/${ad.id}` }]);
  if (user.isOwner && env.SITE_URL) rows.push([{ text: '🛠 Керувати в адмін-панелі', url: `${env.SITE_URL}/admin?ad=${ad.id}` }]);
  const status = user.isOwner || ad.user_id === user.id ? `\n${t(L, `status_${ad.status}`)} · 👁 ${ad.views || 0} · 📞 ${ad.contact_clicks || 0}` : '';
  const tm = isOwner(env, ad.user_id) ? { curator: null } : await env.DB.prepare('SELECT curator FROM admins WHERE user_id = ?').bind(ad.user_id).first();
  const team = tm ? (tm.curator ? `\n🛡 Куратор ВУС · ${tm.curator}` : '\n🛡 Команда ВУС') : '';
  return send(env, user.id, `🔢 #${adNo(ad.id)}${team}${status}`, rows.length ? { reply_markup: { inline_keyboard: rows } } : {});
}

async function showWheelLink(env, user) {
  if (!env.SITE_URL || !(await wheelOn(env))) return send(env, user.id, '🎡 Колесо зараз вимкнене.');
  return send(env, user.id, '🎡 Колесо фортуни ВУС: крутіть безкоштовно раз на тиждень, а за кожного запрошеного друга отримуйте бонусне обертання (до 3 на тиждень).',
    { reply_markup: { inline_keyboard: [[{ text: '🎡 Крутити колесо', url: `${env.SITE_URL}/koleso` }]] } });
}

async function onMenu(env, user, key) {
  switch (key) {
    case 'menu_new': return startAd(env, user);
    case 'menu_my': return showMyAds(env, user);
    case 'menu_report': return startReport(env, user);
    case 'menu_admin': return startApplication(env, user);
    case 'menu_panel': return user.isStaff ? showPanel(env, user) : showMenu(env, user);
    case 'menu_invite': return showInvite(env, user);
    case 'menu_idea': return askIdea(env, user);
    case 'menu_help': {
      const L = user.lang;
      const kb = [
        [{ text: { ua: '🔔 Сповіщення', ru: '🔔 Уведомления', en: '🔔 Alerts' }[L] || '🔔', callback_data: 'com:alerts' },
         { text: t(L, 'menu_idea'), callback_data: 'com:idea' }],
      ];
      if (env.SITE_URL && (await wheelOn(env))) kb.push([{ text: { ua: '🎡 Колесо фортуни', ru: '🎡 Колесо фортуны', en: '🎡 Wheel of fortune' }[L] || '🎡', url: `${env.SITE_URL}/koleso` }]);
      if (await donationsOn(env)) kb.push([{ text: { ua: '☕ Подякувати', ru: '☕ Поблагодарить', en: '☕ Say thanks' }[L] || '☕', callback_data: 'com:donate' }]);
      kb.push([{ text: t(L, 'change_lang'), callback_data: 'lang:menu' }]);
      return send(env, user.id, t(L, 'help', {
        channel: env.CHANNEL_USERNAME || 'vus_ua',
        group: env.GROUP_USERNAME || 'vus_chat',
      }), { reply_markup: { inline_keyboard: kb } });
    }
  }
}

// ───────────────────────────── ad form ─────────────────────────────

const FORM_STEPS = ['mode', 'country', 'city', 'cat', 'subcat', 'title', 'body', 'price', 'photos', 'contact', 'site', 'map', 'prepay', 'preview'];
const FREE_STEPS = ['mode', 'country', 'city', 'cat', 'subcat', 'free', 'contact', 'site', 'map', 'prepay', 'preview'];

function stepsFor(data) {
  if (data.mode === 'free') return FREE_STEPS;
  const cat = categoryByKey(data.category);
  return cat && cat.price === 'none' ? FORM_STEPS.filter((s) => s !== 'price') : FORM_STEPS;
}

function nextStep(step, data) {
  const list = stepsFor(data);
  return list[list.indexOf(step) + 1];
}

function prevStep(step, data) {
  if (step === 'country_text') return 'country';
  if (step === 'tags') return 'contact';
  if (step === 'mapaddr') return 'map';
  if (step === 'prepay') return data.onSite ? 'map' : 'site'; // the map question is only for ads on the website
  if (step === 'city') return data.countryCode === 'XX' ? 'country_text' : 'country';
  const list = stepsFor(data);
  const i = list.indexOf(step);
  return i > 0 ? list[i - 1] : null;
}

async function checkLimits(env, user) {
  if (user.isStaff) return null; // власник і адміни — без лімітів
  const lv = await levelOf(env, user.id);
  const since = now() - DAY;
  const day = await env.DB.prepare(
    'SELECT COUNT(*) AS n, MIN(created_at) AS first FROM ads WHERE user_id = ? AND created_at > ?'
  ).bind(user.id, since).first();
  if (day.n >= lv.perDay) {
    const h = Math.max(1, Math.ceil((day.first + DAY - now()) / 3600));
    return t(user.lang, 'limit_day', { h, n: lv.perDay }) + (lv.perDay < 10 ? '\n\n' + t(user.lang, 'limit_day_more') : '');
  }
  const active = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM ads WHERE user_id = ? AND status IN ('pending','published')"
  ).bind(user.id).first();
  if (active.n >= lv.active) return t(user.lang, 'limit_active', { n: active.n });
  return null;
}

async function startAd(env, user, cq = null) {
  if (!(await requireMembership(env, user, cq))) return;
  const limit = await checkLimits(env, user);
  if (limit) return send(env, user.id, limit, { reply_markup: menuFor(env, user) });
  return goStep(env, user, 'mode', {});
}

async function goStep(env, user, step, data) {
  await setSession(env, user.id, `ad:${step}`, data);
  return promptStep(env, user, step, data);
}

function contactKeyboard(L, user, data) {
  const rows = [];
  if (user.username) {
    const u = '@' + user.username;
    rows.push([{ text: t(L, data.useTg ? 'contact_tg_on' : 'contact_tg_off', { u }), callback_data: 'ad:ct:tg' }]);
  }
  rows.push([data.phone
    ? { text: t(L, 'contact_phone_on', { p: data.phone }), callback_data: 'ad:ct:ph0' }
    : { text: t(L, 'contact_phone_add'), callback_data: 'ad:ct:ph' }]);
  if (data.useTg || data.phone || data.contactText) rows.push([{ text: t(L, 'contact_done'), callback_data: 'ad:ct:ok' }]);
  rows.push(navRow(L));
  return { inline_keyboard: rows };
}

// Ready-made text: suggest the phone / own @nick found in the text as the contact (once).
const PHONE_IN_FREE = /\+?\d[\d\s().\-]{7,18}\d/g;
function prefillContact(user, data) {
  if (data.mode !== 'free' || data.ctPre) return false;
  data.ctPre = true;
  const text = String(data.freeText || '');
  let found = false;
  if (!data.phone) {
    const ph = (text.match(PHONE_IN_FREE) || []).find((m) => m.replace(/\D/g, '').length >= 9);
    if (ph) { data.phone = ph.trim(); found = true; }
  }
  if (user.username && !data.useTg && new RegExp(`@${user.username}\\b`, 'i').test(text)) { data.useTg = true; found = true; }
  return found;
}

function composeContact(user, data) {
  const parts = [];
  if (data.useTg && user.username) parts.push('@' + user.username);
  if (data.contactText) parts.push(data.contactText);
  if (data.phone) parts.push(data.phone);
  return parts.join(' · ');
}

async function promptStep(env, user, step, data) {
  const L = user.lang;
  const kb = (rows, back = true) => ({ reply_markup: { inline_keyboard: [...rows, navRow(L, back)] } });

  switch (step) {
    case 'mode':
      return send(env, user.id, t(L, 'ask_mode'), kb([
        [{ text: t(L, 'mode_form'), callback_data: 'ad:m:form' }],
        [{ text: t(L, 'mode_free'), callback_data: 'ad:m:free' }],
      ], false));
    case 'country': {
      const btns = COUNTRIES.map((c) => ({ text: c[L] || c.ua, callback_data: `ad:c:${c.code}` }));
      btns.push({ text: t(L, 'other_country'), callback_data: 'ad:c:XX' });
      return send(env, user.id, t(L, 'ask_country'), kb(pairs(btns)));
    }
    case 'country_text':
      return send(env, user.id, t(L, 'ask_country_text'), kb([]));
    case 'city': {
      const c = countryByCode(data.countryCode);
      if (!c) return send(env, user.id, t(L, 'ask_city_text'), kb([]));
      const btns = c.cities.map(([ua, en], i) => ({ text: L === 'en' ? en : ua, callback_data: `ad:ci:${i}` }));
      return send(env, user.id, t(L, 'ask_city'), kb(pairs(btns)));
    }
    case 'cat': {
      const btns = CATEGORIES.map((c) => ({ text: c[L] || c.ua, callback_data: `ad:cat:${c.key}` }));
      return send(env, user.id, t(L, 'ask_cat'), kb(pairs(btns)));
    }
    case 'subcat': {
      const cat = categoryByKey(data.category);
      const btns = subcatsOf(data.category).map((s) => ({ text: s[L] || s.ua, callback_data: `ad:sc:${s.key}` }));
      return send(env, user.id, t(L, 'ask_subcat', { cat: cat ? (cat[L] || cat.ua) : '' }), kb(pairs(btns)));
    }
    case 'free':
      return send(env, user.id, t(L, 'ask_free'), kb([]));
    case 'title':
      return send(env, user.id, t(L, 'ask_title'), kb([]));
    case 'body':
      return send(env, user.id, t(L, 'ask_body'), kb([]));
    case 'price': {
      const cat = categoryByKey(data.category);
      const label = (cat && cat.pl && (cat.pl[L] || cat.pl.ua)) || 'Ціна';
      const range = cat && cat.price === 'range';
      const btns = [{ text: t(L, 'price_neg'), callback_data: 'ad:pr:neg' }];
      if (!range) btns.push({ text: t(L, 'price_free'), callback_data: 'ad:pr:free' });
      return send(env, user.id, t(L, range ? 'ask_price_range' : 'ask_price_single', { label }), kb([btns]));
    }
    case 'photos': {
      const n = (data.photos || []).length;
      const row = n > 0
        ? [{ text: t(L, 'photos_done'), callback_data: 'ad:ph:done' }]
        : [{ text: t(L, 'photos_none'), callback_data: 'ad:ph:none' }];
      return send(env, user.id, t(L, 'ask_photos'), kb([row]));
    }
    case 'contact': {
      const found = prefillContact(user, data);
      if (found) await setSession(env, user.id, 'ad:contact', data);
      return send(env, user.id, t(L, data.mode === 'free' ? (found ? 'ask_contact_found' : 'ask_contact_free') : 'ask_contact'), { reply_markup: contactKeyboard(L, user, data) });
    }
    case 'tags':
      return send(env, user.id, t(L, 'ask_tags'), { parse_mode: 'HTML', ...kb([[{ text: t(L, 'tags_skip'), callback_data: 'ad:tg:skip' }]]) });
    case 'site':
      return send(env, user.id, t(L, 'ask_site'), kb([[
        { text: t(L, 'site_yes'), callback_data: 'ad:site:1' },
        { text: t(L, 'site_no'), callback_data: 'ad:site:0' },
      ]]));
    case 'map':
      return send(env, user.id, t(L, 'ask_map'), kb([
        [{ text: t(L, 'map_city'), callback_data: 'ad:mp:city' }],
        [{ text: t(L, 'map_exact'), callback_data: 'ad:mp:exact' }],
        [{ text: t(L, 'map_no'), callback_data: 'ad:mp:no' }],
      ]));
    case 'mapaddr':
      return send(env, user.id, t(L, 'ask_mapaddr'), kb([]));
    case 'prepay':
      return send(env, user.id, t(L, 'ask_prepay'), kb([[{ text: t(L, 'prepay_ok'), callback_data: 'ad:pp:1' }]]));
    case 'preview': {
      await send(env, user.id, t(L, 'preview_title'));
      await sendPost(env, user.id, draftToAd(user, data), null);
      const mapLine = data.onSite && data.mapMode ? '\n' + (data.mapMode === 'exact' ? t(L, 'pv_map_exact', { a: data.mapAddr || '' }) : t(L, 'pv_map_city')) : '';
      return send(env, user.id, '👆' + mapLine, kb([[
        { text: t(L, 'submit'), callback_data: 'ad:sub' },
        { text: t(L, 'redo'), callback_data: 'ad:redo' },
      ]]));
    }
  }
}

function draftToAd(user, d) {
  const free = d.mode === 'free';
  const firstLine = free ? String(d.freeText || '').split('\n').find((x) => x.trim()) || '' : '';
  return {
    id: 0, user_id: user.id, kind: free ? 'free' : 'form',
    country: d.country, city: d.city, category: d.category, subcat: d.subcat || 'other',
    title: free ? firstLine.slice(0, 60) : d.title,
    body: free ? d.freeText : d.body,
    price: free ? 'none' : (d.price || 'none'),
    photos: JSON.stringify(d.photos || []),
    contact: composeContact(user, d),
    on_site: d.onSite ? 1 : 0,
    tags: d.tags || '',
    no_prepay: d.noPrepay ? 1 : 0,
  };
}

const PHONE_RE = /^\+?[\d\s()\-]{7,20}$/;

async function onAdInput(env, user, session, msg) {
  const L = user.lang;
  const step = session.state.slice(3);
  const data = session.data;
  const text = (msg.text || '').trim();

  const needText = async (min, max, field, next, opts = {}) => {
    if (!text) return send(env, user.id, t(L, 'err_text'));
    if (text.length > max) return send(env, user.id, t(L, 'err_long', { n: max }));
    if (text.length < min) return send(env, user.id, t(L, 'err_short'));
    if (opts.noLinks && LINK_RE.test(text)) return send(env, user.id, t(L, 'err_links'));
    data[field] = text;
    return goStep(env, user, next, data);
  };

  switch (step) {
    case 'country_text':
      data.countryCode = 'XX';
      return needText(2, 40, 'country', 'city');
    case 'city': return needText(2, 40, 'city', 'cat');
    case 'mapaddr': return needText(3, 120, 'mapAddr', 'prepay', { noLinks: true });
    case 'title': return needText(3, 80, 'title', 'body', { noLinks: true });
    case 'body': return needText(10, 800, 'body', nextStep('body', data), { noLinks: true });
    case 'price': {
      const p = parsePrice(text);
      if (!p) return send(env, user.id, t(L, 'err_price'));
      data.price = p;
      return goStep(env, user, 'photos', data);
    }
    case 'photos': {
      if (!msg.photo) return send(env, user.id, t(L, 'err_photo'));
      data.photos = data.photos || [];
      if (data.photos.length >= MAX_PHOTOS) return send(env, user.id, t(L, 'photos_max'));
      data.photos.push(msg.photo[msg.photo.length - 1].file_id);
      await setSession(env, user.id, session.state, data);
      return send(env, user.id, t(L, 'photo_added', { n: data.photos.length }), {
        reply_markup: { inline_keyboard: [[{ text: t(L, 'photos_done'), callback_data: 'ad:ph:done' }], navRow(L)] },
      });
    }
    case 'contact': {
      if (msg.contact) {
        const ph = String(msg.contact.phone_number || '');
        data.phone = ph.startsWith('+') ? ph : '+' + ph;
      } else if (!text) {
        return send(env, user.id, t(L, 'err_text'));
      } else if (PHONE_RE.test(text)) {
        data.phone = text;
      } else {
        if (text.length > 64) return send(env, user.id, t(L, 'err_long', { n: 64 }));
        if (LINK_RE.test(text)) return send(env, user.id, t(L, 'err_links'));
        data.contactText = text;
      }
      await setSession(env, user.id, session.state, data);
      if (data.phone && (msg.contact || PHONE_RE.test(text))) {
        // Bring back the main menu instead of the "share number" keyboard.
        await send(env, user.id, t(L, 'phone_added', { p: data.phone }), { reply_markup: menuFor(env, user) });
      }
      return promptStep(env, user, 'contact', data);
    }
    case 'free':
      return onFreeInput(env, user, session, msg);
    case 'tags': {
      const tags = normTags(text);
      if ((text.match(/\d/g) || []).length >= 7 && tags.length < text.split(',').filter((x) => x.trim()).length) {
        return send(env, user.id, t(L, 'err_tags_phone'));
      }
      if (!tags.length) return send(env, user.id, t(L, 'err_tags'));
      data.tags = tags.join(',');
      await send(env, user.id, t(L, 'tags_saved', { tags: tags.map((x) => '#' + x).join(' ') }));
      return goStep(env, user, 'site', data);
    }
    default:
      return promptStep(env, user, step, data);
  }
}

// Ready-made ad: text, or photo(s) with a caption. Album photos arrive as separate updates,
// so they are appended to the session atomically.
async function onFreeInput(env, user, session, msg) {
  const L = user.lang;
  const caption = (msg.caption || msg.text || '').trim();

  if (caption) {
    if (caption.length > 900) return send(env, user.id, t(L, 'err_long', { n: 900 }));
    if (caption.length < 15) return send(env, user.id, t(L, 'err_short'));
    if (LINK_RE.test(caption)) return send(env, user.id, t(L, 'err_links'));
  }

  if (msg.photo) {
    const fileId = msg.photo[msg.photo.length - 1].file_id;
    await env.DB.prepare(
      `UPDATE sessions SET data = json_set(data, '$.photos',
         json_insert(COALESCE(json_extract(data, '$.photos'), json('[]')), '$[#]', ?1)), updated_at = ?2
       WHERE user_id = ?3 AND json_array_length(COALESCE(json_extract(data, '$.photos'), json('[]'))) < ?4`
    ).bind(fileId, now(), user.id, MAX_PHOTOS).run();
    if (caption) {
      await env.DB.prepare("UPDATE sessions SET data = json_set(data, '$.freeText', ?1) WHERE user_id = ?2").bind(caption, user.id).run();
    }
    if (msg.media_group_id) {
      // Show the "Done" button once per album.
      const r = await env.DB.prepare(
        "UPDATE sessions SET data = json_set(data, '$.mg', ?1) WHERE user_id = ?2 AND COALESCE(json_extract(data, '$.mg'), '') != ?1"
      ).bind(String(msg.media_group_id), user.id).run();
      if (r.meta && r.meta.changes === 0) return;
      return send(env, user.id, t(L, 'free_photos_wait'), {
        reply_markup: { inline_keyboard: [[{ text: t(L, 'photos_done'), callback_data: 'ad:fr:ok' }], navRow(L)] },
      });
    }
    if (caption) {
      const s = await getSession(env, user.id);
      return goStep(env, user, 'contact', s.data);
    }
    return send(env, user.id, t(L, 'free_need_text'), { reply_markup: { inline_keyboard: [navRow(L)] } });
  }

  if (!caption) return send(env, user.id, t(L, 'err_text'));
  const s = await getSession(env, user.id);
  s.data.freeText = caption;
  return goStep(env, user, 'contact', s.data);
}

const BUTTON_STATE = { m: 'mode', c: 'country', ci: 'city', cat: 'cat', sc: 'subcat', pr: 'price', ph: 'photos', ct: 'contact', fr: 'free', tg: 'tags', site: 'site', mp: 'map', pp: 'prepay', sub: 'preview', redo: 'preview' };

async function onAdButton(env, user, cq, parts) {
  const L = user.lang;
  const session = await getSession(env, user.id);
  const expected = BUTTON_STATE[parts[1]];
  if (session.state !== `ad:${expected}`) return answer(env, cq, t(L, 'stale'));
  const data = session.data;

  // Contact toggles edit the same message instead of sending a new one.
  if (parts[1] === 'ct' && (parts[2] === 'tg' || parts[2] === 'ph0')) {
    if (parts[2] === 'tg') data.useTg = !data.useTg;
    if (parts[2] === 'ph0') data.phone = null;
    await setSession(env, user.id, session.state, data);
    await tg(env, 'editMessageReplyMarkup', { chat_id: cq.message.chat.id, message_id: cq.message.message_id, reply_markup: contactKeyboard(L, user, data) });
    return answer(env, cq);
  }
  if (parts[1] === 'ct' && parts[2] === 'ok' && !composeContact(user, data)) return answer(env, cq, t(L, 'contact_need'), true);
  if (parts[1] === 'fr' && !data.freeText) {
    await answer(env, cq);
    return send(env, user.id, t(L, 'free_need_text'));
  }

  await removeButtons(env, cq.message);
  await answer(env, cq);

  switch (parts[1]) {
    case 'm':
      data.mode = parts[2] === 'free' ? 'free' : 'form';
      return goStep(env, user, 'country', data);
    case 'c': {
      if (parts[2] === 'XX') {
        data.countryCode = 'XX';
        return goStep(env, user, 'country_text', data);
      }
      const c = countryByCode(parts[2]);
      data.countryCode = c.code;
      data.country = c.ua;
      return goStep(env, user, 'city', data);
    }
    case 'ci': {
      const c = countryByCode(data.countryCode);
      const city = c && c.cities[Number(parts[2])];
      if (!city) return promptStep(env, user, 'city', data);
      data.city = city[0];
      return goStep(env, user, 'cat', data);
    }
    case 'cat':
      if (!categoryByKey(parts[2])) return promptStep(env, user, 'cat', data);
      data.category = parts[2];
      delete data.subcat;
      return goStep(env, user, 'subcat', data);
    case 'sc':
      if (!subcatByKey(data.category, parts[2])) return promptStep(env, user, 'subcat', data);
      data.subcat = parts[2];
      return goStep(env, user, nextStep('subcat', data), data);
    case 'pr': data.price = parts[2]; return goStep(env, user, 'photos', data);
    case 'ph': if (parts[2] === 'none') data.photos = []; return goStep(env, user, 'contact', data);
    case 'ct':
      if (parts[2] === 'ph') {
        return send(env, user.id, t(L, 'ask_phone'), {
          reply_markup: { keyboard: [[{ text: t(L, 'phone_btn'), request_contact: true }]], resize_keyboard: true, one_time_keyboard: true },
        });
      }
      data.contact = composeContact(user, data);
      return goStep(env, user, 'tags', data);
    case 'fr': return goStep(env, user, 'contact', data);
    case 'tg': data.tags = ''; return goStep(env, user, 'site', data);
    case 'site': data.onSite = parts[2] === '1'; if (!data.onSite) data.mapMode = null; return goStep(env, user, data.onSite ? 'map' : 'prepay', data);
    case 'mp':
      data.mapMode = parts[2] === 'city' || parts[2] === 'exact' ? parts[2] : null;
      if (data.mapMode !== 'exact') data.mapAddr = null;
      return goStep(env, user, data.mapMode === 'exact' ? 'mapaddr' : 'prepay', data);
    case 'pp': data.noPrepay = true; return goStep(env, user, 'preview', data);
    case 'redo': return goStep(env, user, 'mode', {});
    case 'sub': return submitAd(env, user, data);
  }
}

async function submitAd(env, user, data) {
  if (!data.noPrepay) return goStep(env, user, 'prepay', data); // the pledge is required
  if (!(await requireMembership(env, user))) return clearSession(env, user.id);
  const limit = await checkLimits(env, user);
  if (limit) {
    await clearSession(env, user.id);
    return send(env, user.id, limit, { reply_markup: menuFor(env, user) });
  }
  const d = draftToAd(user, data);
  // Limits count per person: the same phone/nick on another account shares the limit.
  const cl = await contactLimit(env, user, contactKeys(env, d.contact, d.title, d.body), await levelOf(env, user.id));
  if (cl) {
    await clearSession(env, user.id);
    return send(env, user.id, t(user.lang, cl.code === 'limit_day' ? 'limit_contact_day' : 'limit_contact_active', { n: cl.n }), { reply_markup: menuFor(env, user) });
  }
  const res = await env.DB.prepare(
    `INSERT INTO ads (user_id, kind, country, city, category, subcat, title, body, price, photos, contact, on_site, tags, no_prepay, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'pending', ?)`
  ).bind(user.id, d.kind, d.country, d.city, d.category, d.subcat || 'other', d.title, d.body, d.price, d.photos, d.contact, d.on_site, d.tags || null, now()).run();
  const id = res.meta.last_row_id;
  await clearSession(env, user.id);
  if (data.onSite && data.mapMode) {
    const g = await placeAd(env, id, { country: d.country, city: d.city, mode: data.mapMode, addr: data.mapAddr });
    if (g.fellBack) await send(env, user.id, t(user.lang, g.mode ? 'map_fallback' : 'map_none'));
  }
  const ad = await afterSubmit(env, await getAd(env, id));

  // Оголошення власника публікуються одразу, без модерації.
  if (user.isOwner) {
    const r = await publishAd(env, ad, user.id);
    if (!r.ok) return send(env, user.id, `⚠️ Не вдалося опублікувати #${adNo(id)}: ${r.error}`, { reply_markup: menuFor(env, user) });
    await notifyAlerts(env, ad, r.ids);
    return sendSys(env, user.id, t(user.lang, 'published_user', { id, link: postLink(env, r.ids[0]) }) + siteLine(env, ad), { reply_markup: menuFor(env, user) }, `/ad/${id}`);
  }

  await sendAdminCard(env, ad, user);
  return send(env, user.id, t(user.lang, 'submitted', { id }), { reply_markup: menuFor(env, user) });
}

// ───────────────────────────── ad moderation ─────────────────────────────

const REASONS = ['spam', 'forbidden', 'incomplete', 'duplicate', 'rules'];

async function onModeration(env, cq, parts) {
  const [, action, idStr, reason] = parts;
  const ad = await getAd(env, Number(idStr));
  const msg = cq.message;
  if (!ad) return answer(env, cq, 'Оголошення не знайдено');
  const author = await getUser(env, ad.user_id);
  ad.priority = (await levelOf(env, ad.user_id)).priority ? 1 : 0;

  if (ad.status !== 'pending') {
    await removeButtons(env, msg);
    return answer(env, cq, 'Вже оброблено');
  }

  // Nobody moderates their own ad (except the owner): another admin has to check it.
  if (String(ad.user_id) === String(cq.from.id) && !isOwner(env, cq.from.id) && action !== 'back') {
    return answer(env, cq, 'Своє оголошення перевіряє інший адмін.', true);
  }

  if (action === 'no') {
    await tg(env, 'editMessageReplyMarkup', {
      chat_id: msg.chat.id, message_id: msg.message_id,
      reply_markup: { inline_keyboard: [
        ...pairs(REASONS.map((r) => ({ text: t('ua', `reason_${r}`), callback_data: `mod:r:${ad.id}:${r}` }))),
        [{ text: '⬅️ Назад', callback_data: `mod:back:${ad.id}` }],
      ] },
    });
    return answer(env, cq);
  }

  if (action === 'back') {
    await tg(env, 'editMessageReplyMarkup', { chat_id: msg.chat.id, message_id: msg.message_id, reply_markup: modButtons(ad.id) });
    return answer(env, cq);
  }

  if (action === 'ok') {
    const r = await publishAd(env, ad, cq.from.id);
    if (!r.ok) return answer(env, cq, `Не вдалося опублікувати: ${r.error}`, true);
    await notifyAlerts(env, ad, r.ids);
    const status = `✅ Опубліковано — ${esc(whoName(cq.from))}`;
    await tg(env, 'editMessageText', {
      chat_id: msg.chat.id, message_id: msg.message_id, parse_mode: 'HTML', disable_web_page_preview: true,
      text: adminCard(env, ad, author, status),
    });
    await syncAdminCopy(env, ad, author, msg, status);
    await logAction(env, cq.from.id, 'publish_ad', ad.user_id, `#${adNo(ad.id)}`);
    if (author) await sendSys(env, author.id, t(author.lang, 'published_user', { id: ad.id, link: postLink(env, r.ids[0]) }) + siteLine(env, ad), {}, `/ad/${ad.id}`);
    return answer(env, cq, 'Опубліковано');
  }

  if (action === 'r') {
    const code = REASONS.includes(reason) ? reason : 'rules';
    await env.DB.prepare("UPDATE ads SET status = 'rejected', reject_reason = ?, moderated_by = ? WHERE id = ?")
      .bind(code, cq.from.id, ad.id).run();
    await logEvent(env, 'ad_rejected', ad.user_id, code);
    const status = `❌ Відхилено (${t('ua', `reason_${code}`)}) — ${esc(whoName(cq.from))}`;
    await tg(env, 'editMessageText', {
      chat_id: msg.chat.id, message_id: msg.message_id, parse_mode: 'HTML', disable_web_page_preview: true,
      text: adminCard(env, ad, author, status),
    });
    await syncAdminCopy(env, ad, author, msg, status);
    await logAction(env, cq.from.id, 'reject_ad', ad.user_id, `#${adNo(ad.id)}`);
    if (author) await sendSys(env, author.id, t(author.lang, 'rejected_user', { id: ad.id, reason: t(author.lang, `reason_${code}`) }), {}, '#cab');
    return answer(env, cq, 'Відхилено');
  }

  return answer(env, cq);
}

// When an ad is moderated from the bot, update its card in the admin channel too.
async function syncAdminCopy(env, ad, author, msg, status) {
  if (!ad.admin_msg_id || String(msg.chat.id) === String(env.ADMIN_CHAT_ID)) return;
  await tg(env, 'editMessageText', {
    chat_id: env.ADMIN_CHAT_ID, message_id: ad.admin_msg_id, parse_mode: 'HTML', disable_web_page_preview: true,
    text: adminCard(env, ad, author, status),
  });
}

// ───────────────────────────── my ads ─────────────────────────────

function myAdText(L, ad) {
  let s = `<b>#${adNo(ad.id)} · ${esc(ad.title)}</b>\n${t(L, `status_${ad.status}`)}`;
  if (ad.status === 'published') s += `\n${t(L, 'until', { d: fmtDate(ad.expires_at) })}`;
  if (ad.status === 'published' || ad.status === 'expired') s += `\n👁 ${ad.views || 0} · 📞 ${ad.contact_clicks || 0}`;
  s += `\n📂 ${esc(categoryLabel(ad, L))}`;
  if (tagList(ad).length) s += `\n🏷 ${esc(tagsLine(ad))}`;
  if (ad.status === 'published' && ad.on_site && env_SITE) s += `\n🌐 ${env_SITE}/ad/${ad.id}`;
  return s;
}

function myAdButtons(L, ad, canBump = false) {
  const row = [];
  if (ad.status === 'published') row.push({ text: t(L, 'extend'), callback_data: `my:ext:${ad.id}` });
  if (ad.status === 'published') row.push({ text: t(L, 'bump_btn'), callback_data: `my:up:${ad.id}` }); // free for everyone, once in 7 days
  if (ad.status === 'published' || ad.status === 'pending') row.push({ text: t(L, 'delete'), callback_data: `my:del:${ad.id}` });
  const rows = row.length ? [row] : [];
  if (ad.status === 'published' || (ad.status === 'expired' && !ad.sold_via)) rows.push([{ text: t(L, 'sold_btn'), callback_data: `my:sold:${ad.id}` }]);
  return { inline_keyboard: rows };
}

// "Sold / not relevant": off the website, the channel post stays. The answer feeds the weekly stats.
const soldKeyboard = (L, id) => ({ inline_keyboard: [
  [{ text: t(L, 'sold_vus'), callback_data: `my:sv:${id}:vus` }],
  [{ text: t(L, 'sold_other'), callback_data: `my:sv:${id}:other` }],
  [{ text: t(L, 'sold_none'), callback_data: `my:sv:${id}:none` }],
] });

export async function markSold(env, ad, via) {
  await env.DB.prepare("UPDATE ads SET status = 'sold', sold_via = ?, sold_at = ? WHERE id = ?").bind(via, now(), ad.id).run();
  await logEvent(env, 'ad_sold_' + via, ad.user_id, ad.id);
}

async function showMyAds(env, user) {
  const L = user.lang;
  const { results } = await env.DB.prepare(
    "SELECT * FROM ads WHERE user_id = ? AND status != 'deleted' ORDER BY id DESC LIMIT 10"
  ).bind(user.id).all();
  if (!results.length) return send(env, user.id, t(L, 'my_empty'), { reply_markup: menuFor(env, user) });
  const lv = await levelOf(env, user.id);
  await send(env, user.id, t(L, 'my_title'));
  for (const ad of results) await sendHtml(env, user.id, myAdText(L, ad), { reply_markup: myAdButtons(L, ad, !!lv.bump) });
}

async function onMyButton(env, user, cq, parts) {
  const L = user.lang;
  const ad = await getAd(env, Number(parts[2]));
  if (!ad || ad.user_id !== user.id) return answer(env, cq, t(L, 'stale'));
  const msg = cq.message;

  switch (parts[1]) {
    case 'sold':
      await tg(env, 'editMessageReplyMarkup', { chat_id: msg.chat.id, message_id: msg.message_id, reply_markup: soldKeyboard(L, ad.id) });
      return answer(env, cq, t(L, 'sold_ask'));
    case 'sv': {
      if (!['published', 'expired'].includes(ad.status) || ad.sold_via) return answer(env, cq, t(L, 'stale'));
      const via = ['vus', 'other', 'none'].includes(parts[3]) ? parts[3] : 'none';
      await markSold(env, ad, via);
      await removeButtons(env, msg);
      await answer(env, cq);
      return send(env, user.id, t(L, via === 'vus' ? 'sold_done_vus' : 'sold_done', { id: ad.id }));
    }
    case 'ext': {
      if (ad.status !== 'published') return answer(env, cq, t(L, 'stale'));
      const lv = await levelOf(env, user.id);
      const exp = now() + lv.days * DAY;
      await env.DB.prepare('UPDATE ads SET expires_at = ?, reminded = 0 WHERE id = ?').bind(exp, ad.id).run();
      await logEvent(env, 'ad_extended', user.id, ad.id);
      await answer(env, cq);
      return send(env, user.id, t(L, 'extended', { id: ad.id, d: fmtDate(exp) }));
    }
    case 'del':
      await tg(env, 'editMessageReplyMarkup', {
        chat_id: msg.chat.id, message_id: msg.message_id,
        reply_markup: { inline_keyboard: [[
          { text: t(L, 'yes_delete'), callback_data: `my:delok:${ad.id}` },
          { text: t(L, 'no'), callback_data: `my:no:${ad.id}` },
        ]] },
      });
      return answer(env, cq, t(L, 'delete_confirm', { id: ad.id }));
    case 'no': {
      const lv = await levelOf(env, user.id);
      await tg(env, 'editMessageReplyMarkup', { chat_id: msg.chat.id, message_id: msg.message_id, reply_markup: myAdButtons(L, ad, !!lv.bump) });
      return answer(env, cq);
    }
    case 'up': {
      if (ad.status !== 'published') return answer(env, cq, t(L, 'stale'));
      const next = await nextBumpAt(env, ad.id);
      if (next > now()) return answer(env, cq, t(L, 'bump_wait', { d: fmtDate(next) }), true);
      const r = await bumpAd(env, ad);
      if (!r.ok) return answer(env, cq, r.error === 'busy' ? '⏳ Уже піднімаємо, зачекайте кілька секунд' : r.error === 'wait' ? t(L, 'bump_wait', { d: fmtDate(await nextBumpAt(env, ad.id)) }) : r.error === 'state' ? t(L, 'stale') : r.error, true);
      await answer(env, cq);
      return send(env, user.id, t(L, 'bumped', { id: ad.id }) + '\n' + postLink(env, r.ids[0]));
    }
    case 'delok': {
      if (ad.status === 'published') await removeFromChannel(env, ad);
      await env.DB.prepare("UPDATE ads SET status = 'deleted' WHERE id = ?").bind(ad.id).run();
      await logEvent(env, 'ad_deleted_author', user.id, ad.id);
      await tg(env, 'editMessageText', { chat_id: msg.chat.id, message_id: msg.message_id, text: t(L, 'deleted', { id: ad.id }) });
      return answer(env, cq);
    }
  }
  return answer(env, cq);
}

// ───────────────────────────── callbacks ─────────────────────────────

async function onCallback(cq, env) {
  const parts = (cq.data || '').split(':');
  const chat = cq.message && cq.message.chat;
  const inAdminChat = chat && String(chat.id) === String(env.ADMIN_CHAT_ID);

  // Ad moderation: from the admin channel, or from the bot by staff.
  if (parts[0] === 'mod') {
    if (!inAdminChat && !(await isStaffId(env, cq.from.id))) return answer(env, cq);
    if (inAdminChat) await upsertUser(env, cq.from);
    return onModeration(env, cq, parts);
  }

  const user = await upsertUser(env, cq.from);

  if (parts[0] === 'wh') return onWheelButton(env, user, cq, parts);
  if (parts[0] === 'raf') return onRaffleButton(env, user, cq, parts);
  if (parts[0] === 'rst') {
    if (!isOwner(env, user.id)) return answer(env, cq, 'Лише для власника', true);
    const r = await restoreAd(env, Number(parts[1]), user.id);
    if (r.ok && cq.message) await tg(env, 'editMessageReplyMarkup', { chat_id: cq.message.chat.id, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [] } });
    if (r.ok) await send(env, user.id, '♻️ ' + r.msg + '\n' + r.link);
    return answer(env, cq, r.msg, !r.ok);
  }
  if (parts[0] === 'wl') return onWebLoginButton(env, user, cq, parts);

  // "Це не я": ends every website session of this account at once.
  if (cq.data === 'sec:killall') {
    await env.DB.prepare('UPDATE users SET sess_ver = sess_ver + 1 WHERE id = ?').bind(user.id).run();
    await logAction(env, user.id, 'sessions_killed', user.id, 'усі входи на сайт завершено');
    if (cq.message) await tg(env, 'editMessageReplyMarkup', { chat_id: cq.message.chat.id, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [] } });
    await send(env, user.id, '✅ Усі входи на сайт завершено. Увійдіть заново через Telegram.\n\nЯкщо підозрюєте злам акаунта: Налаштування → Пристрої → завершіть невідомі сеанси і змініть хмарний пароль.');
    return answer(env, cq, 'Готово');
  }

  // Staff buttons (also pressed in the admin channel, e.g. admin applications).
  if (['pan', 'adr', 'usr', 'adm', 'app', 'post', 'st', 'cfg', 'ai', 'prm'].includes(parts[0])) {
    if (!user.isStaff) return answer(env, cq, 'Лише для адміністраторів', true);
    return onStaffButton(env, user, cq, parts);
  }

  if (parts[0] === 'jc') return onCaptchaButton(env, user, cq, parts);
  if (parts[0] === 'join') {
    if (!(await requireMembership(env, user, cq))) return;
    await answer(env, cq, '✅');
    await removeButtons(env, cq.message);
    return startAd(env, user);
  }
  if (parts[0] === 'idea') return onIdeaButton(env, user, cq, parts);
  if (parts[0] === 'alrt') return onAlertButton(env, user, cq, parts);
  if (parts[0] === 'don') return onDonateButton(env, user, cq, parts);
  if (parts[0] === 'deldata') return onDeleteDataButton(env, user, cq, parts);
  if (parts[0] === 'com') {
    await answer(env, cq);
    if (parts[1] === 'alerts') return showAlerts(env, user);
    if (parts[1] === 'idea') return askIdea(env, user);
    if (parts[1] === 'donate') return showDonate(env, user);
    return;
  }

  if (user.banned && !user.isStaff) return answer(env, cq, t(user.lang || 'ua', 'banned'));

  if (parts[0] === 'lang') {
    if (parts[1] === 'menu') {
      await answer(env, cq);
      return send(env, user.id, t('ua', 'choose_lang'), { reply_markup: langPicker() });
    }
    if (!LANGS.includes(parts[1])) return answer(env, cq);
    await env.DB.prepare('UPDATE users SET lang = ? WHERE id = ?').bind(parts[1], user.id).run();
    user.lang = parts[1];
    await removeButtons(env, cq.message);
    await answer(env, cq);
    return showMenu(env, user, 'welcome');
  }

  if (!user.lang) return answer(env, cq);

  if (parts[0] === 'nav') {
    const session = await getSession(env, user.id);
    if (!session.state) { await removeButtons(env, cq.message); return answer(env, cq, t(user.lang, 'stale')); }
    await removeButtons(env, cq.message);
    await answer(env, cq);
    if (parts[1] === 'cancel' || !session.state.startsWith('ad:')) {
      await clearSession(env, user.id);
      return showMenu(env, user, 'cancelled');
    }
    const prev = prevStep(session.state.slice(3), session.data);
    if (!prev) return promptStep(env, user, session.state.slice(3), session.data);
    return goStep(env, user, prev, session.data);
  }

  if (parts[0] === 'ad') return onAdButton(env, user, cq, parts);
  if (parts[0] === 'my') return onMyButton(env, user, cq, parts);
  if (parts[0] === 'rep') return onReportButton(env, user, cq, parts);
  if (parts[0] === 'ref') return onRefButton(env, user, cq, parts);

  return answer(env, cq);
}

// ───────────────────────────── cron: reminders, expiry, mutes ─────────────────────────────

async function runCron(env) {
  const ts = now();

  const soon = await env.DB.prepare(
    "SELECT * FROM ads WHERE status = 'published' AND reminded = 0 AND expires_at > ? AND expires_at <= ?"
  ).bind(ts, ts + 2 * DAY).all();
  for (const ad of soon.results) {
    const u = await getUser(env, ad.user_id);
    if (u) {
      await sysPush(env, u.id, t(u.lang, 'expire_soon', { id: ad.id, title: ad.title }), '#cab');
      await send(env, u.id, t(u.lang, 'expire_soon', { id: ad.id, title: ad.title }), {
        reply_markup: { inline_keyboard: [[{ text: t(u.lang, 'extend'), callback_data: `my:ext:${ad.id}` }]] },
      });
    }
    await env.DB.prepare('UPDATE ads SET reminded = 1 WHERE id = ?').bind(ad.id).run();
  }

  const expired = await env.DB.prepare("SELECT * FROM ads WHERE status = 'published' AND expires_at <= ?").bind(ts).all();
  for (const ad of expired.results) {
    await removeFromChannel(env, ad);
    await env.DB.prepare("UPDATE ads SET status = 'expired' WHERE id = ?").bind(ad.id).run();
    await logEvent(env, 'ad_expired', ad.user_id, ad.id);
    const u = await getUser(env, ad.user_id);
    if (u) {
      await sendSys(env, u.id, t(u.lang, 'expired_user', { id: ad.id, title: ad.title }), {}, '#cab');
      await send(env, u.id, t(u.lang, 'expired_ask'), { reply_markup: soldKeyboard(u.lang, ad.id) });
    }
  }

  await cronGuard(env);
  await cronReferral(env);
  await cronDonations(env);
  await cronWeekly(env);

  // Drafts abandoned for more than 2 days.
  await env.DB.prepare('DELETE FROM sessions WHERE updated_at < ?').bind(ts - 2 * DAY).run();
}
