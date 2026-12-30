// 住民ページ：検索バーの候補から選んだ場所の、周囲が分かる大きさまで地図を寄せるときの、中心と拡大の計算。
// Google マップでも地理院地図でも同じ（どちらも、拡大 z のとき全体が 256×2^z px のメルカトル図法）。

/** 候補から選んだ場所に寄せるときの、いちばん大きい拡大（寄りすぎない大きさ）。周囲の範囲が無い場所（駅・停留所など）はこの大きさ */
export const PLACE_ZOOM = 16

/** 寄せる場所。viewport は、その場所の周囲が入る範囲（無いこともある） */
export interface PlaceTarget {
  lat: number
  lon: number
  viewport?: { south: number; west: number; north: number; east: number }
}

/** メルカトル図法での位置（0〜1） */
const mercX = (lon: number): number => (lon + 180) / 360
const mercY = (lat: number): number => {
  const sin = Math.sin((lat * Math.PI) / 180)
  return 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)
}
const mercLat = (y: number): number => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI

/**
 * 場所を見せる、地図の中心と拡大。
 * 周囲の範囲（viewport）があれば、それと場所の点が、余白を除いた中に入るいちばん大きい拡大（PLACE_ZOOM まで）。無ければ PLACE_ZOOM。
 * 余白が上下左右でちがうぶん、中心をずらす（上の余白が大きければ、場所は地図のまん中より下に来る）
 */
export function placeView(
  p: PlaceTarget,
  w: number,
  h: number,
  pad: { top: number; right: number; bottom: number; left: number },
): { lat: number; lon: number; zoom: number } {
  let zoom = PLACE_ZOOM
  let cx = mercX(p.lon)
  let cy = mercY(p.lat)
  const vp = p.viewport
  if (vp) {
    const x0 = Math.min(mercX(vp.west), cx)
    const x1 = Math.max(mercX(vp.east), cx)
    const y0 = Math.min(mercY(vp.north), cy)
    const y1 = Math.max(mercY(vp.south), cy)
    const availW = Math.max(1, w - pad.left - pad.right)
    const availH = Math.max(1, h - pad.top - pad.bottom)
    const fit = Math.floor(Math.log2(Math.min(availW / (256 * Math.max(x1 - x0, 1e-9)), availH / (256 * Math.max(y1 - y0, 1e-9)))))
    zoom = Math.max(3, Math.min(PLACE_ZOOM, fit))
    cx = (x0 + x1) / 2
    cy = (y0 + y1) / 2
  }
  const size = 256 * 2 ** zoom
  return {
    lat: mercLat(cy - (pad.top - pad.bottom) / 2 / size),
    lon: (cx - (pad.left - pad.right) / 2 / size) * 360 - 180,
    zoom,
  }
}
