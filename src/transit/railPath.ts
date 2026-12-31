// 線路の形（public/data/rail-lines.json。scripts/build-rail-lines.mjs が国土数値情報の鉄道データから作る）をたどって、
// 「途中までの案内」の鉄道などの区間を、直線ではなく線路の形に沿った線にする（check.ts から使う）。
// 時刻は扱わない。線は「線路の目安」で、実際に乗る路線を調べるものではない（いちばん短い道をたどるだけ）。

import type { Leg, Station } from './router.ts'
import { distanceM } from './timetable.ts'

/** 出発地（行き先）と範囲の中の駅の直線距離がこれを超えたら、線路はたどらず直線のまま */
export const RAIL_MAX_M = 150_000
/**
 * 駅の位置（stations.json。同じ名前で 300m 以内の路線ごとの位置をまとめた1点）から、この距離以内の節点を、その駅の節点とみなす。
 * 1つも無ければ、その駅は線路の形が無いものとして扱う（新幹線だけの駅など）
 */
const RAIL_SNAP_M = 300
/** 出発地に近い順に、線路の形がある駅を探す数 */
const NEAR_TRY = 20
/**
 * 乗りかえ（links）1回を、この長さの遠回りと同じに数える。数えないと、短くなるからと途中だけ別の路線を通る線になる
 * （仙台 → 郡山で、仙台〜長町だけ地下鉄を通る、など）
 */
const RAIL_TRANSFER_M = 1000

export interface RailNet {
  /** 線（[緯度, 経度] の列）。駅や分かれ目から、次の駅や分かれ目まで */
  lines: [number, number][][]
  /** 節点（線の端）の位置 */
  nodes: [number, number][]
  /** 節点につながる線：相手の節点・線の番号・長さ（m）・線を逆向きにたどるか */
  adj: { to: number; line: number; m: number; rev: boolean }[][]
}

/** Google の polyline 形式（小数5桁）を [緯度, 経度] の列に戻す */
function decode(s: string): [number, number][] {
  const out: [number, number][] = []
  let i = 0
  let lat = 0
  let lon = 0
  const next = (): number => {
    let shift = 0
    let n = 0
    let b: number
    do {
      b = s.charCodeAt(i++) - 63
      n |= (b & 0x1f) << shift
      shift += 5
    } while (b >= 0x20)
    return n & 1 ? ~(n >> 1) : n >> 1
  }
  while (i < s.length) {
    lat += next()
    lon += next()
    out.push([lat / 1e5, lon / 1e5])
  }
  return out
}

/** rail-lines.json の lines（線路）と links（乗りかえ）から、たどれる形（節点と、節点どうしをつなぐ線）を作る */
export function buildRailNet(encodedLines: string[], encodedLinks: string[] = []): RailNet {
  const tracks = encodedLines.map(decode).filter((l) => l.length >= 2)
  const lines = tracks.concat(encodedLinks.map(decode).filter((l) => l.length >= 2))
  const nodes: [number, number][] = []
  const adj: RailNet['adj'] = []
  const index = new Map<number, number>()
  const nodeOf = (p: [number, number]): number => {
    const k = Math.round(p[0] * 1e5) * 16777216 + Math.round(p[1] * 1e5)
    let n = index.get(k)
    if (n === undefined) {
      n = nodes.length
      index.set(k, n)
      nodes.push(p)
      adj.push([])
    }
    return n
  }
  lines.forEach((l, line) => {
    let m = 0
    for (let i = 1; i < l.length; i++) m += distanceM(l[i - 1][0], l[i - 1][1], l[i][0], l[i][1])
    if (line >= tracks.length) m += RAIL_TRANSFER_M
    const a = nodeOf(l[0])
    const b = nodeOf(l[l.length - 1])
    adj[a].push({ to: b, line, m, rev: false })
    adj[b].push({ to: a, line, m, rev: true })
  })
  return { lines, nodes, adj }
}

/** 駅の位置から RAIL_SNAP_M 以内の節点（その駅の、路線ごとの位置） */
function nodesNear(net: RailNet, lat: number, lon: number): number[] {
  const out: number[] = []
  for (let i = 0; i < net.nodes.length; i++) {
    const n = net.nodes[i]
    // 緯度の差だけで先に落とす（0.004度 ≒ 440m）
    if (Math.abs(n[0] - lat) > 0.004) continue
    if (distanceM(lat, lon, n[0], n[1]) <= RAIL_SNAP_M) out.push(i)
  }
  return out
}

/**
 * from のどれかの節点から to のどれかの節点まで、線路の上をたどっていちばん短い道（[緯度, 経度] の列）。
 * つながっていなければ null。乗りかえは RAIL_TRANSFER_M の遠回りとして数える（buildRailNet で長さに足してある）
 */
function shortest(net: RailNet, from: number[], to: number[]): [number, number][] | null {
  const n = net.nodes.length
  const dist = new Float64Array(n).fill(Infinity)
  const prev = new Int32Array(n).fill(-1)
  const via = new Int32Array(n).fill(-1)
  const goal = new Uint8Array(n)
  for (const t of to) goal[t] = 1
  // 二分ヒープ（[距離, 節点]）
  const heap: [number, number][] = []
  const push = (x: [number, number]): void => {
    heap.push(x)
    let i = heap.length - 1
    while (i > 0) {
      const p = (i - 1) >> 1
      if (heap[p][0] <= heap[i][0]) break
      ;[heap[p], heap[i]] = [heap[i], heap[p]]
      i = p
    }
  }
  const pop = (): [number, number] => {
    const top = heap[0]
    const last = heap.pop()!
    if (heap.length > 0) {
      heap[0] = last
      let i = 0
      for (;;) {
        const l = i * 2 + 1
        const r = l + 1
        let s = i
        if (l < heap.length && heap[l][0] < heap[s][0]) s = l
        if (r < heap.length && heap[r][0] < heap[s][0]) s = r
        if (s === i) break
        ;[heap[s], heap[i]] = [heap[i], heap[s]]
        i = s
      }
    }
    return top
  }
  for (const f of from) {
    dist[f] = 0
    push([0, f])
  }
  let end = -1
  while (heap.length > 0) {
    const [d, u] = pop()
    if (d > dist[u]) continue
    if (goal[u]) {
      end = u
      break
    }
    for (let e = 0; e < net.adj[u].length; e++) {
      const edge = net.adj[u][e]
      const nd = d + edge.m
      if (nd < dist[edge.to]) {
        dist[edge.to] = nd
        prev[edge.to] = u
        via[edge.to] = e
        push([nd, edge.to])
      }
    }
  }
  if (end < 0) return null
  // 着いた節点から出た節点へ戻りながら、線の形をつなぐ
  const parts: [number, number][][] = []
  for (let u = end; prev[u] >= 0; u = prev[u]) {
    const edge = net.adj[prev[u]][via[u]]
    const l = net.lines[edge.line]
    parts.push(edge.rev ? [...l].reverse() : l)
  }
  parts.reverse()
  const out: [number, number][] = []
  for (const part of parts) for (let i = out.length > 0 ? 1 : 0; i < part.length; i++) out.push(part[i])
  return out
}

/** railLegShape の結果。2本の線は区間の向きの順（'to'：access → rail／'from'：rail → access）で、最寄り駅の位置でつながる */
export interface RailLegShape {
  /** 最寄り駅（範囲の外の側にいちばん近い、線路の形がある駅）の名前。「赤湯駅」 */
  station: string
  /** 出発地〜最寄り駅（逆向きは、最寄り駅〜行き先）の2点。駅への行き方は調べていない（地図では「歩く」の線で描く） */
  access: [number, number][]
  /** 最寄り駅〜範囲の中の駅（逆向きは、範囲の中の駅〜最寄り駅）。線路の形に沿った線 */
  rail: [number, number][]
}

/**
 * 鉄道などの区間（kind:'rail'）を地図に描く線。範囲の外の側（出発地、逆向きなら行き先）にいちばん近い駅から、
 * 範囲の中の駅まで、線路の上をたどっていちばん短い道（rail）と、出発地からその駅までの2点（access）に分けて返す。
 * 次のときは null（呼び出し側は、いままでどおり1本の直線で描く）：
 *  - 出発地（行き先）と範囲の中の駅の直線距離が RAIL_MAX_M（150km）を超える
 *  - 範囲の中の駅か、出発地の近くの駅に、線路の形が無い（新幹線は入れていない）
 *  - 線路がつながっていない／出発地にいちばん近い駅が、範囲の中の駅そのもの（たどる線路が無い）
 * 「いちばん近い駅」は、線路の形がある駅のうちでいちばん近い駅（近い順に NEAR_TRY 駅まで見る）。
 */
export function railLegShape(net: RailNet, stations: Station[], leg: Extract<Leg, { kind: 'rail' }>): RailLegShape | null {
  const far = leg.stationEnd === 'to' ? leg.from : leg.to
  const st = leg.stationEnd === 'to' ? leg.to : leg.from
  if (distanceM(far.lat, far.lon, st.lat, st.lon) > RAIL_MAX_M) return null
  const goal = nodesNear(net, st.lat, st.lon)
  if (goal.length === 0) return null
  const near = stations
    .map((s) => ({ s, m: distanceM(far.lat, far.lon, s.lat, s.lon) }))
    .sort((x, y) => x.m - y.m)
    .slice(0, NEAR_TRY)
  let start: number[] = []
  let nearSt: Station | null = null
  for (const { s } of near) {
    start = nodesNear(net, s.lat, s.lon)
    if (start.length > 0) {
      nearSt = s
      break
    }
  }
  // 出発地にいちばん近い駅が、範囲の中の駅そのもの（たどる線路が無い）
  if (!nearSt || start.some((n) => goal.includes(n))) return null
  const path = shortest(net, start, goal)
  if (!path || path.length < 2) return null
  // 線路の線は、最寄り駅の位置から範囲の中の駅の位置まで（駅の位置は、路線ごとの位置をまとめた1点。線路の端とは少しずれる）
  const rail: [number, number][] = [[nearSt.lat, nearSt.lon], ...path, [st.lat, st.lon]]
  const access: [number, number][] = [
    [far.lat, far.lon],
    [nearSt.lat, nearSt.lon],
  ]
  const station = `${nearSt.name}駅`
  return leg.stationEnd === 'to' ? { station, access, rail } : { station, access: access.reverse(), rail: rail.reverse() }
}
