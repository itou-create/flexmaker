// 住民ページの検索バー：Google の場所の候補（名前・住所・ひらがなから）を取り、選んだ候補の場所まで Google の地図を寄せる
// （Google マップで表示しているときだけ使う。地理院地図のときは呼ばない）。
//
// ■ Google から受け取った位置の使いみち（2026-12-30、伊藤さんの判断）
//   Google Maps Platform の利用規約 3.2.3(c) は、してはいけない例として、Places の緯度経度を「点が区域の中にあるか」の判定に
//   使うことを挙げている。そこで、Google の候補は「地図をその場所へ動かす」ことだけに使い、出発地・目的地は利用者が地図を押して決める。
//   Google から受け取った位置（location、viewport）を数字として読めるのは、このファイルの中だけ（spotPositions。外に出していない）。
//   このファイルの外に渡すのは、候補の名前と住所の文字（PlaceSuggestion）と、位置を持たない GoogleSpot だけで、位置を使うのは showSpotOnMap（Google の地図を寄せる・目印を置く）だけ。
//   区域の中かの判定、乗り場・駅・停留所までの距離、経路探し、Routes API への問い合わせ、保存には渡らない（渡せる形にしていない）。
//   このファイルに、位置を返す関数や、位置を引数にして外の関数を呼ぶ処理を足さないこと。
//
// Maps JavaScript API の Places ライブラリ（AutocompleteSuggestion / Place）を使う。
//   - 候補：fetchAutocompleteSuggestions に、打った文字・日本に限る指定・いま見ているエリアの中心（半径 30km を優先）を渡す
//   - 位置：選んだ候補の toPlace() に fetchFields を1回だけ呼ぶ。料金を抑えるため fields は location と viewport だけ
//   - セッショントークンは、打ち始めてから選ぶまで同じものを使い、選んだら新しくする（renewPlaceSession）
//   - 同じ文字の候補は、同じセッションの間だけ覚えておき、問い合わせ直さない。localStorage などには保存しない
//   - 失敗（許可が無い・上限に達した・通信できない）したら、このページを開いている間はもう呼ばない。
//     呼び出し側は手元のデータの候補だけを出す。エラーは画面に出さず、console.warn に1回だけ出す
//   - 経路の探し方・時刻・所要時間には使わない（場所を選ぶだけ）
//
// 型パッケージ（@types/google.maps）は増やさず any で扱う。

import { gapi } from './gmaps.ts'
import { placeView, type PlaceTarget } from './placeView.ts'

/* eslint-disable @typescript-eslint/no-explicit-any */

/** Google の候補1件。name は1行目（候補の mainText）、address は2行目（secondaryText。無いこともある） */
export interface PlaceSuggestion {
  readonly name: string
  readonly address: string
}

/** 候補に対応する、Google の候補そのもの（PlacePrediction）。場所を取るときに使う。このファイルの外には出さない */
const predictions = new WeakMap<PlaceSuggestion, any>()

declare const googleSpotBrand: unique symbol

/**
 * Google の候補から選んだ場所。**位置（緯度経度）は入っていない**（このファイルの中の spotPositions にだけ持つ）。
 * できるのは、showSpotOnMap で Google の地図をその場所へ寄せ、目印を置くことだけ。
 */
export interface GoogleSpot {
  readonly [googleSpotBrand]: true
  /** 候補の1行目（検索バーの欄に出す名前） */
  readonly name: string
  /** 情報の提供元（Google が返したときだけ。画面に出す決まり） */
  readonly attributions: readonly { provider: string; uri?: string }[]
}

/** 地図の上に置いた、選んだ場所の目印 */
export interface SpotMark {
  /** 目印を消す */
  remove(): void
}

/** Google から受け取った位置。このファイルの外には出さない（上の「使いみち」を参照） */
const spotPositions = new WeakMap<GoogleSpot, PlaceTarget>()

/**
 * 選んだ場所の目印：オレンジの輪。線の太さ weight、半径 radius、線の内と外に付ける白いふちの太さ edge（どれも px）。
 * Google の地図の施設の印や道の色にまぎれないように、薄くしない。中は空ける（その場所の様子が見え、
 * 中を塗った「乗りたい場所」「行き先」の丸（半径 10px）と見分けられる）
 */
const SPOT_RING = { color: '#e8701a', weight: 4, radius: 14, edge: 2 }

/** 返事を待つ上限。これを過ぎたら失敗として扱う */
const TIMEOUT_MS = 10000
/** 優先して探す範囲（いま見ているエリアの中心からの半径、m） */
const BIAS_RADIUS_M = 30000

/** 一度失敗したら、このページを開いている間は呼ばない */
let disabled = false
let warned = false
let lib: any = null
let token: any = null
/** いまのセッションで分かっている候補（打った文字 → 候補）。セッションを新しくしたら捨てる */
const known = new Map<string, PlaceSuggestion[]>()
/** いま問い合わせている文字（同じ文字を重ねて問い合わせない） */
const pending = new Map<string, Promise<PlaceSuggestion[] | null>>()

function fail(what: string, e?: unknown): void {
  disabled = true
  if (warned) return
  warned = true
  console.warn(`Google の場所の候補を使えませんでした（手元のデータの候補だけを出します）：${what}`, e ?? '')
}

function withTimeout<T>(p: Promise<T>): Promise<T> {
  return Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error('時間内に返事がありませんでした')), TIMEOUT_MS))])
}

async function placesLib(): Promise<any> {
  if (lib) return lib
  const l: any = await gapi().maps.importLibrary('places')
  if (typeof l?.AutocompleteSuggestion?.fetchAutocompleteSuggestions !== 'function' || typeof l?.AutocompleteSessionToken !== 'function') {
    throw new Error('Places ライブラリが使えません')
  }
  lib = l
  return l
}

const textOf = (v: any): string => (v == null ? '' : String(v.text ?? v))

/** Google の候補を使えなくなったか（一度失敗した） */
export function placeSuggestDisabled(): boolean {
  return disabled
}

/** いまのセッションですでに分かっている候補。まだ問い合わせていなければ undefined */
export function placeSuggestionsKnown(input: string): PlaceSuggestion[] | undefined {
  return known.get(input)
}

/**
 * 打った文字から、Google の場所の候補を取る。同じ文字は、同じセッションの間は1回だけ問い合わせる。
 * 失敗のときは null（呼び出し側は手元のデータの候補だけを出す）。
 */
export function fetchPlaceSuggestions(input: string, center: { lat: number; lng: number }): Promise<PlaceSuggestion[] | null> {
  const hit = known.get(input)
  if (hit) return Promise.resolve(hit)
  if (disabled) return Promise.resolve(null)
  const asking = pending.get(input)
  if (asking) return asking
  const p = withTimeout(
    (async (): Promise<PlaceSuggestion[]> => {
      const l = await placesLib()
      if (!token) token = new l.AutocompleteSessionToken()
      const asked = token
      const res: any = await l.AutocompleteSuggestion.fetchAutocompleteSuggestions({
        input,
        sessionToken: asked,
        language: 'ja',
        region: 'jp',
        includedRegionCodes: ['jp'],
        locationBias: { center, radius: BIAS_RADIUS_M },
      })
      const out: PlaceSuggestion[] = []
      for (const s of Array.from((res?.suggestions ?? []) as any[])) {
        const pr = s?.placePrediction
        if (!pr || typeof pr.toPlace !== 'function') continue
        const name = textOf(pr.mainText) || textOf(pr.text)
        if (!name) continue
        const sug: PlaceSuggestion = { name, address: textOf(pr.secondaryText) }
        predictions.set(sug, pr)
        out.push(sug)
      }
      // 返事を待つ間にセッションが新しくなっていたら、覚えない（前のセッションの候補を、次のセッションで使わない）
      if (asked === token) known.set(input, out)
      return out
    })(),
  )
    .catch((e: unknown) => {
      // 許可が無い・上限に達した・通信できない など。このページを開いている間はもう呼ばない
      fail('問い合わせに失敗しました', e)
      return null
    })
    .finally(() => {
      if (pending.get(input) === p) pending.delete(input)
    })
  pending.set(input, p)
  return p
}

/**
 * 選んだ候補の場所を取る。位置（と、周囲が入る範囲）を1回だけ問い合わせ、このファイルの中にだけ持つ。
 * 返すのは位置を持たない GoogleSpot。失敗のときは null（以後、Google の候補は使わない）。
 * 位置の問い合わせでセッションが終わるので、呼んだあとは renewPlaceSession() で新しくする。
 */
export async function fetchPlaceSpot(s: PlaceSuggestion): Promise<GoogleSpot | null> {
  try {
    const prediction = predictions.get(s)
    if (!prediction) throw new Error('候補がありません')
    const place: any = prediction.toPlace()
    await withTimeout(Promise.resolve(place.fetchFields({ fields: ['location', 'viewport'] })))
    const num = (v: any): number => (typeof v === 'function' ? Number(v()) : Number(v))
    const loc = place.location
    const lat = loc ? num(loc.lat) : NaN
    const lon = loc ? num(loc.lng) : NaN
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw new Error('位置がありません')
    let viewport: PlaceTarget['viewport']
    const vp = place.viewport
    if (vp && typeof vp.getSouthWest === 'function' && typeof vp.getNorthEast === 'function') {
      const sw = vp.getSouthWest()
      const ne = vp.getNorthEast()
      const b = { south: num(sw?.lat), west: num(sw?.lng), north: num(ne?.lat), east: num(ne?.lng) }
      if (Object.values(b).every(Number.isFinite)) viewport = b
    }
    const attributions: { provider: string; uri?: string }[] = []
    for (const a of Array.from((place.attributions ?? []) as any[])) {
      if (a?.provider) attributions.push({ provider: String(a.provider), uri: a.providerURI ? String(a.providerURI) : undefined })
    }
    const spot = Object.freeze({ name: s.name, attributions: Object.freeze(attributions) }) as unknown as GoogleSpot
    spotPositions.set(spot, { lat, lon, viewport })
    return spot
  } catch (e) {
    fail('場所の位置を取れませんでした', e)
    return null
  }
}

/**
 * Google の地図を、選んだ場所の周囲が分かる大きさまで寄せ、その場所に目印（SPOT_RING）を置く。
 * Google から受け取った位置を使うのは、ここだけ（地図の中心・拡大と、目印の位置）。
 * 目印はクリックを受け取らない（目印の上を押しても、地図を押したのと同じになる）。場所が決まったら remove() で消す。
 * width・height は地図の大きさ、pad は印や凡例のために空けておく余白（px）。
 */
export function showSpotOnMap(
  map: any,
  spot: GoogleSpot,
  frame: { width: number; height: number; pad: { top: number; right: number; bottom: number; left: number } },
): SpotMark | null {
  const pos = spotPositions.get(spot)
  if (!pos || !map) return null
  const v = placeView(pos, frame.width, frame.height, frame.pad)
  map.setZoom(v.zoom)
  map.setCenter({ lat: v.lat, lng: v.lon })
  const g = gapi()
  // 白いふちは、太い白い輪の上にオレンジの輪を重ねて作る（丸の印には線を1本しか引けないため）。どちらもクリックを受け取らない
  const ring = (strokeColor: string, strokeWeight: number, zIndex: number): any =>
    new g.maps.Marker({
      map,
      position: { lat: pos.lat, lng: pos.lon },
      clickable: false,
      zIndex,
      icon: { path: g.maps.SymbolPath.CIRCLE, scale: SPOT_RING.radius, fillOpacity: 0, strokeColor, strokeOpacity: 1, strokeWeight },
    })
  const rings = [ring('#ffffff', SPOT_RING.weight + SPOT_RING.edge * 2, 4), ring(SPOT_RING.color, SPOT_RING.weight, 5)]
  return { remove: () => rings.forEach((m) => m.setMap(null)) }
}

/** セッションを新しくする（候補を選んだあとに呼ぶ）。覚えていた候補も捨てる */
export function renewPlaceSession(): void {
  token = null
  known.clear()
  pending.clear()
}
