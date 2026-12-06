// Web Push for the installed app (PWA): VAPID keys made by the site itself, payload encryption by RFC 8291 (aes128gcm).
// sendPush() returns how many devices got the notification; 0 means "tell them in the bot instead".

import { now, getSetting } from '../common.js';

const enc = new TextEncoder();
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => { s = String(s).replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); };
const cat = (...parts) => { const n = parts.reduce((a, p) => a + p.length, 0), out = new Uint8Array(n); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };

let ready = false;
async function schema(env) {
  if (ready) return;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS push_subs (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, endpoint TEXT NOT NULL UNIQUE,
      p256dh TEXT NOT NULL, auth TEXT NOT NULL, ua TEXT, created_at INTEGER NOT NULL, last_ok INTEGER, fails INTEGER NOT NULL DEFAULT 0)`),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_push_user ON push_subs(user_id)'),
  ]);
  ready = true;
}

// ── VAPID keys: created once and kept in settings ──
let vapidCache = null;
export async function vapid(env) {
  if (vapidCache) return vapidCache;
  let v = await getSetting(env, 'push_vapid');
  if (v) { try { v = JSON.parse(v); } catch (e) { v = null; } }
  if (!v || !v.pub || !v.jwk) {
    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const mine = { pub: b64u(await crypto.subtle.exportKey('raw', kp.publicKey)), jwk: await crypto.subtle.exportKey('jwk', kp.privateKey) };
    // if two requests race, the first stored key wins for everybody
    await env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING').bind('push_vapid', JSON.stringify(mine)).run();
    v = JSON.parse(await getSetting(env, 'push_vapid'));
  }
  const key = await crypto.subtle.importKey('jwk', v.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  vapidCache = { pub: v.pub, key };
  return vapidCache;
}

async function vapidHeader(env, endpoint) {
  const v = await vapid(env);
  const aud = new URL(endpoint).origin;
  const head = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const body = b64u(enc.encode(JSON.stringify({ aud, exp: now() + 12 * 3600, sub: env.SITE_URL || 'https://ogoloshennya.qr-tools.net' })));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, v.key, enc.encode(head + '.' + body));
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${v.pub}`;
}

async function hkdf(salt, ikm, info, len) {
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, len * 8));
}

// RFC 8291: encrypt the message for one browser subscription.
export async function encryptPayload(p256dh, authSecret, text) {
  const uaPub = unb64u(p256dh), auth = unb64u(authSecret);
  const eph = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', eph.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, eph.privateKey, 256));
  const ikm = await hkdf(auth, shared, cat(enc.encode('WebPush: info\0'), uaPub, asPub), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, cat(enc.encode(text), new Uint8Array([2]))));
  const rs = new Uint8Array([0, 0, 16, 0]); // record size 4096
  return cat(salt, rs, new Uint8Array([asPub.length]), asPub, ct);
}

export async function pushCount(env, uid) {
  await schema(env);
  const r = await env.DB.prepare('SELECT COUNT(*) AS n FROM push_subs WHERE user_id = ? AND fails < 3').bind(uid).first();
  return r ? r.n : 0;
}

// msg: { title, body, url, tag }. Never throws.
export async function sendPush(env, uid, msg) {
  try {
    if (!uid || Number(uid) < 0) return 0;
    await schema(env);
    const { results } = await env.DB.prepare('SELECT * FROM push_subs WHERE user_id = ? AND fails < 3').bind(uid).all();
    if (!results.length) return 0;
    const payload = JSON.stringify({
      title: String(msg.title || 'ВУС').slice(0, 80), body: String(msg.body || '').replace(/<[^>]+>/g, '').slice(0, 240),
      url: msg.url || '/', tag: msg.tag || null,
    });
    let ok = 0;
    for (const s of results) {
      try {
        const body = await encryptPayload(s.p256dh, s.auth, payload);
        const r = await fetch(s.endpoint, {
          method: 'POST',
          headers: { Authorization: await vapidHeader(env, s.endpoint), TTL: '86400', 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', Urgency: 'high' },
          body,
        });
        if (r.status === 404 || r.status === 410) { await env.DB.prepare('DELETE FROM push_subs WHERE id = ?').bind(s.id).run(); continue; }
        if (r.status >= 200 && r.status < 300) { ok++; await env.DB.prepare('UPDATE push_subs SET last_ok = ?, fails = 0 WHERE id = ?').bind(now(), s.id).run(); }
        else await env.DB.prepare('UPDATE push_subs SET fails = fails + 1 WHERE id = ?').bind(s.id).run();
      } catch (e) {
        console.log('push', e.message);
        await env.DB.prepare('UPDATE push_subs SET fails = fails + 1 WHERE id = ?').bind(s.id).run();
      }
    }
    return ok;
  } catch (e) { console.log('sendPush', e.message); return 0; }
}

// Turn a bot notification into a push: title ВУС, the text, and where a tap leads.
export function linkUrl(link) {
  if (!link) return '/chats?c=sys';
  if (link === '#cab') return '/?cab=1';
  if (link === '#killall') return '/chats?c=sys';
  return link;
}

export async function handlePush(env, request, path, u, json, fail, body) {
  await schema(env);
  if (path === '/api/push/key') return json({ ok: true, key: (await vapid(env)).pub });
  if (path === '/api/push/sub' && request.method === 'POST') {
    const b = await body();
    const s = b.sub || {};
    const endpoint = String(s.endpoint || '');
    if (!/^https:\/\//.test(endpoint) || endpoint.length > 1000) return fail('bad_sub');
    if (b.on === false) {
      await env.DB.prepare('DELETE FROM push_subs WHERE endpoint = ? AND user_id = ?').bind(endpoint, u.id).run();
      return json({ ok: true, on: false });
    }
    const keys = s.keys || {};
    if (!keys.p256dh || !keys.auth || keys.p256dh.length > 200 || keys.auth.length > 100) return fail('bad_sub');
    await env.DB.prepare(`INSERT INTO push_subs (user_id, endpoint, p256dh, auth, ua, created_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, fails = 0`)
      .bind(u.id, endpoint, keys.p256dh, keys.auth, String(request.headers.get('user-agent') || '').slice(0, 160), now()).run();
    // the very first push confirms it works
    if (b.hello) await sendPush(env, u.id, { title: 'ВУС', body: b.hello, url: '/', tag: 'hello' });
    return json({ ok: true, on: true });
  }
  return fail('not_found', 404);
}

export async function deletePushOf(env, uid) {
  await schema(env);
  await env.DB.prepare('DELETE FROM push_subs WHERE user_id = ?').bind(uid).run();
}
