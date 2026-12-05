// ВУС team: admin roles (trainee → moderator), city/country curators, the monthly promo post,
// votes in the admin channel and automatic removal of admins inactive for 30 days.

import {
  tg, esc, now, t, DAY, kyivDate, getUser, getSetting, setSetting, setSession, clearSession,
  isOwner, logAction, groupId, send, sendHtml, answer, removeButtons, userLabel, findUser,
} from './common.js';
import { addAdmin, removeAdmin } from './staff.js';

export const TRAINEE_DAYS = 30;   // перший місяць новий адмін працює стажером
export const WARN_DAYS = 25;      // попередження про неактивність
export const IDLE_DAYS = 30;      // після 30 днів без активності права знімаються

const MOD_RIGHTS = {
  can_manage_chat: true, can_delete_messages: true, can_restrict_members: true, can_pin_messages: true,
  can_invite_users: true, can_manage_topics: true,
};
const TRAINEE_RIGHTS = { can_manage_chat: true, can_delete_messages: true, can_invite_users: true };
const NO_RIGHTS = {
  is_anonymous: false, can_manage_chat: false, can_delete_messages: false, can_manage_video_chats: false,
  can_restrict_members: false, can_promote_members: false, can_change_info: false, can_invite_users: false,
  can_post_messages: false, can_edit_messages: false, can_pin_messages: false, can_manage_topics: false,
  can_post_stories: false, can_edit_stories: false, can_delete_stories: false,
};

export const teamRow = (env, uid) => env.DB.prepare('SELECT * FROM admins WHERE user_id = ?').bind(uid).first();
const roleOf = (row) => (row && row.role) || 'trainee';
const lastActive = (row) => row.last_active || row.added_at || now();
const daysSince = (ts) => Math.floor((now() - ts) / DAY);
const monthKey = (ts = now()) => { const k = kyivDate(ts); return `${k.getUTCFullYear()}-${String(k.getUTCMonth() + 1).padStart(2, '0')}`; };

export async function isTrainee(env, uid) {
  if (isOwner(env, uid)) return false;
  const row = await teamRow(env, uid);
  return !!row && roleOf(row) === 'trainee';
}

// The action a trainee may not take yet; returns the refusal text or null.
export async function traineeDeny(env, staff, what) {
  if (staff.isOwner || !(await isTrainee(env, staff.id))) return null;
  const msg = {
    ban: 'Стажер не може банити. Передайте скаргу модератору або власнику.',
    unban: 'Стажер не може знімати бан. Зверніться до модератора або власника.',
    delad: 'Стажер не може видаляти опубліковані оголошення. Передайте модератору або власнику.',
  };
  return msg[what] || 'Ця дія доступна після стажування.';
}

// Any logged action or group message keeps an admin active.
export async function touchAdmin(env, uid) {
  if (!uid) return;
  await env.DB.prepare('UPDATE admins SET last_active = ?, warned_at = NULL WHERE user_id = ?').bind(now(), uid).run();
}

function titleFor(row) {
  if (row.curator) return ('Куратор ' + row.curator).slice(0, 16);
  return roleOf(row) === 'trainee' ? 'Стажер ВУС' : 'Команда ВУС';
}

// Telegram rights + the title next to the name in the group. Works only for admins the bot appointed.
async function applyGroupRights(env, uid) {
  const gid = await groupId(env);
  const row = await teamRow(env, uid);
  if (!gid || !row) return { ok: false, description: 'група не прив’язана' };
  const r = await tg(env, 'promoteChatMember', { chat_id: gid, user_id: uid, ...(roleOf(row) === 'trainee' ? TRAINEE_RIGHTS : MOD_RIGHTS) });
  if (r.ok) {
    await env.DB.prepare('UPDATE admins SET by_bot = 1 WHERE user_id = ?').bind(uid).run();
    await tg(env, 'setChatAdministratorCustomTitle', { chat_id: gid, user_id: uid, custom_title: titleFor(row) });
  }
  return r;
}

// Appoints an admin through the bot (so the bot can later change or remove the rights).
export async function appoint(env, uid, byId) {
  await env.DB.prepare('DELETE FROM admin_out WHERE user_id = ?').bind(uid).run();
  await addAdmin(env, uid, byId);
  await env.DB.prepare("UPDATE admins SET role = 'trainee', added_at = ?1, last_active = ?1, warned_at = NULL WHERE user_id = ?2").bind(now(), uid).run();
  const r = await applyGroupRights(env, uid);
  return r.ok ? '' : ` (у групі не призначено: ${esc(r.description || '')}. Людина має бути учасником групи)`;
}

// Takes the person off the team in every chat. Returns the chats where the bot could not do it.
export async function dismiss(env, uid, byId, reason) {
  const failed = [];
  const chats = [[await groupId(env), 'група'], [env.CHANNEL_ID, 'канал'], [env.ADMIN_CHAT_ID, 'канал адмінів']];
  for (const [chatId, name] of chats) {
    if (!chatId) continue;
    const m = await tg(env, 'getChatMember', { chat_id: chatId, user_id: uid });
    if (!m.ok || m.result.status !== 'administrator') continue;
    const r = await tg(env, 'promoteChatMember', { chat_id: chatId, user_id: uid, ...NO_RIGHTS });
    if (!r.ok) failed.push(name);
  }
  await env.DB.prepare('INSERT INTO admin_out (user_id, at, reason) VALUES (?1, ?2, ?3) ON CONFLICT(user_id) DO UPDATE SET at = ?2, reason = ?3')
    .bind(uid, now(), reason).run();
  await removeAdmin(env, uid, byId);
  return failed;
}

// After 30 days without activity the bot removes the admin everywhere (the owner is never touched).
async function checkIdle(env) {
  const { results } = await env.DB.prepare('SELECT * FROM admins').all();
  for (const row of results) {
    if (isOwner(env, row.user_id)) continue;
    const u = await getUser(env, row.user_id);
    const lang = (u && u.lang) || 'ua';
    const idle = daysSince(lastActive(row));

    if (idle >= IDLE_DAYS) {
      const failed = await dismiss(env, row.user_id, 0, 'idle');
      await logAction(env, 0, 'admin_idle', row.user_id, `${idle} днів без активності`);
      await send(env, row.user_id, t(lang, 'team_idle_removed', { days: IDLE_DAYS }));
      if (env.OWNER_ID) {
        await sendHtml(env, env.OWNER_ID, `➖ Адміна ${userLabel(u, row.user_id)} знято: ${idle} днів без активності.` +
          (failed.length ? `\n\n⚠️ Не вдалося зняти права тут: ${failed.join(', ')}. Його призначали вручну, а не через бота, тому зніміть права самі.` : ''));
      }
      continue;
    }
    if (idle >= WARN_DAYS && !row.warned_at) {
      await env.DB.prepare('UPDATE admins SET warned_at = ? WHERE user_id = ?').bind(now(), row.user_id).run();
      await send(env, row.user_id, t(lang, 'team_idle_warn', { days: idle, left: IDLE_DAYS - idle }));
    }
  }
}

// A trainee becomes a moderator after the first month.
async function checkTrainees(env) {
  const { results } = await env.DB.prepare("SELECT * FROM admins WHERE COALESCE(role, 'trainee') = 'trainee' AND added_at <= ?")
    .bind(now() - TRAINEE_DAYS * DAY).all();
  for (const row of results) {
    if (isOwner(env, row.user_id)) continue;
    await setRole(env, row.user_id, 'mod', 0);
  }
}

export async function setRole(env, uid, role, byId) {
  await env.DB.prepare('UPDATE admins SET role = ? WHERE user_id = ?').bind(role, uid).run();
  const row = await teamRow(env, uid);
  if (row && row.by_bot) await applyGroupRights(env, uid);
  await logAction(env, byId, 'admin_role', uid, role === 'mod' ? 'модератор' : 'стажер');
  if (role === 'mod') {
    const u = await getUser(env, uid);
    await send(env, uid, t((u && u.lang) || 'ua', 'team_mod_up'));
  }
}

export async function cronTeam(env) {
  if (kyivDate().getUTCHours() !== 11) return;
  const day = monthKey() + '-' + kyivDate().getUTCDate();
  if ((await getSetting(env, 'team_day')) === day) return;
  await setSetting(env, 'team_day', day);
  await checkTrainees(env);
  await checkIdle(env);
}

// ───────────────────────────── owner: team list and commands ─────────────────────────────

export async function showTeam(env, owner) {
  const { results } = await env.DB.prepare('SELECT * FROM admins ORDER BY added_at').all();
  const mk = monthKey();
  let text = '👥 <b>Команда ВУС</b>\n\n';
  if (!results.length) text += 'Адмінів поки немає.\n';
  for (const row of results) {
    const u = await getUser(env, row.user_id);
    const promo = await env.DB.prepare("SELECT 1 AS x FROM promos WHERE user_id = ? AND month = ? AND status = 'posted'").bind(row.user_id, mk).first();
    text += `${userLabel(u, row.user_id)}\n` +
      `${roleOf(row) === 'trainee' ? '🎓 стажер' : '🛡 модератор'}` +
      (row.curator ? ` · 📍 куратор: ${esc(row.curator)}` : '') +
      ` · активність ${daysSince(lastActive(row))} дн. тому` +
      (row.by_bot ? '' : ' · ⚠️ призначений вручну') +
      (promo ? ' · пост у цьому місяці ✅' : '') + '\n\n';
  }
  text += '<b>Команди</b>\n' +
    '/makeadmin @нік — призначити (через бота, стажером)\n' +
    '/role @нік mod або trainee — змінити роль\n' +
    '/curator @нік Варшава — куратор міста чи країни (/curator @нік - прибрати)\n' +
    '/fire @нік — зняти з команди в усіх чатах\n' +
    '/vote Питання | варіант 1 | варіант 2 — голосування в каналі адмінів\n' +
    '/raffleperm @нік — дати або забрати право підтверджувати виграші розіграшу\n\n' +
    `Без активності ${IDLE_DAYS} днів бот знімає адміна сам (попередження на ${WARN_DAYS}-й день). ` +
    'Позначка «призначений вручну» означає, що права в Telegram давали ви, і бот не зможе їх зняти. Щоб це виправити, зніміть людину вручну й призначте знову через /makeadmin.';
  return sendHtml(env, owner.id, text);
}

export async function onTeamCommand(env, owner, cmd, args) {
  if (cmd === 'team') return showTeam(env, owner);

  if (cmd === 'vote') {
    const parts = String(args || '').split('|').map((s) => s.trim()).filter(Boolean);
    if (parts.length < 3) return send(env, owner.id, 'Формат: /vote Питання | варіант 1 | варіант 2 (до 10 варіантів)');
    const [question, ...options] = parts;
    const r = await tg(env, 'sendPoll', {
      chat_id: env.ADMIN_CHAT_ID, question: ('🗳 ' + question).slice(0, 300),
      options: options.slice(0, 10).map((o) => ({ text: o.slice(0, 100) })), is_anonymous: true,
    });
    if (r.ok) await logAction(env, owner.id, 'vote', null, question.slice(0, 80));
    return send(env, owner.id, r.ok ? '🗳 Голосування опубліковано в каналі адмінів.' : `Не вдалося: ${r.description}`);
  }

  const [ref, ...rest] = String(args || '').split(/\s+/);
  if (!ref) {
    const help = { makeadmin: '/makeadmin @нік', fire: '/fire @нік', role: '/role @нік mod', curator: '/curator @нік Варшава' };
    return send(env, owner.id, `Формат: ${help[cmd]}`);
  }
  const u = await findUser(env, ref);
  if (!u || u.unknown) return send(env, owner.id, 'Користувача не знайдено. Людина має хоч раз написати боту.');
  if (isOwner(env, u.id)) return send(env, owner.id, 'Це власник.');
  const row = await teamRow(env, u.id);
  const name = userLabel(u, u.id);

  if (cmd === 'makeadmin') {
    if (row) return sendHtml(env, owner.id, `${name} вже в команді.`);
    const note = await appoint(env, u.id, owner.id);
    return sendHtml(env, owner.id, `✅ ${name} призначено стажером${note}.`);
  }
  if (!row) return sendHtml(env, owner.id, `${name} не в команді.`);

  if (cmd === 'fire') {
    const failed = await dismiss(env, u.id, owner.id, 'owner');
    return sendHtml(env, owner.id, `➖ ${name} знято з команди.` + (failed.length ? `\n⚠️ Не вдалося зняти права тут: ${failed.join(', ')}. Зніміть вручну.` : ''));
  }
  if (cmd === 'role') {
    const role = (rest[0] || '').toLowerCase();
    if (!['mod', 'trainee'].includes(role)) return send(env, owner.id, 'Формат: /role @нік mod або /role @нік trainee');
    await setRole(env, u.id, role, owner.id);
    return sendHtml(env, owner.id, `✅ ${name}: ${role === 'mod' ? 'модератор' : 'стажер'}.`);
  }
  if (cmd === 'curator') {
    const place = rest.join(' ').trim();
    if (!place) return send(env, owner.id, 'Формат: /curator @нік Варшава (або /curator @нік - щоб прибрати)');
    const value = place === '-' ? null : place.slice(0, 40);
    await env.DB.prepare('UPDATE admins SET curator = ? WHERE user_id = ?').bind(value, u.id).run();
    if (row.by_bot) await applyGroupRights(env, u.id);
    await logAction(env, owner.id, 'curator', u.id, value || 'прибрано');
    if (value) await send(env, u.id, t(u.lang || 'ua', 'team_curator', { place: value }));
    return sendHtml(env, owner.id, value ? `📍 ${name} тепер куратор: ${esc(value)}.` : `${name} більше не куратор.`);
  }
  return false;
}

// Public list of curators for the website (only people with a public @username are shown).
export async function curators(env) {
  const { results } = await env.DB.prepare(
    "SELECT a.curator, u.username, u.first_name FROM admins a JOIN users u ON u.id = a.user_id WHERE a.curator IS NOT NULL AND a.curator != ''"
  ).all();
  return results.filter((r) => r.username).map((r) => ({ place: r.curator, username: r.username }));
}

// ───────────────────────────── monthly promo post ─────────────────────────────

const PROMO_MAX = 800;

export async function startPromo(env, user) {
  const L = user.lang || 'ua';
  if (await isTrainee(env, user.id)) return send(env, user.id, t(L, 'promo_trainee', { days: TRAINEE_DAYS }));
  const mk = monthKey();
  const used = await env.DB.prepare("SELECT status FROM promos WHERE user_id = ? AND month = ? AND status IN ('pending','posted') LIMIT 1")
    .bind(user.id, mk).first();
  if (used) return send(env, user.id, t(L, used.status === 'pending' ? 'promo_pending' : 'promo_used'));
  await setSession(env, user.id, 'adm:promo', {});
  return send(env, user.id, t(L, 'promo_ask', { n: PROMO_MAX }), { reply_markup: { inline_keyboard: [[{ text: t(L, 'cancel'), callback_data: 'nav:cancel' }]] } });
}

export async function onPromoInput(env, user, msg) {
  const L = user.lang || 'ua';
  const text = (msg.text || msg.caption || '').trim();
  const photo = msg.photo && msg.photo.length ? msg.photo[msg.photo.length - 1].file_id : null;
  if (!text) return send(env, user.id, t(L, 'promo_need_text'));
  if (text.length > PROMO_MAX) return send(env, user.id, t(L, 'err_long', { n: PROMO_MAX }));
  await clearSession(env, user.id);
  const res = await env.DB.prepare("INSERT INTO promos (user_id, text, photo, status, month, created_at) VALUES (?, ?, ?, 'pending', ?, ?)")
    .bind(user.id, text, photo, monthKey(), now()).run();
  const id = res.meta.last_row_id;
  const card = `🤝 <b>Пост адміна про свій проєкт #${id}</b>\nВід: ${userLabel(user, user.id)}\n\n${esc(text)}`;
  const kb = { inline_keyboard: [[{ text: '✅ Опублікувати', callback_data: `prm:ok:${id}` }, { text: '❌ Відхилити', callback_data: `prm:no:${id}` }]] };
  if (env.OWNER_ID) {
    if (photo) await tg(env, 'sendPhoto', { chat_id: env.OWNER_ID, photo, caption: card.slice(0, 1024), parse_mode: 'HTML', reply_markup: kb });
    else await sendHtml(env, env.OWNER_ID, card, { reply_markup: kb, disable_web_page_preview: true });
  }
  return send(env, user.id, t(L, 'promo_sent'));
}

const promoPost = (text, author) =>
  `🤝 <b>Проєкт від команди ВУС</b>\n\n${esc(text)}\n\n<i>Автор: ${author.username ? '@' + esc(author.username) : esc(author.first_name || 'адмін ВУС')}, адмін ВУС</i>`;

export async function onPromoButton(env, owner, cq, parts) {
  if (!owner.isOwner) return answer(env, cq, 'Рішення ухвалює лише власник', true);
  const [, action, idStr] = parts;
  const p = await env.DB.prepare('SELECT * FROM promos WHERE id = ?').bind(Number(idStr)).first();
  if (!p || p.status !== 'pending') { await removeButtons(env, cq.message); return answer(env, cq, 'Вже вирішено'); }
  const author = await getUser(env, p.user_id);
  const L = (author && author.lang) || 'ua';
  await removeButtons(env, cq.message);
  if (action === 'no') {
    await env.DB.prepare("UPDATE promos SET status = 'rejected', decided_at = ? WHERE id = ?").bind(now(), p.id).run();
    await send(env, p.user_id, t(L, 'promo_rejected'));
    await logAction(env, owner.id, 'promo_no', p.user_id, `#${p.id}`);
    return answer(env, cq, 'Відхилено');
  }
  const body = promoPost(p.text, author || {});
  const r = p.photo
    ? await tg(env, 'sendPhoto', { chat_id: env.CHANNEL_ID, photo: p.photo, caption: body.slice(0, 1024), parse_mode: 'HTML' })
    : await tg(env, 'sendMessage', { chat_id: env.CHANNEL_ID, text: body, parse_mode: 'HTML', disable_web_page_preview: true });
  if (!r.ok) return answer(env, cq, `Не вдалося: ${r.description}`, true);
  await env.DB.prepare("UPDATE promos SET status = 'posted', decided_at = ?, msg_id = ? WHERE id = ?").bind(now(), r.result.message_id, p.id).run();
  await logAction(env, owner.id, 'promo_ok', p.user_id, `#${p.id}`);
  await send(env, p.user_id, t(L, 'promo_posted'));
  return answer(env, cq, 'Опубліковано');
}

// Badge data for ads: author id → '' (team) or curator place. The owner counts as the team.
export async function teamBadges(env) {
  const { results } = await env.DB.prepare('SELECT user_id, curator FROM admins').all();
  const map = new Map(results.map((r) => [String(r.user_id), r.curator || '']));
  if (env.OWNER_ID) map.set(String(env.OWNER_ID), '');
  return map;
}

