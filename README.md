# FishingSpot

釣り場ごとに、狙う魚が釣れそうかを ◎○△× と理由で示すWebアプリ。自分と知人で使う想定。

```bash
npm start   # http://localhost:5173
npm test
```

ビルド不要の静的サイト。天気・水温・波は Open-Meteo（非商用は無料・登録不要）から表示時に取得し、潮位は気象庁の潮位表を取り込んだファイルを使う。

最初の画面は釣り場×獲物の一覧（`#/`）、各マスから詳細（`#/釣り場/魚/日時`）に移る。

## 構成

- `data/spots/` 釣り場（1か所1ファイル）。`index.json` の並び順で表示
- `data/species.json` 魚種。月別の時期（0=釣れない 1=端の時期 2=釣れる 3=最盛期）、適温、時間帯、釣り方、ルアー（`fit`: main=向く ok=狙える hard=エサ向き）、根拠
- `data/tides/` 潮位。毎年 `node scripts/build-tide.mjs Q9 2027 2028` のように更新する（現在は2027年末まで）
- `src/conditions.js` データ取得と1時間ごとの条件 / `src/judge.js` 判定 / `src/lure.js` ルアーの助言 / `src/log.js` 釣果の記録ページ / `src/store.js` 釣果の保存とバックアップ / `src/app.js` 画面

## 更新のしかた

`main` に送ると数分で GitHub Pages に反映される。記録時に `.githooks/pre-commit` が、読み込むファイルへ番号（`?v=`）を付け直してテストを走らせる。ブラウザに残った古いファイルと新しいファイルが混ざるのを防ぐため。開いたままの画面には `src/update.js` がこの番号の違いを見て「更新する」ボタンを出す(釣果の入力中は出さない)。新しく複製した環境では、最初に1回だけ次を実行する。

```bash
git config core.hooksPath .githooks
```

## 釣果の記録

`#/log`。記録と写真は見ている人のブラウザの中（IndexedDB）だけに保存し、どこにも送らない。天気・潮は日時と釣り場から自動で付き、取得できなければ次に開いた時に付け直す。ファイルへの書き出しと読み込みができる。入力中の内容は書きかけとして別に残し(`fishingspot-draft`)、途中で画面を移っても閉じても続きから書ける。釣り場と魚のデータは前回の分を端末に残し、通信できない時に使う。判定（◎○△×）にはまだ使っていない。

## 3D表示

釣り場のデータに `model`(カメラの位置、旗と魚の場所。x=東、z=南のm)があると「3Dで見る」ボタンが出て、押した時だけ読み込む。釣り場を足す時は `scripts/build-3d.py` に地形の設定も書く。

- `scripts/build-3d.py` Blenderで動かし、国土地理院の標高(1m)と航空写真の色から `models/*.glb` を作る。`blender/*.blend` も書き出す(公開しない。開いて見る用)
- `src/scene.js` 海・空・風・魚の動き / `src/view3d.js` 時刻のつまみなどの画面
- `vendor/three.js` three.js(MIT)から使う部分だけをesbuildでまとめた物
- 海面の高さは、潮位に `tideStation.datum`(潮位表基準面の標高。気象庁の地点一覧から)を足したもの。海の中・敷石の高さ・魚の大きさと居場所は演出

## 釣り場を追加する

1. `shimokamagari-east.json` を写して作り、`index.json` に id を足す
2. `seaFacing` は岸から海を見た方位（北0・東90・南180・西270）。向かい風の判定に使う
3. `tideStation.id` は[気象庁の地点一覧](https://www.data.jma.go.jp/kaiyou/db/tide/suisan/station2026.php)から最寄りを選び、`scripts/build-tide.mjs` で取り込む
4. 現地で確かめていないことは推測で書かず `unverified` に入れる
5. その釣り場だけの話は `speciesNotes` に書く（その場所で釣れるという情報があれば `here: true`）。`data/species.json` には、どこでも通じる説明だけを置く
6. `npm test` でデータの形を確認する

## 判定

時期・水温・時間帯・潮の動き・風の5項目。時期外れなら必ず×、端の時期や水温が範囲外なら△止まり。雷、風速10m以上、瞬間風速15m以上、波1.5m以上、雨10mm/h以上は魚に関係なく「中止を推奨」。
月別の時期と点数の重みは目安で、実際の釣果で見直す前提。
