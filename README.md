# PLATEAU立体ナビ（試作）

PLATEAU の3D都市モデル（新宿区 LOD2）を CesiumJS で表示し、その上に実際の経路を重ねてナビする、立体カーナビの試作です。サーバーは使わない静的ページなので、GitHub Pages で配信できます。

## できること

- PLATEAU の3D建物（新宿区）を、地図（OSM）の上に表示
- OSRM で経路を引き、曲がる地点・残り距離・到着予定を案内
- 交差点の車線矢印（OSM に `turn:lanes` がある場所だけ）
- ルート沿いの信号（位置は OSM の実データ。**待ち時間は模擬**）
- 目的地近くの駐車場（位置・収容台数は OSM。**空き台数は模擬**）
- 地図をタップした地点を目的地にして再検索
- **スマホの GPS**: 左の「GPS」で現在地を自車にする。現在地をルートに吸着させ、ルートを外れたら自動で再検索する。案内中は画面をスリープさせない（対応ブラウザのみ）
- GPS をオフにすると、新宿でのデモ走行（×1／×2／×4）に戻る

## ファイル

| パス | 中身 |
|---|---|
| `index.html` | 画面（CesiumJS、案内バナー、車線、信号、駐車場、GPS、追従カメラ） |
| `js/core.js` | 経路（OSRM）・信号と駐車場（Overpass API）の処理 |

## 公開（GitHub Pages）

Settings → Pages → Source を「Deploy from a branch」、Branch を `main` / `(root)` にする。`https://<ユーザー名>.github.io/plateau-navi/` で開ける。GPS は HTTPS が必須なので、Pages の URL ならそのまま使える。

ローカルで試すときは `python3 -m http.server` で配信して http://localhost:8000 を開く（`file://` では ES モジュールが読み込めない）。

## データの出どころ

- 3D建物: 国土交通省 PLATEAU（新宿区 2023, LOD2）
- 地図: © OpenStreetMap contributors © CARTO
- 経路: OSRM 公開デモサーバ（試用向け。本格的に使うときは自前の OSRM を立てて `index.html` の `ENV.OSRM_URL` を差し替える）
- 信号と駐車場の位置: OpenStreetMap（Overpass API）

## 注意

- 3D建物は新宿区だけ読み込んでいる。ほかの場所では地図とルートだけになる。区を増やすときは `CONFIG.tilesets` に tileset の URL を足す
- PLATEAU の高さは楕円体高なので、地図面に合わせるため建物を 74m 下げている。浮いたり沈んだりして見えるときは、画面左の ⇕ で調整するか、URL に `?h=70` のように付ける
- 運転中に画面を操作しないこと。試作なので、実際の運転では正規のナビを使うこと
