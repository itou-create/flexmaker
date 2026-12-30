// 国土数値情報「鉄道データ」（N02）の線路の形を粗くして、public/data/rail-lines.json を作る。
// 住民ページの「途中までの案内」（◯◯駅まで来れば、行けます）で、鉄道などの区間の点線を線路の形に沿わせるために使う。
//
// 使い方:
//   1. https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N02-2025.html から N02-25_GML.zip を落として展開する
//      （使用許諾条件：2020年以降の版はオープンデータ CC BY 4.0。線路の形も同じデータの一部。2026-12-30 確認。
//        年度を変えるときは条件を見直すこと）
//   2. node scripts/build-rail-lines.mjs <N02-xx_RailroadSection.geojson> <N02-xx_Station.geojson> [年度 例: 2025]
//
// 出力は {"source": {...}, "lines": ["…", …], "links": ["…", …]}。緯度・経度の列を Google の polyline 形式（小数5桁）で
// 書いたもの（src/transit/railPath.ts が読む）。
//   - lines：線路。1本は、駅や分かれ目から次の駅や分かれ目まで。新幹線（事業者種別 1）は入れない
//   - 形は粗くする（Douglas-Peucker、ずれ 35m 以内。座標の丸めは約1m。合わせて 50m 以内）
//   - 駅の位置（駅の区間の端）と分かれ目は、線の端として必ず残す（そこで線をたどり替えられるように）
//   - links：乗りかえ（2点だけの線）。同じ駅（グループコードが同じ＝同じ名前で 300m 以内）の、路線ごとの位置どうし。
//     加えて、それでも線路がつながらない路線どうしは、名前が違っても 300m 以内の駅どうしでつなぐ（名鉄名古屋と名古屋、など）

import { readFile, writeFile } from 'node:fs/promises'

const [secPath, stPath, fy = '2025'] = process.argv.slice(2)
if (!secPath || !stPath) {
  console.error('使い方: node scripts/build-rail-lines.mjs <N02-xx_RailroadSection.geojson> <N02-xx_Station.geojson> [年度]')
  process.exit(1)
}
/** 粗くするときに許すずれ（m） */
const TOL_M = 35
const sec = JSON.parse(await readFile(secPath, 'utf8'))
const st = JSON.parse(await readFile(stPath, 'utf8'))

// 座標は [緯度×1e5, 経度×1e5] の整数で持つ（約1m。端点の一致を整数で判定する）
const q = (c) => [Math.round(c[1] * 1e5), Math.round(c[0] * 1e5)]
const key = (p) => p[0] * 16777216 + p[1]
const distM = (a, b) => {
  const dLat = ((b[0] - a[0]) / 1e5) * (Math.PI / 180)
  const dLon = ((b[1] - a[1]) / 1e5) * (Math.PI / 180) * Math.cos(((a[0] + b[0]) / 2e5) * (Math.PI / 180))
  return 6371000 * Math.hypot(dLat, dLon)
}
const dedupe = (pts) => pts.filter((p, i) => i === 0 || p[0] !== pts[i - 1][0] || p[1] !== pts[i - 1][1])

// 1. 区間（新幹線を除く）
const raw = []
for (const f of sec.features) {
  if (f.properties?.N02_002 === '1' || f.geometry?.type !== 'LineString') continue
  const pts = dedupe(f.geometry.coordinates.map(q))
  if (pts.length >= 2) raw.push(pts)
}

// 2. 駅の位置（駅の区間の端）。グループコードごとにまとめておく
const stationKeys = new Set()
const groups = new Map()
for (const f of st.features) {
  if (f.properties?.N02_002 === '1' || f.geometry?.type !== 'LineString') continue
  const p = q(f.geometry.coordinates[0])
  stationKeys.add(key(p))
  const g = f.properties.N02_005g || f.properties.N02_005c
  if (!groups.has(g)) groups.set(g, [])
  groups.get(g).push(p)
}

// 3. 端点（と駅の位置）が、ほかの区間の途中にあれば、そこで切る
const cutAt = new Set(stationKeys)
for (const pts of raw) {
  cutAt.add(key(pts[0]))
  cutAt.add(key(pts[pts.length - 1]))
}
const pieces = []
for (const pts of raw) {
  let from = 0
  for (let i = 1; i < pts.length; i++) {
    if (i === pts.length - 1 || cutAt.has(key(pts[i]))) {
      pieces.push(pts.slice(from, i + 1))
      from = i
    }
  }
}

// 4. 駅でも分かれ目でもない点（線が2本だけつながる点）では、線をつないで1本にする
const at = new Map()
pieces.forEach((pts, i) => {
  for (const p of [pts[0], pts[pts.length - 1]]) {
    const k = key(p)
    if (!at.has(k)) at.set(k, [])
    at.get(k).push(i)
  }
})
const isKeyNode = (k) => stationKeys.has(k) || at.get(k).length !== 2
const used = new Uint8Array(pieces.length)
const chains = []
const walk = (start, first) => {
  let pts = pieces[first][0] && key(pieces[first][0]) === start ? pieces[first].slice() : pieces[first].slice().reverse()
  used[first] = 1
  for (;;) {
    const endK = key(pts[pts.length - 1])
    if (isKeyNode(endK) || endK === start) break
    const next = at.get(endK).find((i) => !used[i])
    if (next === undefined) break
    used[next] = 1
    const np = key(pieces[next][0]) === endK ? pieces[next] : pieces[next].slice().reverse()
    pts = pts.concat(np.slice(1))
  }
  chains.push(pts)
}
for (const [k, list] of at) if (isKeyNode(k)) for (const i of list) if (!used[i]) walk(k, i)
// 駅も分かれ目も無い輪（環状の線だけでできた部分）が残っていれば、どこかから1周
pieces.forEach((pts, i) => {
  if (!used[i]) walk(key(pts[0]), i)
})

// 5. 粗くする（Douglas-Peucker。両端は残す）
const simplify = (pts) => {
  if (pts.length <= 2) return pts
  const lat0 = (pts[0][0] / 1e5) * (Math.PI / 180)
  const kx = 6371000 * (Math.PI / 180) * Math.cos(lat0) / 1e5
  const ky = (6371000 * (Math.PI / 180)) / 1e5
  const xy = pts.map((p) => [p[1] * kx, p[0] * ky])
  const keep = new Uint8Array(pts.length)
  keep[0] = keep[pts.length - 1] = 1
  const stack = [[0, pts.length - 1]]
  while (stack.length) {
    const [a, b] = stack.pop()
    const [ax, ay] = xy[a]
    const [bx, by] = xy[b]
    const dx = bx - ax
    const dy = by - ay
    const l2 = dx * dx + dy * dy
    let far = -1
    let fd = TOL_M
    for (let i = a + 1; i < b; i++) {
      const [px, py] = xy[i]
      const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2))
      const d = Math.hypot(px - ax - t * dx, py - ay - t * dy)
      if (d > fd) {
        fd = d
        far = i
      }
    }
    if (far >= 0) {
      keep[far] = 1
      stack.push([a, far], [far, b])
    }
  }
  return pts.filter((_, i) => keep[i])
}
// 同じ線路に路線名が2つ付いているところは、元データに同じ形の線が2本ある。同じ形（逆向きも）は1本にする
const seenLine = new Set()
const lines = chains.map(simplify).filter((l) => {
  const fwd = l.map(key).join(',')
  const rev = l.map(key).reverse().join(',')
  const k = fwd < rev ? fwd : rev
  if (seenLine.has(k)) return false
  seenLine.add(k)
  return true
})

// 6. 乗りかえ（2点だけの線）
/** 名前が違っても、この距離以内の駅どうしは乗りかえられるとみなす（線路がつながらない路線どうしだけ） */
const NEAR_LINK_M = 300
const links = []
// つながっているかどうか（union-find）
const parent = new Map()
const find = (k) => {
  if (!parent.has(k)) parent.set(k, k)
  let r = k
  while (parent.get(r) !== r) r = parent.get(r)
  while (parent.get(k) !== r) {
    const n = parent.get(k)
    parent.set(k, r)
    k = n
  }
  return r
}
const union = (a, b) => parent.set(find(a), find(b))
for (const l of lines) union(key(l[0]), key(l[l.length - 1]))
// 6-1. 同じ駅の、路線ごとの位置どうし
for (const list of groups.values()) {
  const uniq = [...new Map(list.map((p) => [key(p), p])).values()]
  for (let i = 0; i < uniq.length; i++)
    for (let j = i + 1; j < uniq.length; j++) {
      links.push([uniq[i], uniq[j]])
      union(key(uniq[i]), key(uniq[j]))
    }
}
const sameName = links.length
// 6-2. まだつながっていない路線どうしを、近い駅でつなぐ（近い順）
{
  const all = [...new Map([...groups.values()].flat().map((p) => [key(p), p])).values()]
  const cell = new Map()
  const ck = (a, o) => `${a},${o}`
  for (const p of all) {
    const k = ck(Math.floor(p[0] / 500), Math.floor(p[1] / 500))
    if (!cell.has(k)) cell.set(k, [])
    cell.get(k).push(p)
  }
  const pairs = []
  for (const p of all) {
    const a = Math.floor(p[0] / 500)
    const o = Math.floor(p[1] / 500)
    for (let da = -1; da <= 1; da++)
      for (let d2 = -1; d2 <= 1; d2++)
        for (const t of cell.get(ck(a + da, o + d2)) ?? []) {
          if (key(t) <= key(p)) continue
          const m = distM(p, t)
          if (m <= NEAR_LINK_M) pairs.push([m, p, t])
        }
  }
  pairs.sort((x, y) => x[0] - y[0])
  for (const [, p, t] of pairs) {
    if (find(key(p)) === find(key(t))) continue
    links.push([p, t])
    union(key(p), key(t))
  }
}

// 7. polyline 形式（小数5桁）で書く
const enc = (v) => {
  let n = v < 0 ? ~(v << 1) : v << 1
  let s = ''
  while (n >= 0x20) {
    s += String.fromCharCode((0x20 | (n & 0x1f)) + 63)
    n >>= 5
  }
  return s + String.fromCharCode(n + 63)
}
const encode = (pts) => {
  let s = ''
  let la = 0
  let lo = 0
  for (const [a, o] of pts) {
    s += enc(a - la) + enc(o - lo)
    la = a
    lo = o
  }
  return s
}
const out = {
  source: {
    name: `国土数値情報（鉄道データ）${fy}年度版`,
    provider: '国土交通省',
    url: `https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N02-${fy}.html`,
    license: 'CC BY 4.0',
    note: `線路の形（新幹線を除く）を粗くし（ずれ ${TOL_M}m 以内）、駅と分かれ目で区切った加工データ。links は同じ駅・近い駅での乗りかえ`,
    builtOn: new Date().toISOString().slice(0, 10),
  },
  lines: lines.map(encode),
  links: links.map(encode),
}
const json = JSON.stringify(out)
await writeFile(new URL('../public/data/rail-lines.json', import.meta.url), json)
const nv = lines.reduce((s, l) => s + l.length, 0)
const km = Math.round(lines.reduce((s, l) => s + l.slice(1).reduce((t, p, i) => t + distM(l[i], p), 0), 0) / 1000)
console.log(`区間 ${raw.length} 本・頂点 ${raw.reduce((s, l) => s + l.length, 0)} → 線 ${lines.length} 本・頂点 ${nv}・延長 ${km}km`)
console.log(`乗りかえ ${links.length} 本（同じ駅 ${sameName}、近い駅 ${links.length - sameName}）`)
console.log(`public/data/rail-lines.json ${(Buffer.byteLength(json) / 1024).toFixed(0)}KB`)
