// 住民ページの検索バー：Google の場所の候補（名前・住所・ひらがなから）と、選んだ候補の位置を取る
// （Google マップで表示しているときだけ使う。地理院地図のときは呼ばない）。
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

/* eslint-disable @typescript-eslint/no-explicit-any */

/** Google の候補1件。name は1行目（候補の mainText）、address は2行目（secondaryText。無いこともある） */
export interface PlaceSuggestion {
  name: string
  address: string
  /** 位置を取るときに使う、Google の候補そのもの（PlacePrediction） */
  prediction: any
}

/** 選んだ候補の位置。viewport は、その場所の周囲が入る範囲（無いこともある） */
export interface PlaceLocation {
  lat: number
  lon: number
  viewport?: { south: number; west: number; north: number; east: number }
  /** 情報の提供元（Google が返したときだけ。画面に出す決まり） */
  attributions: { provider: string; uri?: string }[]
}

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
        out.push({ name, address: textOf(pr.secondaryText), prediction: pr })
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
 * 選んだ候補の位置（と、周囲が入る範囲）を取る。1回だけ問い合わせる。失敗のときは null（以後、Google の候補は使わない）。
 * 位置の問い合わせでセッションが終わるので、呼んだあとは renewPlaceSession() で新しくする。
 */
export async function fetchPlaceLocation(s: PlaceSuggestion): Promise<PlaceLocation | null> {
  try {
    const place: any = s.prediction.toPlace()
    await withTimeout(Promise.resolve(place.fetchFields({ fields: ['location', 'viewport'] })))
    const num = (v: any): number => (typeof v === 'function' ? Number(v()) : Number(v))
    const loc = place.location
    const lat = loc ? num(loc.lat) : NaN
    const lon = loc ? num(loc.lng) : NaN
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw new Error('位置がありません')
    let viewport: PlaceLocation['viewport']
    const vp = place.viewport
    if (vp && typeof vp.getSouthWest === 'function' && typeof vp.getNorthEast === 'function') {
      const sw = vp.getSouthWest()
      const ne = vp.getNorthEast()
      const b = { south: num(sw?.lat), west: num(sw?.lng), north: num(ne?.lat), east: num(ne?.lng) }
      if (Object.values(b).every(Number.isFinite)) viewport = b
    }
    const attributions: PlaceLocation['attributions'] = []
    for (const a of Array.from((place.attributions ?? []) as any[])) {
      if (a?.provider) attributions.push({ provider: String(a.provider), uri: a.providerURI ? String(a.providerURI) : undefined })
    }
    return { lat, lon, viewport, attributions }
  } catch (e) {
    fail('場所の位置を取れませんでした', e)
    return null
  }
}

/** セッションを新しくする（候補を選んだあとに呼ぶ）。覚えていた候補も捨てる */
export function renewPlaceSession(): void {
  token = null
  known.clear()
  pending.clear()
}
