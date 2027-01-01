// 線路の形（public/data/rail-lines.json。scripts/build-rail-lines.mjs が国土数値情報の鉄道データから作る）をたどって、
// 鉄道の区間を、直線ではなく線路の形に沿った線にする（check.ts から使う）。使うのは2か所：
//   - 「途中までの案内」の鉄道などの区間（railLegShape。時刻表が無く、乗る路線も調べていない。いちばん短い道をたどるだけ）
//   - 時刻表にある鉄道の便で、走る道筋（shapes.txt）が無いもの（railStopsPath。その便が停まる駅を、順にたどる）
// 時刻は扱わない。線は「線路の目安」。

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
 * from のどれかの節点から to のどれかの節点まで、線路の上をたどっていちばん短い道（path。[緯度, 経度] の列）と、
 * 着いた節点（end）、たどった長さ（m。乗りかえの遠回りぶんを含む）。
 * つながっていなければ null。乗りかえは RAIL_TRANSFER_M の遠回りとして数える（buildRailNet で長さに足してある）
 */
function shortest(net: RailNet, from: number[], to: number[]): { path: [number, number][]; end: number; m: number } | null {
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
  return { path: out, end, m: dist[end] }
}

/**
 * 出発地（逆向きなら行き先）から最寄り駅までの直線が、この距離（m）を超えるときは、歩く区間として案内しない
 * （「◯◯駅までは歩く道」と書かず、地図の線も「歩く」の点線にしない。車やバスなどで行く区間として、細い灰色の直線で描く）
 */
export const ACCESS_WALK_MAX_M = 2000

/**
 * 出発地（逆向きなら行き先）から最寄り駅までの直線が、この距離（m）以内なら、もう駅にいるものとして扱う
 * （出発地に駅そのものを選んだとき。「◯◯駅までは歩く道」と書かず、地図の短い「歩く」の線も出さない）
 */
export const ACCESS_NEAR_M = 100

/** railLegShape の結果。2本の線は区間の向きの順（'to'：access → rail／'from'：rail → access）で、最寄り駅の位置でつながる */
export interface RailLegShape {
  /** 最寄り駅（範囲の外の側にいちばん近い、線路の形がある駅）の名前。「赤湯駅」 */
  station: string
  /**
   * 出発地〜最寄り駅（逆向きは、最寄り駅〜行き先）の2点。駅への行き方は調べていない
   * （地図では、accessM が ACCESS_WALK_MAX_M 以内なら「歩く」の線、超えるなら細い灰色の直線で描く）
   */
  access: [number, number][]
  /** 出発地（逆向きは行き先）から最寄り駅までの直線の距離（m） */
  accessM: number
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
  const path = shortest(net, start, goal)?.path
  if (!path || path.length < 2) return null
  // 線路の線は、最寄り駅の位置から範囲の中の駅の位置まで（駅の位置は、路線ごとの位置をまとめた1点。線路の端とは少しずれる）
  const rail: [number, number][] = [[nearSt.lat, nearSt.lon], ...path, [st.lat, st.lon]]
  const access: [number, number][] = [
    [far.lat, far.lon],
    [nearSt.lat, nearSt.lon],
  ]
  const station = `${nearSt.name}駅`
  const accessM = distanceM(far.lat, far.lon, nearSt.lat, nearSt.lon)
  return leg.stationEnd === 'to' ? { station, access, accessM, rail } : { station, access: access.reverse(), accessM, rail: rail.reverse() }
}

/**
 * たどった道が、2つの駅の直線距離のこの倍数に、この長さ（m）を足したものより長ければ、たどれなかったことにする
 * （別の路線を大回りした線を、その便の線として描かないため。となりの駅どうしなら、ふつうは 1.5 倍に収まる）
 */
const TRACE_MAX_RATIO = 3
const TRACE_MAX_EXTRA_M = 1000

/**
 * 時刻表にある鉄道の便の区間を地図に描く線。便が停まる駅の位置（[緯度, 経度]。乗る駅から降りる駅まで、停まる順）を受けて、
 * となりどうしの駅ごとに、線路の上をたどっていちばん短い道をつなぐ（走る道筋 shapes.txt が無い鉄道に使う）。
 * たどれない区間（駅の近く RAIL_SNAP_M 以内に線路の形が無い・線路がつながっていない・たどった道が遠回りすぎる）は、
 * いままでどおり、その2つの駅を直線で結ぶ。線の両端は、時刻表の駅の位置（乗る・降りる印の位置）に合わせる。
 * traced は線路をたどれた区間の数、straight は直線で結んだ区間の数。
 */
export function railStopsPath(net: RailNet, stops: [number, number][]): { path: [number, number][]; traced: number; straight: number } {
  const path: [number, number][] = []
  let traced = 0
  let straight = 0
  if (stops.length === 0) return { path, traced, straight }
  path.push(stops[0])
  /** 前の区間で着いた節点。次の区間は、ここから先をたどる（駅の中で線が飛ばないように） */
  let at: number | null = null
  for (let i = 1; i < stops.length; i++) {
    const [a, b] = [stops[i - 1], stops[i]]
    const to = nodesNear(net, b[0], b[1])
    const direct = distanceM(a[0], a[1], b[0], b[1])
    const ok = (x: ReturnType<typeof shortest>): x is NonNullable<ReturnType<typeof shortest>> =>
      !!x && x.path.length >= 2 && x.m <= direct * TRACE_MAX_RATIO + TRACE_MAX_EXTRA_M
    let r: ReturnType<typeof shortest> = at !== null && to.length > 0 ? shortest(net, [at], to) : null
    // 前の区間で着いた節点からはたどれないとき（駅の中で線路が分かれている、など）は、駅の位置の近くの節点から探し直す
    if (!ok(r)) {
      const from = nodesNear(net, a[0], a[1])
      r = from.length > 0 && to.length > 0 ? shortest(net, from, to) : null
    }
    if (ok(r)) {
      for (const p of r.path) path.push(p)
      at = r.end
      traced++
    } else {
      // たどれない：2つの駅を直線で結ぶ（次の区間は、駅の位置から探し直す）
      path.push(b)
      at = null
      straight++
    }
  }
  const last = stops[stops.length - 1]
  const tail = path[path.length - 1]
  if (tail[0] !== last[0] || tail[1] !== last[1]) path.push(last)
  return { path, traced, straight }
}
