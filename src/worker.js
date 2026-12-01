// PLATEAU立体ナビ 試作 API（Cloudflare Workers）
// GET /api/route?from=lng,lat&to=lng,lat  経路（OSRM）+ ルート沿いの信号（OSM）
// GET /api/parking?lng=..&lat=..          目的地周辺の駐車場（OSM）
// GET /api/config                         フロント用設定
// それ以外は public/ の静的ファイル（Workers Static Assets）
import { buildRoute, parkingNear, parseLL } from './core.js';

const DEFAULTS = {
  OSRM_URL: 'https://router.project-osrm.org',
  OVERPASS_URL: 'https://overpass-api.de/api/interpreter',
  HEIGHT_OFFSET: '74',
};
const TILESETS = [{
  name: '新宿区 LOD2（2023）',
  url: 'https://assets.cms.plateau.reearth.io/assets/f0/840fc4-114c-41e4-9a65-67768efd3629/13104_shinjuku-ku_pref_2023_citygml_2_op_bldg_3dtiles_13104_shinjuku-ku_lod2_no_texture/tileset.json',
}];

const json = (body, status = 200, extra = {}) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'X-Content-Type-Options': 'nosniff', ...extra },
});

// Cache API で10分キャッシュ（同じ経路を何度も上流に投げない）
async function cached(ctx, request, ttl, fn) {
  const cache = caches.default, key = new Request(request.url, { method: 'GET' });
  const hit = await cache.match(key);
  if (hit) return hit;
  const res = json(await fn(), 200, { 'Cache-Control': `public, max-age=${ttl}` });
  ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

export default {
  async fetch(request, rawEnv, ctx) {
    const env = { ...DEFAULTS, ...rawEnv };
    env.OSRM_URL = String(env.OSRM_URL).replace(/\/$/, '');
    const u = new URL(request.url);
    if (!u.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    if (request.method !== 'GET') return json({ error: 'GET のみ対応' }, 405);
    try {
      switch (u.pathname) {
        case '/api/health': return json({ ok: true });
        case '/api/config': return json({
          tilesets: TILESETS, heightOffset: Number(env.HEIGHT_OFFSET),
          start: [139.6917, 35.6896], goal: [139.7046, 35.6905],
        });
        case '/api/route': {
          const from = parseLL(u.searchParams.get('from')), to = parseLL(u.searchParams.get('to'));
          if (!from || !to) return json({ error: 'from / to は 経度,緯度（日本国内）で指定してください' }, 400);
          return cached(ctx, request, 600, () => buildRoute(env, from, to));
        }
        case '/api/parking': {
          const p = parseLL(`${u.searchParams.get('lng')},${u.searchParams.get('lat')}`);
          if (!p) return json({ error: 'lng / lat を指定してください' }, 400);
          return cached(ctx, request, 600, () => parkingNear(env, ...p));
        }
        default: return json({ error: 'not found' }, 404);
      }
    } catch (err) {
      return json({ error: '上流サービスに接続できませんでした: ' + err.message }, 502);
    }
  },
};
