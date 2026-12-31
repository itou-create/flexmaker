// 山形県白鷹町の行政区域の形を取り、頂点を間引いて src/gtfs/shirataka-zone.ts を作る。
//
// 使い方: node scripts/fetch-shirataka-zone.mjs [取っておいた GeoJSON のファイル]
//   ファイルを渡すと、それを使う（サーバは続けて取りに行くと切ることがある）。渡さなければ取りに行く。
//
// 出典：「歴史的行政区域データセットβ版」（人文学オープンデータ共同利用センター CODH 作成、
// 国土数値情報 行政区域データを加工したもの、CC BY-SA 4.0）
// https://geoshape.ex.nii.ac.jp/city/resource/06402A1968.html の 2023-01-01 時点の区域。
//
// 間引き方は、作成画面で GeoJSON を取り込むときと同じ（src/gtfs/geo.ts の zoneFromGeojson。120点以下になるまで粗くする）。
// 町の北東の角（東経140.14〜140.15・北緯38.243〜38.248）は、細い区域が入り組んでいる。
// 間引くと線が自分と交わることがあるので、間引いたあとに必ず確かめ、交わっていたらファイルを作らずに止まる
// （線が交わった区域は、正規バリデータでエラーになる）。

import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { zoneFromGeojson } from '../src/gtfs/geo.ts'

const URL = 'https://geoshape.ex.nii.ac.jp/city/geojson/20230101/06/06402A1968.geojson'

/** 3点の向き（左回り 1・右回り -1・一直線 0） */
function orient(a, b, c) {
  const v = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
  return v > 0 ? 1 : v < 0 ? -1 : 0
}
/** 一直線のとき、c が線分 ab の上にあるか */
function onSegment(a, b, c) {
  return Math.min(a[0], b[0]) <= c[0] && c[0] <= Math.max(a[0], b[0]) && Math.min(a[1], b[1]) <= c[1] && c[1] <= Math.max(a[1], b[1])
}
/** 線分 ab と cd が交わる（触れる）か */
function crosses(a, b, c, d) {
  const [o1, o2, o3, o4] = [orient(a, b, c), orient(a, b, d), orient(c, d, a), orient(c, d, b)]
  if (o1 !== o2 && o3 !== o4) return true
  return (o1 === 0 && onSegment(a, b, c)) || (o2 === 0 && onSegment(a, b, d)) || (o3 === 0 && onSegment(c, d, a)) || (o4 === 0 && onSegment(c, d, b))
}
/** 環（閉じの重複点なし）の線が、自分と交わっているところ。となりどうしの辺は除く */
function selfCrossings(ring) {
  const n = ring.length
  const out = []
  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue
      if (crosses(ring[i], ring[(i + 1) % n], ring[j], ring[(j + 1) % n])) out.push([i, j])
    }
  }
  return out
}

let text
if (process.argv[2]) {
  text = await readFile(process.argv[2], 'utf8')
} else {
  const res = await fetch(URL)
  if (!res.ok) throw new Error(`HTTP ${res.status} (${URL})`)
  text = await res.text()
}
const zone = zoneFromGeojson(text)
const ring = zone.polygon
const dup = ring.filter((p, i) => p[0] === ring[(i + 1) % ring.length][0] && p[1] === ring[(i + 1) % ring.length][1]).length
const crossings = selfCrossings(ring)
console.log(`白鷹町: ${zone.originalPoints} → ${ring.length} 点。同じ点の続き ${dup}、線の交わり ${crossings.length}`)
if (dup > 0 || crossings.length > 0) {
  for (const [i, j] of crossings) console.error(`  交わり: ${i} 番目の辺 ${JSON.stringify(ring[i])} と ${j} 番目の辺 ${JSON.stringify(ring[j])}`)
  console.error('線が自分と交わっているので、ファイルは作らない')
  process.exit(1)
}

const ts = `// 白鷹町の区域の形（[経度, 緯度]）。scripts/fetch-shirataka-zone.mjs が作る。手で編集しない。
//
// 出典：「歴史的行政区域データセットβ版」（CODH 作成、国土数値情報 行政区域データを加工、CC BY-SA 4.0）
// https://geoshape.ex.nii.ac.jp/city/resource/06402A1968.html の 2023-01-01 時点の区域。
// 頂点は ${zone.originalPoints} 点を ${ring.length} 点に間引いてある（ずれは約100m まで。表示と、区域の中かどうかの判定用。測量成果ではない）。
// 間引いたあと、線が自分と交わっていないことを確かめてある。

export const SHIRATAKA_ZONE: [number, number][] = ${JSON.stringify(ring)}
`
const outPath = join(process.cwd(), 'src', 'gtfs', 'shirataka-zone.ts')
await writeFile(outPath, ts)
console.log(`[ok] ${outPath}`)
