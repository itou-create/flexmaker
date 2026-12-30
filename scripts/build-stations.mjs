// 国土数値情報「鉄道データ」（N02）の駅から、駅名と座標だけを取り出して public/data/stations.json を作る。
// 住民ページの乗りつぎ検索で「範囲の外から来るときは、範囲の中の駅から先を案内する」ために使う。
//
// 使い方:
//   1. https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N02-2025.html から N02-25_GML.zip を落として展開する
//      （使用許諾条件：2020年以降の版はオープンデータ CC BY 4.0。2026-12-30 確認。年度を変えるときは条件を見直すこと）
//   2. node scripts/build-stations.mjs <展開した N02-25_Station.geojson> [年度 例: 2025]
//
// 出力は {"source": {...}, "stations": [[駅名, 緯度, 経度], ...]}。駅は線（ホームの区間）で入っているので中点を取り、
// 同じ駅名で 300m 以内のもの（路線ごとの重複）は1つにする。座標は小数5桁（約1m）。

import { readFile, writeFile } from 'node:fs/promises'

const [src, fy = '2025'] = process.argv.slice(2)
if (!src) {
  console.error('使い方: node scripts/build-stations.mjs <N02-xx_Station.geojson> [年度]')
  process.exit(1)
}
const g = JSON.parse(await readFile(src, 'utf8'))
const distM = (a, b) => {
  const dLat = ((b[0] - a[0]) * Math.PI) / 180
  const dLon = ((b[1] - a[1]) * Math.PI) / 180 * Math.cos(((a[0] + b[0]) / 2) * (Math.PI / 180))
  return 6371000 * Math.sqrt(dLat * dLat + dLon * dLon)
}
const byName = new Map()
let features = 0
for (const f of g.features) {
  const name = (f.properties?.N02_005 ?? '').trim()
  const c = f.geometry?.coordinates
  if (!name || !Array.isArray(c) || c.length === 0) continue
  features++
  // LineString の中点（[経度, 緯度] → [緯度, 経度]）
  const mid = c[Math.floor(c.length / 2)]
  const first = c[0]
  const pt = c.length % 2 === 0 ? [(mid[1] + c[c.length / 2 - 1][1]) / 2, (mid[0] + c[c.length / 2 - 1][0]) / 2] : [mid[1], mid[0]]
  if (!Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) pt.splice(0, 2, first[1], first[0])
  const list = byName.get(name) ?? []
  if (list.some((p) => distM(p, pt) <= 300)) continue
  list.push(pt)
  byName.set(name, list)
}
const stations = []
for (const [name, pts] of byName) for (const p of pts) stations.push([name, Math.round(p[0] * 1e5) / 1e5, Math.round(p[1] * 1e5) / 1e5])
stations.sort((a, b) => a[1] - b[1] || a[2] - b[2])
const out = {
  source: {
    name: `国土数値情報（鉄道データ）${fy}年度版`,
    provider: '国土交通省',
    url: `https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N02-${fy}.html`,
    license: 'CC BY 4.0',
    note: '駅の位置（ホーム区間の中点）だけを抜き出し、路線ごとの重複をまとめた加工データ',
    builtOn: new Date().toISOString().slice(0, 10),
  },
  stations,
}
await writeFile(new URL('../public/data/stations.json', import.meta.url), JSON.stringify(out))
console.log(`駅 ${features} 件 → ${stations.length} 件（同名 300m 以内をまとめた）`)
