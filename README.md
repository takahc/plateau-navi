# PLATEAU立体ナビ（試作）

PLATEAU の3D都市モデル（新宿区 LOD2）を CesiumJS で表示し、その上に実際の経路を重ねて自車が走る、立体カーナビの試作です。Cloudflare Workers 上で、静的ページと小さな API を一緒に配信します。

## 構成

| パス | 中身 |
|---|---|
| `public/index.html` | 画面（CesiumJS、曲がり案内、車線、信号の残り秒数、駐車場カード、追従カメラ） |
| `src/worker.js` | Worker 本体。`/api/*` を処理し、それ以外は `public/` を配信 |
| `src/core.js` | 経路・信号・駐車場の処理 |
| `wrangler.toml` | Workers の設定（上流URL、建物の高さ補正） |

### API

- `GET /api/route?from=経度,緯度&to=経度,緯度`: OSRM で経路を引き、曲がる地点・車線（OSM の `turn:lanes`）・ルート沿いの信号（OSM の `highway=traffic_signals`）を返す。10分キャッシュ
- `GET /api/parking?lng=..&lat=..`: 目的地から400m以内の駐車場（OSM）
- `GET /api/config`: PLATEAU tileset の URL など

### データの出どころ

- 3D建物: 国土交通省 PLATEAU（新宿区 2023, LOD2）
- 地図: © OpenStreetMap contributors © CARTO
- 経路: OSRM 公開デモサーバ（試用向け。本格的に使うときは自前の OSRM を立てて `OSRM_URL` を差し替える）
- 信号と駐車場の位置: OpenStreetMap（Overpass API）
- **信号の待ち時間と駐車場の空き台数は模擬値**です（オープンデータがないため）

## デプロイ

### A. GitHub から（Cloudflare ダッシュボード）
1. Cloudflare ダッシュボード → Workers & Pages → Create → **Import a repository**
2. このリポジトリを選ぶ（ビルドコマンドは空、デプロイコマンドは `npx wrangler deploy` のまま）
3. Deploy。`https://plateau-navi.<アカウント>.workers.dev` が発行される。以後は push するたびに自動で再デプロイ

### B. 手元から
```sh
npm install
npx wrangler login
npx wrangler deploy
```

ローカルで試すときは `npx wrangler dev`（http://localhost:8787）。

## 調整

- 建物が浮いたり沈んだりして見えるときは、画面左の ⇕ で高さ補正を変更する。`wrangler.toml` の `HEIGHT_OFFSET` を直すと既定値が変わる
- URL に `?h=70` を付けても補正量を指定できる
