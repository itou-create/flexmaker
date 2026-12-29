# GTFS-Flex メーカー（flexmaker）

デマンド交通の運行要領を、地図と数問の入力で **GTFS-Flex** にする Web ツール。
公共交通オープンデータチャレンジ2026 への応募作品です。

## 誰のためのものか

配車システムを持たず、電話予約と地元タクシー会社への委託で回している自治体のデマンド交通。
担当者の手元には「前日17時までに電話」「区域はこの範囲」「降りられるのは病院・役場・駅」という
運行要領があるのに、それをデータにして出す手段がありません。

このツールは、その運行要領を GTFS-Flex（GTFS の公式拡張・2024年3月採用）の zip にします。

## 動かす

```bash
npm install
npm run dev        # http://localhost:5173 （--host 付きなので同じ Wi-Fi のスマホからも開ける）
npm run build      # dist/ に静的ファイル
```

社内ネットワークでは地理院タイルがブロックされることがあります（地図が白いときはそれ）。

## 使い方

1. 「サンプルを読み込む」で形を見る
2. 事業者名を入れ、運行エリア（「滝根地区」「南部線」のような単位）ごとにサービス名を付ける。
   エリアは「＋エリアを足す」で増やせる（エリアごとに route / trip / location_group が1つずつ出る）
3. エリアごとに運行形態を1つ選ぶ（区域→決まった場所／決まった場所→区域／区域内自由／決まった場所どうし）
4. 地図をタップして区域を描く、場所を置く
5. 予約のしかた（前日まで／当日○分前まで／その場で）と電話番号
6. 運行日と時間帯（時間帯ごとに1便になる）。祝日・年末年始などの「お休みの日」も入れられる。
   朝の便だけ前日締切、のような便ごとの例外も付けられる
7. 「住民ページで見る」で、作ったデータを住民向け画面で確かめる（保存不要）
8. 「検証する」→「zip を出す」

## 出力されるファイル

`agency.txt` `routes.txt` `calendar.txt` `trips.txt` `stop_times.txt` `stops.txt` `feed_info.txt` に加えて、Flex の
`locations.geojson` `location_groups.txt` `location_group_stops.txt` `booking_rules.txt`。

出力前に Flex 固有の条件付き必須／禁止ルールを検査し、エラーがあれば出しません。
**ただしこれは簡易検査です。本番データは MobilityData の正規バリデータ（https://gtfs-validator.mobilitydata.org/）にもかけてください。**

## 住民向け確認ページ「うちから乗れる？」

作成画面とは別の入口 `check.html` に、住民向けの確認ページがあります。
地図で自宅など「乗りたい場所」を押すと、近くの乗り場・徒歩の目安・運行日・予約の電話番号が分かります。

- 公開先：https://itou-create.github.io/flexmaker/check.html
- いまは瑞穂町「チョイソコみずほまち」の1件だけ（形の確認用）。データは
  公共交通オープンデータセンターの公開データ（CC BY 4.0）をデモ用に変換して同梱しています。
  出典はページ内に表示。**公式の案内ではありません**
- 変換：`node scripts/convert-sample.mjs <展開したフォルダ> <データセットID>` → `public/data/*.json`

## 実データを手元に置く

```bash
npm run fetch-samples   # ODPT の GTFS-Flex 15件（CC BY 4.0）を samples/ に落とす
```

## フォルダ

```
src/types.ts            入力モデル（担当者が触るもの）
src/gtfs/flexWriter.ts  入力モデル → GTFS-Flex ファイル群   ← 核心
src/gtfs/validate.ts    Flex 固有ルールの検査
src/gtfs/zip.ts         無圧縮 zip ライタ（依存なし）
src/gtfs/csv.ts         CSV 読み書き
src/gtfs/flexReader.ts  既存 GTFS-Flex → 表示モデル（住民向けページで使用）
src/ui/map.ts           地図（Leaflet + 地理院タイル）
src/ui/panel.ts         入力パネル
src/check.ts            住民向け確認ページ（check.html の本体）
docs/gtfs-flex-reference.md   仕様の早見表・要確認事項・先行ツール・実データ一覧
scripts/fetch-samples.mjs     実データのダウンロード
CLAUDE.md               設計原則と次にやること
```

## 状態

- 実データとの比較は済みました（2026-09-26、ODPT の15フィード全件。`docs/gtfs-flex-reference.md` §12）。
  決まった乗降場所方式の出力は流通データと同じ構成です
- まだ **GTFS-JP 第4.0版の記入例との突合が済んでいません**。「GTFS-JP 準拠」はまだ名乗れません
