// 住民ページの検索バー：手元のデータ（デマンド交通の乗り場・降り場、近くのバス停、駅）から、名前で候補を探す。
// 通信はしない。読み（ふりがな）のデータは無いので、漢字の名前をひらがなで探すことはできない（それは Google の候補で探す）。

export interface LocalPlace {
  /** 1行目：名前（駅は「船引駅」のように「駅」を付けたもの） */
  name: string
  /** 2行目：何の場所か（「◯◯の乗り場」「◯◯の停留所」「駅」） */
  note: string
  lat: number
  lon: number
  /** 並べる順（小さいほうが先）。0＝デマンド交通の乗り場・降り場、1＝バス停、2＝駅 */
  kind: 0 | 1 | 2
  /** くらべるための形にした名前（1回作ったら覚えておく） */
  norm?: string
}

/** これより近い同じ名前の場所は、同じ場所とみなして1つにする（m） */
const SAME_PLACE_M = 300

/** くらべるための形：全角・半角をそろえ、小文字にし、空白を取り、カタカナをひらがなにする */
export function normalizeForSearch(s: string): string {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
}

function dist2(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const kx = Math.cos((a.lat * Math.PI) / 180) * 111320
  const dx = (a.lon - b.lon) * kx
  const dy = (a.lat - b.lat) * 110540
  return dx * dx + dy * dy
}

/**
 * 名前に query を含む場所を、最大 max 件。並びは、名前がぴったり同じ → 名前の先頭が同じ → 途中に含む の順で、
 * 同じなら 種類（乗り場・降り場 → バス停 → 駅）→ center に近い順。同じ名前で近い場所は1つにする。
 * query が2文字未満なら空。
 */
export function matchLocalPlaces(query: string, places: LocalPlace[], center: { lat: number; lon: number }, max: number): LocalPlace[] {
  const q = normalizeForSearch(query)
  if ([...q].length < 2) return []
  const hits: { p: LocalPlace; rank: number; d: number }[] = []
  for (const p of places) {
    const n = (p.norm ??= normalizeForSearch(p.name))
    const at = n.indexOf(q)
    if (at < 0) continue
    hits.push({ p, rank: n === q ? 0 : at === 0 ? 1 : 2, d: dist2(p, center) })
  }
  hits.sort((a, b) => a.rank - b.rank || a.p.kind - b.p.kind || a.d - b.d)
  const out: LocalPlace[] = []
  for (const h of hits) {
    if (out.length >= max) break
    const dup = out.some((o) => o.norm === h.p.norm && (o.kind === h.p.kind || dist2(o, h.p) <= SAME_PLACE_M * SAME_PLACE_M))
    if (!dup) out.push(h.p)
  }
  return out
}
