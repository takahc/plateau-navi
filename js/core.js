// 経路・信号・駐車場の処理（ブラウザから直接 OSRM / Overpass に問い合わせる）
/* ---------- 幾何 ---------- */
const R = 6371008.8, rad = d => d * Math.PI / 180;
export function dist([x1, y1], [x2, y2]) {
  const dx = rad(x2 - x1) * Math.cos(rad((y1 + y2) / 2)), dy = rad(y2 - y1);
  return Math.hypot(dx, dy) * R;
}
// 点をポリラインに投影し、{d: 線からの距離, s: 始点からの距離} を返す
export function project(pt, coords, cum) {
  let best = { d: Infinity, s: 0 };
  const k = Math.cos(rad(pt[1])) * R * Math.PI / 180, m = R * Math.PI / 180;
  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1], b = coords[i];
    const ax = (a[0] - pt[0]) * k, ay = (a[1] - pt[1]) * m, bx = (b[0] - pt[0]) * k, by = (b[1] - pt[1]) * m;
    const vx = bx - ax, vy = by - ay, L2 = vx * vx + vy * vy || 1;
    const t = Math.max(0, Math.min(1, -(ax * vx + ay * vy) / L2));
    const d = Math.hypot(ax + vx * t, ay + vy * t);
    if (d < best.d) best = { d, s: cum[i - 1] + (cum[i] - cum[i - 1]) * t };
  }
  return best;
}
export const parseLL = s => {
  const v = String(s || '').split(',').map(Number);
  if (v.length !== 2 || !v.every(Number.isFinite)) return null;
  const [lng, lat] = v;
  return lng > 122 && lng < 154 && lat > 20 && lat < 46 ? [+lng.toFixed(6), +lat.toFixed(6)] : null; // 日本国内のみ
};

/* ---------- 上流 ---------- */
export async function getJSON(url, init = {}) {
  const r = await fetch(url, { ...init, headers: { ...(init.headers || {}) }, signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`${new URL(url).host} ${r.status}`);
  return r.json();
}
// 本家が混んでいるときはミラーに切り替える
const MIRRORS = ['https://overpass.kumi.systems/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];
async function overpass(env, q) {
  let last;
  for (const url of [env.OVERPASS_URL, ...MIRRORS]) {
    try { return await getJSON(url, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }); }
    catch (err) { last = err; }
  }
  throw last;
}

const modT = m => !m ? 'S' : m.includes('uturn') ? 'U' : m.includes('left') ? 'L' : m.includes('right') ? 'R' : 'S';
function laneGlyph(ind) {
  const has = k => ind.some(i => i.includes(k)), s = ind.includes('straight') || ind.includes('none');
  const l = has('left'), r = has('right');
  return l && s ? 'SL' : r && s ? 'SR' : l ? 'L' : r ? 'R' : 'S';
}

export async function buildRoute(env, from, to) {
  const j = await getJSON(`${env.OSRM_URL}/route/v1/driving/${from.join(',')};${to.join(',')}?overview=full&geometries=geojson&steps=true`);
  if (j.code !== 'Ok' || !j.routes?.length) throw new Error('経路が見つかりません: ' + j.code);
  const rt = j.routes[0], coords = rt.geometry.coordinates, cum = [0];
  for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + dist(coords[i - 1], coords[i]));
  const maneuvers = []; let acc = 0;
  rt.legs[0].steps.forEach((st, k) => {
    const m = st.maneuver;
    if (k > 0) {
      const it = st.intersections?.[0];
      maneuvers.push({
        s: +project(m.location, coords, cum).s.toFixed(1) || acc,
        type: m.type, modifier: m.modifier || null,
        t: m.type === 'arrive' ? 'G' : modT(m.modifier),
        name: st.name || st.ref || '',
        lanes: it?.lanes ? it.lanes.map(l => ({ t: laneGlyph(l.indications), ok: l.valid })) : null,
      });
    }
    acc += st.distance;
  });
  const length = cum[cum.length - 1];
  return { coords, length, duration: rt.duration, maneuvers, ...(await signalsAlong(env, coords, cum)) };
}

// ルート沿いの信号（位置はOSMの実データ、サイクルは模擬）
async function signalsAlong(env, coords, cum) {
  let w = 180, s = 90, e = -180, n = -90;
  for (const [x, y] of coords) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
  const pad = 0.0005;
  let nodes = [];
  try {
    const j = await overpass(env, `[out:json][timeout:20];node["highway"="traffic_signals"](${s - pad},${w - pad},${n + pad},${e + pad});out;`);
    nodes = j.elements || [];
  } catch (err) { console.warn('overpass signals:', err.message); return { signals: [], signalsOk: false }; }
  const hitsOnRoute = nodes.map(nd => ({ id: nd.id, lng: nd.lon, lat: nd.lat, ...project([nd.lon, nd.lat], coords, cum) }))
    .filter(h => h.d < 20 && h.s > 5).sort((a, b) => a.s - b.s);
  const out = [];
  for (const h of hitsOnRoute) {           // 25m以内は同じ交差点としてまとめる
    if (out.length && h.s - out[out.length - 1].s < 25) continue;
    const C = 60 + (h.id % 4) * 15, G = Math.round(C * 0.5);
    out.push({ id: h.id, lng: h.lng, lat: h.lat, s: +h.s.toFixed(1), cycle: C, green: G, yellow: 3, offset: h.id % C, timing: 'mock' });
  }
  return { signals: out, signalsOk: true };
}

export async function parkingNear(env, lng, lat) {
  const j = await overpass(env, `[out:json][timeout:20];nwr["amenity"="parking"](around:400,${lat},${lng});out center tags;`);
  const hour = new Date().getUTCHours();
  return (j.elements || []).map(el => {
    const p = el.type === 'node' ? [el.lon, el.lat] : [el.center?.lon, el.center?.lat];
    const t = el.tags || {}, cap = Number(t.capacity) || null;
    const free = cap ? Math.max(0, Math.round(cap * (((el.id + hour) % 7) / 10))) : null;
    return { id: el.id, name: t.name || '駐車場', lng: p[0], lat: p[1], dist: Math.round(dist(p, [lng, lat])),
      capacity: cap, fee: t.fee || null, free, availability: 'mock' };
  }).filter(p => Number.isFinite(p.lng)).sort((a, b) => a.dist - b.dist).slice(0, 5);
}

