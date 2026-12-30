// デマンド交通と徒歩の区間の線を、道路に沿わせるための「道順の形」を取る
// （住民ページを Google マップで表示しているときだけ使う。地理院地図のときは呼ばない）。
//
// Maps JavaScript API の Routes ライブラリ（Route.computeRoutes）に2点を渡し、線の形（path）だけをもらう。
//   - 料金を抑えるため fields は path だけ。渋滞を考える設定（routingPreference）は付けない
//   - 同じ2点の結果は、ページを開いている間だけ覚えておき、呼び直さない（localStorage などには保存しない）
//   - 失敗（許可が無い・上限に達した・通信できない）したら、このページを開いている間はもう呼ばない。
//     呼び出し側は直線のまま描く。エラーは画面に出さず、console.warn に1回だけ出す
//   - 経路の探し方・時刻・所要時間には使わない（線の形だけ）。Google の経路は Google の地図の上にだけ描く
//
// 型パッケージ（@types/google.maps）は増やさず any で扱う。

import { gapi } from './gmaps.ts'

/** 'DRIVING'：デマンド交通（車の道順）／'WALKING'：徒歩 */
export type RoadMode = 'DRIVING' | 'WALKING'

export interface RoadPt {
  lat: number
  lng: number
}

/** 返事を待つ上限。これを過ぎたら失敗として直線のままにする */
const TIMEOUT_MS = 10000

/** 分かっている結果（null＝道が見つからない・失敗。直線のまま） */
const done = new Map<string, RoadPt[] | null>()
/** 問い合わせ中 */
const pending = new Map<string, Promise<RoadPt[] | null>>()
/** 一度失敗したら、このページを開いている間は呼ばない */
let disabled = false
let warned = false

function keyOf(from: RoadPt, to: RoadPt, mode: RoadMode): string {
  const f = (n: number): string => n.toFixed(5)
  return `${mode}:${f(from.lat)},${f(from.lng)}>${f(to.lat)},${f(to.lng)}`
}

function warnOnce(what: string, e?: unknown): void {
  if (warned) return
  warned = true
  console.warn(`道路に沿った線を出せませんでした（直線で表示します）：${what}`, e ?? '')
}

/** すでに分かっている結果。まだ問い合わせていなければ undefined */
export function roadPathKnown(from: RoadPt, to: RoadPt, mode: RoadMode): RoadPt[] | null | undefined {
  return done.get(keyOf(from, to, mode))
}

/**
 * 2点のあいだの道順の形。同じ2点は1回だけ問い合わせる。
 * 道が見つからない・失敗のときは null（呼び出し側は直線のまま）。
 */
export function fetchRoadPath(from: RoadPt, to: RoadPt, mode: RoadMode): Promise<RoadPt[] | null> {
  const key = keyOf(from, to, mode)
  if (done.has(key)) return Promise.resolve(done.get(key) ?? null)
  const waiting = pending.get(key)
  if (waiting) return waiting
  if (disabled) return Promise.resolve(null)
  const p = compute(from, to, mode).then((path) => {
    done.set(key, path)
    pending.delete(key)
    return path
  })
  pending.set(key, p)
  return p
}

/* eslint-disable @typescript-eslint/no-explicit-any */
async function compute(from: RoadPt, to: RoadPt, mode: RoadMode): Promise<RoadPt[] | null> {
  try {
    const g = gapi()
    const lib: any = await g.maps.importLibrary('routes')
    const Route: any = lib?.Route
    if (typeof Route?.computeRoutes !== 'function') throw new Error('Routes ライブラリが使えません')
    const res: any = await Promise.race([
      Route.computeRoutes({ origin: from, destination: to, travelMode: mode, fields: ['path'] }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('時間内に返事がありませんでした')), TIMEOUT_MS)),
    ])
    const raw: any[] = Array.from(res?.routes?.[0]?.path ?? [])
    const num = (v: any): number => (typeof v === 'function' ? v() : v)
    const path = raw.map((pt) => ({ lat: num(pt?.lat), lng: num(pt?.lng) })).filter((pt) => Number.isFinite(pt.lat) && Number.isFinite(pt.lng))
    if (path.length < 2) {
      // 道が見つからない。この2点は直線のまま（ほかの区間は引き続き問い合わせる）
      warnOnce('道が見つかりませんでした')
      return null
    }
    return path
  } catch (e) {
    // 許可が無い・上限に達した・通信できない など。このページを開いている間はもう呼ばない
    disabled = true
    warnOnce('問い合わせに失敗しました', e)
    return null
  }
}
