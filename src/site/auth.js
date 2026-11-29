// "Log in with Telegram" for the website: verifies the login widget data and keeps a signed cookie.

import { now, DAY } from '../common.js';

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const COOKIE = 'vus_s';
const SESSION_DAYS = 30;

async function hmacHex(keyBytes, data) {
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(data)));
}

// https://core.telegram.org/widgets/login#checking-authorization
export async function verifyTelegramLogin(env, data) {
  if (!data || !data.hash || !data.id || !data.auth_date) return null;
  if (now() - Number(data.auth_date) > 600) return null; // login data is accepted for 10 minutes only
  const check = Object.keys(data).filter((k) => k !== 'hash' && data[k] != null).sort().map((k) => `${k}=${data[k]}`).join('\n');
  const secret = await crypto.subtle.digest('SHA-256', enc.encode(env.BOT_TOKEN));
  const calc = await hmacHex(secret, check);
  if (calc !== String(data.hash)) return null;
  return { id: Number(data.id), first_name: data.first_name || '', username: data.username || null, photo_url: data.photo_url || null };
}

// Telegram Mini App: the page opened inside Telegram gets signed "initData" (no login button needed).
// https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
export async function verifyWebAppData(env, initData) {
  if (!initData || typeof initData !== 'string') return null;
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return null;
  const pairs = [];
  for (const [k, v] of params) if (k !== 'hash') pairs.push(`${k}=${v}`);
  pairs.sort();
  const secret = await crypto.subtle.sign('HMAC',
    await crypto.subtle.importKey('raw', enc.encode('WebAppData'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']), enc.encode(env.BOT_TOKEN));
  const calc = await hmacHex(secret, pairs.join('\n'));
  if (calc !== hash) return null;
  if (now() - Number(params.get('auth_date') || 0) > DAY) return null;
  let user;
  try { user = JSON.parse(params.get('user') || 'null'); } catch (e) { return null; }
  if (!user || !user.id) return null;
  return { id: Number(user.id), first_name: user.first_name || '', username: user.username || null, photo_url: user.photo_url || null };
}

const sessionKey = (env) => enc.encode('vus-site-session:' + env.BOT_TOKEN);

// uid.ver.exp.sig — "ver" changes on "log out everywhere", which invalidates every old cookie at once.
// Owner and admins get 7 days, everybody else 30.
export async function makeSessionCookie(env, uid, ver = 0, staff = false) {
  const days = staff ? 7 : SESSION_DAYS;
  const exp = now() + days * DAY;
  const sig = await hmacHex(sessionKey(env), `${uid}.${ver}.${exp}`);
  return `${COOKIE}=${uid}.${ver}.${exp}.${sig}; Path=/; Max-Age=${days * DAY}; HttpOnly; Secure; SameSite=Lax`;
}

export const clearSessionCookie = () => `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;

export async function sessionUserId(env, request) {
  const raw = (request.headers.get('cookie') || '').split(/;\s*/).find((c) => c.startsWith(COOKIE + '='));
  if (!raw) return null;
  const [uid, ver, exp, sig] = raw.slice(COOKIE.length + 1).split('.');
  if (!uid || !ver || !exp || !sig || Number(exp) < now()) return null;
  const calc = await hmacHex(sessionKey(env), `${uid}.${ver}.${exp}`);
  return calc === sig ? { uid: Number(uid), ver: Number(ver) } : null;
}

// Short anonymous fingerprint of the visitor for rate limits (never stored in clear).
export async function visitorHash(env, request) {
  const ip = request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || 'x';
  return (await hmacHex(sessionKey(env), 'ip:' + ip)).slice(0, 16);
}
