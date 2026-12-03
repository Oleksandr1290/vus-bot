// "Log in through the bot": the website asks for a one-time code, the person confirms it in the bot,
// the website (which keeps asking) receives the session. Works on any phone, no Telegram pop-up window.

import { now, t, send, answer, tg } from './common.js';

export const LOGIN_TTL = 10 * 60; // a code lives 10 minutes

export async function onWebLoginStart(env, user, token) {
  const L = user.lang || 'ua';
  const row = /^[0-9a-f]{32}$/.test(token) ? await env.DB.prepare('SELECT * FROM web_logins WHERE token = ?').bind(token).first() : null;
  if (!row || row.status !== 'new' || now() - row.created_at > LOGIN_TTL) return send(env, user.id, t(L, 'wl_expired'));
  if (user.banned) return send(env, user.id, t(L, 'wl_banned'));
  return send(env, user.id, t(L, 'wl_ask', { where: [row.ua, row.country].filter(Boolean).join(' · ') || '—' }), {
    reply_markup: { inline_keyboard: [
      [{ text: t(L, 'wl_yes'), callback_data: `wl:ok:${token}` }],
      [{ text: t(L, 'wl_no'), callback_data: `wl:no:${token}` }],
    ] },
  });
}

export async function onWebLoginButton(env, user, cq, parts) {
  const L = user.lang || 'ua';
  const [, action, token] = parts;
  const row = await env.DB.prepare('SELECT * FROM web_logins WHERE token = ?').bind(token || '').first();
  const done = (text) => tg(env, 'editMessageText', { chat_id: cq.message.chat.id, message_id: cq.message.message_id, text });
  if (!row || row.status !== 'new' || now() - row.created_at > LOGIN_TTL) { await done(t(L, 'wl_expired')); return answer(env, cq); }
  if (action === 'no') {
    await env.DB.prepare("UPDATE web_logins SET status = 'denied' WHERE token = ?").bind(token).run();
    await done(t(L, 'wl_denied'));
    return answer(env, cq);
  }
  if (user.banned) { await done(t(L, 'wl_banned')); return answer(env, cq); }
  // Only a code still waiting can be confirmed, and only once.
  const r = await env.DB.prepare("UPDATE web_logins SET status = 'confirmed', user_id = ? WHERE token = ? AND status = 'new'").bind(user.id, token).run();
  await done(r.meta && r.meta.changes ? t(L, 'wl_done') : t(L, 'wl_expired'));
  return answer(env, cq);
}
