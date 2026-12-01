// OSM の道路から立体道路を作る（Cesium のグローバルを使う）
// 高さはオープンデータに無いので推定:
//   ・bridge / layer>0 の幹線・ランプ → 1層あたり 7.5m
//   ・小さな橋 → 1.2m
//   ・高架につながる道路は、接続点から 5% の勾配で地面へ下ろす
// 幅は lanes タグ（無ければ道路種別の標準値）× 3.25m
import { getJSON } from './core.js';

const KINDS = 'motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link';
const MIRRORS = ['https://overpass.kumi.systems/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];
const LANE_W = 3.25, LIFT = 0.25, SLOPE = 0.05;

async function overpass(env, q) {
  let last;
  for (const url of [env.OVERPASS_URL, ...MIRRORS]) {
    try { return await getJSON(url, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }); }
    catch (e) { last = e; }
  }
  throw last;
}

// ルートの両側 r m、または点の周り r m の道路を取る
export async function fetchRoads(env, coords, r) {
  const step = Math.max(1, Math.ceil(coords.length / 250));
  const pts = coords.filter((_, i) => i % step === 0 || i === coords.length - 1).map(([x, y]) => `${y.toFixed(6)},${x.toFixed(6)}`).join(',');
  const j = await overpass(env, `[out:json][timeout:40];way["highway"~"^(${KINDS})$"](around:${r},${pts});out body geom;`);
  return (j.elements || []).filter(w => w.type === 'way' && w.geometry && w.nodes && w.geometry.length === w.nodes.length);
}

const DEF_LANES = { motorway: 2, trunk: 4, primary: 4, secondary: 2, tertiary: 2, unclassified: 2, residential: 1.5, living_street: 1.2 };
function lanesOf(t) {
  const n = parseFloat(t.lanes);
  if (Number.isFinite(n) && n > 0) return n;
  const hw = t.highway;
  return hw.endsWith('_link') ? 1 : DEF_LANES[hw] || 2;
}
function baseHeight(t) {
  const layer = parseInt(t.layer || '0', 10) || 0;
  if ((t.tunnel && t.tunnel !== 'no') || layer < 0) return -1;            // トンネル・地下は描かない
  const bridge = (t.bridge && t.bridge !== 'no') || layer > 0;
  if (!bridge) return 0;
  const major = /^(motorway|trunk|primary)/.test(t.highway) || t.highway.endsWith('_link');
  return major ? 7.5 * Math.max(1, layer) : 1.2 * Math.max(1, layer);
}

// 経度緯度 ↔ ローカル m
const mPerLat = 110540, mPerLon = lat => 111320 * Math.cos(lat * Math.PI / 180);

export function buildRoads(ways) {
  // 1) 各ノードの「つながっている道路のうち一番高い基準高さ」
  const nodeBase = new Map(), use = new Map();
  for (const w of ways) {
    w.t = w.tags || {}; w.h0 = baseHeight(w.t);
    for (const id of w.nodes) { nodeBase.set(id, Math.max(nodeBase.get(id) ?? -1, w.h0)); use.set(id, (use.get(id) || 0) + 1); }
  }
  // 2) 道路ごとの頂点の高さ（高架へ向けて勾配で上げる）
  const nodeH = new Map(), laneOff = new Map();
  for (const w of ways) {
    if (w.h0 < 0) { w.hs = null; continue; }
    const g = w.geometry, d = [0];
    for (let i = 1; i < g.length; i++) d.push(d[i - 1] + Math.hypot((g[i].lon - g[i - 1].lon) * mPerLon(g[i].lat), (g[i].lat - g[i - 1].lat) * mPerLat));
    w.d = d;
    // 他の道路とつながる点の高さ（known）を線形補間し、高架側からの勾配上限と比べて低い方を採る
    const anchors = [], known = [];
    w.nodes.forEach((id, i) => { const e = nodeBase.get(id); if (e > w.h0) anchors.push([d[i], e]); if (use.get(id) > 1) known.push([d[i], Math.max(w.h0, e)]); });
    const lin = di => {
      if (!known.length) return w.h0;
      if (di <= known[0][0]) return known[0][1];
      for (let k = 1; k < known.length; k++) if (di <= known[k][0]) { const [d0, h0] = known[k - 1], [d1, h1] = known[k]; return h0 + (h1 - h0) * ((di - d0) / ((d1 - d0) || 1)); }
      return known[known.length - 1][1];
    };
    w.hs = d.map(di => { let up = w.h0; for (const [da, e] of anchors) up = Math.max(up, e - SLOPE * Math.abs(di - da)); return Math.max(w.h0, Math.min(up, lin(di))); });
    w.nodes.forEach((id, i) => nodeH.set(id, Math.max(nodeH.get(id) ?? 0, w.hs[i])));
  }
  // 3) メッシュ
  const G = { ground: [], elev: [], wall: [], pillar: [], white: [], yellow: [] };
  const quad = (arr, a, b, c, e) => arr.push(a, b, c, a, c, e);           // a,b,c,e は [lon,lat,h]
  for (const w of ways) {
    if (!w.hs) continue;
    const g = w.geometry, n = g.length, L = lanesOf(w.t), W = Math.max(3.5, L * LANE_W + 1);
    const oneway = ['yes', '1', 'true'].includes(w.t.oneway) || /^motorway/.test(w.t.highway) || w.t.junction === 'roundabout';
    // 各頂点の左向き単位ベクトル（m 空間）
    const left = g.map((p, i) => {
      const a = g[Math.max(0, i - 1)], b = g[Math.min(n - 1, i + 1)];
      const dx = (b.lon - a.lon) * mPerLon(p.lat), dy = (b.lat - a.lat) * mPerLat, l = Math.hypot(dx, dy) || 1;
      return [-dy / l, dx / l];
    });
    const at = (i, off, dh = 0) => [g[i].lon + left[i][0] * off / mPerLon(g[i].lat), g[i].lat + left[i][1] * off / mPerLat, w.hs[i] + LIFT + dh];
    const elevated = w.hs.some(h => h > 2);
    if (!oneway) w.nodes.forEach(id => laneOff.set(id, Math.max(laneOff.get(id) || 0, W / 4)));
    for (let i = 1; i < n; i++) {
      const up = Math.max(w.hs[i - 1], w.hs[i]) > 2;
      quad(up ? G.elev : G.ground, at(i - 1, -W / 2), at(i, -W / 2), at(i, W / 2), at(i - 1, W / 2));
      if (up) for (const s of [-1, 1]) quad(G.wall, at(i - 1, s * W / 2), at(i, s * W / 2), at(i, s * W / 2, -1.4), at(i - 1, s * W / 2, -1.4));
    }
    // 橋脚（約35mごと）
    if (elevated) {
      let next = 15;
      for (let i = 0; i < n; i++) if (w.d[i] >= next && w.hs[i] > 3) {
        next = w.d[i] + 35;
        const top = w.hs[i] + LIFT - 1.4, p = g[i], k = 0.7;
        for (const [ox, oy] of [[k, 0], [0, k]]) {
          const ax = ox / mPerLon(p.lat), ay = oy / mPerLat;
          quad(G.pillar, [p.lon - ax, p.lat - ay, 0], [p.lon + ax, p.lat + ay, 0], [p.lon + ax, p.lat + ay, top], [p.lon - ax, p.lat - ay, top]);
        }
      }
    }
    // 路面標示（交差点の前後 12m は描かない）
    if (W < 5.5) continue;
    const junc = w.nodes.map((id, i) => (use.get(id) > 1 || i === 0 || i === n - 1) ? w.d[i] : null).filter(v => v !== null);
    const lines = [];
    const per = oneway ? Math.round(L) : Math.max(1, Math.floor(L / 2));
    if (!oneway) lines.push([0, 'yellow', 0]);
    for (const s of oneway ? [0] : [-1, 1]) for (let k = 1; k < per; k++) {
      const off = oneway ? -W / 2 + 0.5 + k * LANE_W : s * k * LANE_W;
      lines.push([off, 'white', 1]);
    }
    lines.push([-W / 2 + 0.4, 'white', 0], [W / 2 - 0.4, 'white', 0]);
    for (const [off, col, dashed] of lines) {
      for (let i = 1; i < n; i++) {
        const d0 = w.d[i - 1], d1 = w.d[i], segL = d1 - d0; if (segL <= 0) continue;
        let iv = [[d0, d1]];
        for (const j of junc) iv = iv.flatMap(([s0, s1]) => (j + 12 <= s0 || j - 12 >= s1) ? [[s0, s1]] : [[s0, j - 12], [j + 12, s1]].filter(([x, y]) => y - x > 0.5));
        if (dashed) iv = iv.flatMap(([s0, s1]) => { const r = []; for (let k = Math.floor(s0 / 9) * 9; k < s1; k += 9) { const x = Math.max(s0, k), y = Math.min(s1, k + 4.5); if (y - x > 0.5) r.push([x, y]); } return r; });
        for (const [s0, s1] of iv) pushLine(G[col], w, i, off, (s0 - d0) / segL, (s1 - d0) / segL);
      }
    }
  }
  function pushLine(arr, w, i, off, ta, tb) {
    const g = w.geometry, p = g[i - 1], q = g[i];
    const lerp = (t) => [p.lon + (q.lon - p.lon) * t, p.lat + (q.lat - p.lat) * t, w.hs[i - 1] + (w.hs[i] - w.hs[i - 1]) * t];
    const dx = (q.lon - p.lon) * mPerLon(p.lat), dy = (q.lat - p.lat) * mPerLat, l = Math.hypot(dx, dy) || 1, lx = -dy / l, ly = dx / l;
    const o = (pt, extra) => [pt[0] + lx * (off + extra) / mPerLon(pt[1]), pt[1] + ly * (off + extra) / mPerLat, pt[2] + LIFT + 0.06];
    const A = lerp(ta), B = lerp(tb);
    arr.push(o(A, -0.09), o(B, -0.09), o(B, 0.09), o(A, -0.09), o(B, 0.09), o(A, 0.09));
  }
  return { nodeH, G, laneOff };
}

const COLORS = { ground: '#3a4356', elev: '#4f5b78', wall: '#232a38', pillar: '#2c3446', white: '#d4dbe6', yellow: '#e0a72e' };
export function roadPrimitives(G) {
  const out = [];
  for (const [k, tris] of Object.entries(G)) {
    if (!tris.length) continue;
    const pos = new Float64Array(tris.length * 3);
    tris.forEach((p, i) => { const c = Cesium.Cartesian3.fromDegrees(p[0], p[1], p[2]); pos[i * 3] = c.x; pos[i * 3 + 1] = c.y; pos[i * 3 + 2] = c.z; });
    const geometry = new Cesium.Geometry({
      attributes: { position: new Cesium.GeometryAttribute({ componentDatatype: Cesium.ComponentDatatype.DOUBLE, componentsPerAttribute: 3, values: pos }) },
      primitiveType: Cesium.PrimitiveType.TRIANGLES,
      boundingSphere: Cesium.BoundingSphere.fromVertices(pos),
    });
    out.push(new Cesium.Primitive({
      geometryInstances: new Cesium.GeometryInstance({ geometry, attributes: { color: Cesium.ColorGeometryInstanceAttribute.fromColor(Cesium.Color.fromCssColorString(COLORS[k])) } }),
      appearance: new Cesium.PerInstanceColorAppearance({ flat: true, translucent: false, closed: false, faceForward: false }),
      asynchronous: false, compressVertices: false,
    }));
  }
  return out;
}

// ルートの各点の高さ（同じ位置にある OSM ノードの高さを使い、無ければ前後から補間）
export function routeHeights(coords, ways, nodeH, laneOff) {
  const grid = new Map(), key = (x, y) => `${Math.round(x * 1e5)},${Math.round(y * 1e5)}`;
  for (const w of ways) w.geometry.forEach((p, i) => { const k = key(p.lon, p.lat); (grid.get(k) || grid.set(k, []).get(k)).push([p.lon, p.lat, nodeH.get(w.nodes[i]) ?? 0, laneOff.get(w.nodes[i]) || 0]); });
  const offs = [];
  const hs = coords.map(([x, y], idx) => {
    let best = null, bd = 1.6; offs[idx] = 0;
    const cx = Math.round(x * 1e5), cy = Math.round(y * 1e5);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const c of grid.get(`${cx + a},${cy + b}`) || []) {
      const dd = Math.hypot((c[0] - x) * mPerLon(y), (c[1] - y) * mPerLat);
      if (dd < bd) { bd = dd; best = c[2]; offs[idx] = c[3]; }
    }
    return best;
  });
  // 補間
  for (let i = 0; i < hs.length; i++) if (hs[i] === null) {
    let a = i - 1; while (a >= 0 && hs[a] === null) a--;
    let b = i + 1; while (b < hs.length && hs[b] === null) b++;
    hs[i] = a < 0 ? (b < hs.length ? hs[b] : 0) : b >= hs.length ? hs[a] : hs[a] + (hs[b] - hs[a]) * (i - a) / (b - a);
  }
  // 左側通行: 対面通行の道路では中心線から左へずらす
  const shifted = coords.map(([x, y], i) => {
    const a = coords[Math.max(0, i - 1)], b = coords[Math.min(coords.length - 1, i + 1)];
    const dx = (b[0] - a[0]) * mPerLon(y), dy = (b[1] - a[1]) * mPerLat, l = Math.hypot(dx, dy) || 1, o = Math.min(offs[Math.max(0, i - 1)] || 0, offs[i] || 0, offs[Math.min(coords.length - 1, i + 1)] || 0);
    return [x + (-dy / l) * o / mPerLon(y), y + (dx / l) * o / mPerLat];
  });
  return { hs: hs.map(h => h + LIFT), shifted };
}
