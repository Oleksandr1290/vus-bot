// 🎄 New Year decoration of the website: background + snow, garland, tree of lights, snow on the ads.
// Settings live in the `settings` table (key cfg_newyear) and are changed in the site admin panel.

import { getSetting, setSetting } from '../common.js';

const KEY = 'cfg_newyear';
export const NY_BGS = ['frost', 'night', 'warm', 'none'];
export const NY_DECOS = ['snow', 'garland', 'tree', 'caps', 'hat'];
export const NY_DEFAULT = { mode: 'auto', bg: 'night', snow: true, garland: true, tree: true, caps: true, hat: true };

export async function nyGet(env) {
  let s = {};
  try { s = JSON.parse((await getSetting(env, KEY)) || '{}') || {}; } catch (e) { s = {}; }
  const out = { ...NY_DEFAULT };
  if (['auto', 'on', 'off'].includes(s.mode)) out.mode = s.mode;
  if (NY_BGS.includes(s.bg)) out.bg = s.bg;
  for (const k of NY_DECOS) if (typeof s[k] === 'boolean') out[k] = s[k];
  return out;
}

export async function nySet(env, patch) {
  const cur = await nyGet(env);
  if (['auto', 'on', 'off'].includes(patch.mode)) cur.mode = patch.mode;
  if (NY_BGS.includes(patch.bg)) cur.bg = patch.bg;
  for (const k of NY_DECOS) if (typeof patch[k] === 'boolean') cur[k] = patch[k];
  await setSetting(env, KEY, JSON.stringify(cur));
  return cur;
}

// Season by Kyiv time: from 1 December to 14 January inclusive.
export function nySeason(ts = Date.now()) {
  const kyiv = new Date(ts + 2 * 3600 * 1000); // UTC+2 is close enough for a date window
  const m = kyiv.getUTCMonth(), d = kyiv.getUTCDate();
  return m === 11 || (m === 0 && d <= 14);
}

export function nyActive(s, ts = Date.now()) {
  if (s.mode === 'on') return true;
  if (s.mode === 'off') return false;
  return nySeason(ts);
}

// Adds the decoration to a finished page: body classes, stylesheet and script.
export function nyInject(page, s, version) {
  const cls = ['ny-on'];
  if (s.bg !== 'none') cls.push('ny-' + s.bg);
  for (const k of NY_DECOS) if (s[k]) cls.push('ny-d-' + k);
  return page
    .replace('</head>', `<link rel="stylesheet" href="/assets/ny.css?v=${version}">\n</head>`)
    .replace(/<body([^>]*)>/, (all, attrs) => (/class="/.test(attrs)
      ? `<body${attrs.replace(/class="/, `class="${cls.join(' ')} `)}>`
      : `<body${attrs} class="${cls.join(' ')}">`))
    .replace('</body>', `<script src="/assets/ny.js?v=${version}" defer></script>\n</body>`);
}
