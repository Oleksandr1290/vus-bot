// 🎬 Content plan for videos: owner-only tab in the site admin panel.
// Scripts are uploaded as a JSON file (they never live in the public GitHub repo) and kept in D1.
//
// File format: { "videos": [ {
//   "date": "2026-12-07", "n": 1, "title": "…", "format": "…", "plot": "…", "feature": "…",
//   "scenes": [ { "n": 0, "voice": "…", "image": "…", "animation": "…" }, … ],
//   "seo": { "youtube": { "title", "description", "hashtags", "tags" }, "tiktok": { "description", "hashtags" },
//            "instagram": { "caption", "hashtags" }, "facebook": { "text", "hashtags" } }
// } ] }
// A plan-only entry (no scenes) shows the topic in the calendar; a later upload with scenes fills it in.

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

let ready = false;
async function ensure(env) {
  if (ready) return;
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS content_plan (day TEXT PRIMARY KEY, n INTEGER, title TEXT NOT NULL, format TEXT,
    plot TEXT, feature TEXT, script TEXT, done INTEGER NOT NULL DEFAULT 0, done_at INTEGER, updated_at INTEGER NOT NULL)`).run();
  ready = true;
}

function cleanScenes(list) {
  if (!Array.isArray(list)) return null;
  const out = list.slice(0, 12).map((s, i) => ({
    n: Number.isFinite(Number(s && s.n)) ? Number(s.n) : i,
    voice: str(s && s.voice, 600), image: str(s && s.image, 3000), animation: str(s && s.animation, 3000),
  })).filter((s) => s.voice || s.image || s.animation);
  return out.length ? out : null;
}

function cleanSeo(seo) {
  if (!seo || typeof seo !== 'object') return null;
  const pick = (o, keys) => { const r = {}; for (const k of keys) { const v = str(o && o[k], 6000); if (v) r[k] = v; } return Object.keys(r).length ? r : null; };
  const out = {
    youtube: pick(seo.youtube, ['title', 'description', 'hashtags', 'tags']),
    tiktok: pick(seo.tiktok, ['description', 'hashtags']),
    instagram: pick(seo.instagram, ['caption', 'hashtags']),
    facebook: pick(seo.facebook, ['text', 'hashtags']),
  };
  for (const k of Object.keys(out)) if (!out[k]) delete out[k];
  return Object.keys(out).length ? out : null;
}

export async function contentImport(env, body) {
  await ensure(env);
  const list = body && Array.isArray(body.videos) ? body.videos : null;
  if (!list || !list.length) return { ok: false, msg: 'У файлі немає відео. Перевірте, що це файл контент-плану від Claude.' };
  if (list.length > 200) return { ok: false, msg: 'Забагато відео в одному файлі (максимум 200).' };
  let plans = 0, scripts = 0;
  const bad = [];
  for (const v of list) {
    const day = str(v && v.date, 10);
    const title = str(v && v.title, 200);
    if (!DAY_RE.test(day) || !title) { bad.push(day || '?'); continue; }
    const scenes = cleanScenes(v.scenes);
    const seo = cleanSeo(v.seo);
    const script = scenes ? JSON.stringify({ scenes, seo }) : null;
    const old = await env.DB.prepare('SELECT script FROM content_plan WHERE day = ?').bind(day).first();
    await env.DB.prepare(`INSERT INTO content_plan (day, n, title, format, plot, feature, script, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(day) DO UPDATE SET n = excluded.n, title = excluded.title, format = excluded.format, plot = excluded.plot,
      feature = excluded.feature, script = COALESCE(excluded.script, content_plan.script), updated_at = excluded.updated_at`)
      .bind(day, Number.isFinite(Number(v.n)) && v.n !== null && v.n !== '' ? Number(v.n) : null, title, str(v.format, 80), str(v.plot, 600), str(v.feature, 300), script, Math.floor(Date.now() / 1000)).run();
    if (script) scripts++; else if (!old) plans++;
  }
  const parts = [];
  if (scripts) parts.push(`сценаріїв ${scripts}`);
  if (plans) parts.push(`нових тем ${plans}`);
  if (bad.length) parts.push(`пропущено з помилкою ${bad.length}`);
  return { ok: scripts + plans > 0 || !bad.length, msg: parts.length ? 'Завантажено: ' + parts.join(', ') : 'Теми оновлено' };
}

export async function contentList(env) {
  await ensure(env);
  const { results } = await env.DB.prepare('SELECT day, n, title, format, done, script IS NOT NULL AS has FROM content_plan ORDER BY day').all();
  return results.map((r) => ({ day: r.day, n: r.n, title: r.title, format: r.format, done: !!r.done, has: !!r.has }));
}

export async function contentDay(env, day) {
  await ensure(env);
  if (!DAY_RE.test(day || '')) return null;
  const r = await env.DB.prepare('SELECT * FROM content_plan WHERE day = ?').bind(day).first();
  if (!r) return null;
  let script = null;
  try { script = r.script ? JSON.parse(r.script) : null; } catch (e) { script = null; }
  return { day: r.day, n: r.n, title: r.title, format: r.format, plot: r.plot, feature: r.feature, done: !!r.done, script };
}

export async function contentDone(env, day, done) {
  await ensure(env);
  const r = await env.DB.prepare('UPDATE content_plan SET done = ?, done_at = ? WHERE day = ?').bind(done ? 1 : 0, done ? Math.floor(Date.now() / 1000) : null, day).run();
  return r.meta && r.meta.changes ? { ok: true, msg: done ? '✅ Відео позначено як зроблене' : 'Позначку знято' } : { ok: false, msg: 'День не знайдено' };
}
