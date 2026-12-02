// Map points for ads, only with the author's consent: the city centre or an address / meeting place.
// Geocoding by OpenStreetMap Nominatim (free, 1 request per second, results cached).

import { now } from './common.js';
import { countryByName, cityLatin } from './site/data.js';

export const MAP_MODES = ['city', 'exact'];

export async function geocode(env, q) {
  const key = String(q || '').trim().toLowerCase().slice(0, 200);
  if (!key) return null;
  const hit = await env.DB.prepare('SELECT lat, lon FROM geo_cache WHERE q = ?').bind(key).first();
  if (hit) return hit.lat == null ? null : { lat: hit.lat, lon: hit.lon };
  let out = null;
  try {
    const url = 'https://nominatim.openstreetmap.org/search?format=json&limit=1&q=' + encodeURIComponent(q);
    const r = await fetch(url, { headers: { 'User-Agent': `VUS-ads/1.0 (${env.SITE_URL || 'https://t.me/' + (env.BOT_USERNAME || '')})`, 'Accept-Language': 'uk,en' } });
    const j = await r.json();
    if (Array.isArray(j) && j[0]) out = { lat: Math.round(Number(j[0].lat) * 1e5) / 1e5, lon: Math.round(Number(j[0].lon) * 1e5) / 1e5 };
  } catch (e) { return null; } // network trouble: try again next time, don't cache
  await env.DB.prepare('INSERT INTO geo_cache (q, lat, lon, at) VALUES (?, ?, ?, ?) ON CONFLICT(q) DO NOTHING')
    .bind(key, out ? out.lat : null, out ? out.lon : null, now()).run();
  return out;
}

// Works out the point for an ad. Exact address not found → falls back to the city (told to the author).
export async function placeAd(env, adId, { country, city, mode, addr }) {
  if (!MAP_MODES.includes(mode)) return { mode: null };
  const c = countryByName(country);
  const where = `${cityLatin(country, city)}, ${c ? c.en : country}`;
  let p = null; let used = mode; let fellBack = false;
  if (mode === 'exact' && addr) p = await geocode(env, `${addr}, ${where}`);
  if (!p) { if (mode === 'exact') fellBack = true; used = 'city'; p = await geocode(env, where); }
  if (!p) { await env.DB.prepare('UPDATE ads SET map_mode = NULL WHERE id = ?').bind(adId).run(); return { mode: null, fellBack }; }
  await env.DB.prepare('UPDATE ads SET map_mode = ?, map_addr = ?, lat = ?, lon = ? WHERE id = ?')
    .bind(used, used === 'exact' ? String(addr).slice(0, 120) : null, p.lat, p.lon, adId).run();
  return { mode: used, fellBack };
}
