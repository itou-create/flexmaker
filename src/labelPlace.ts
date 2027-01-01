// 地図の上に出す名前の札（「乗りつぎ：荒砥駅」）を、ほかの印・札・凡例に重ならない向きに置くための計算。
// 画面の px だけを扱う（Google マップでも地理院地図でも同じ計算を使う。check.ts の placeXferLabels から呼ぶ）。

/** 画面の上の四角（左上の位置と大きさ。px） */
export interface Box {
  x: number
  y: number
  w: number
  h: number
}

/** 重ねたくないもの。light を付けたもの（乗り場の丸。数が多くて、よけきれないことがある）は、ほかが同じときにだけ数える */
export interface Obstacle extends Box {
  light?: boolean
}

function overlap(a: Box, b: Box): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
  return w > 0 && h > 0 ? w * h : 0
}

/**
 * 札を置く場所を決める。
 *  anchor：札を付ける印の中心／size：札の大きさ／clear：印の中心から札までに空ける距離（印の半径＋すき間）／
 *  obstacles：重ねたくないもの（ほかの印・札・凡例）／frame：地図の大きさ
 * 下・上・右・左・ななめ4つの順に試し、重なる面積（地図からはみ出す分は2倍に数える）がいちばん小さい向きを選ぶ。
 * 同じなら、light の付いたものと重なる面積が小さい向き。それも同じなら、先に試した向き。
 * 返すのは、印の中心から札の中心までのずれと、札の四角
 */
export function placeLabel(
  anchor: { x: number; y: number },
  size: { w: number; h: number },
  clear: number,
  obstacles: Obstacle[],
  frame: { w: number; h: number },
): { dx: number; dy: number; box: Box } {
  const ax = clear + size.w / 2
  const ay = clear + size.h / 2
  // ななめは、印の角に寄せる（まっすぐ横・まっすぐ縦より、印に近い。印を囲む四角には入らない近さ）
  const kx = clear * 0.8 + size.w / 2
  const ky = clear * 0.8 + size.h / 2
  const tries: [number, number][] = [
    [0, ay],
    [0, -ay],
    [ax, 0],
    [-ax, 0],
    [kx, ky],
    [-kx, ky],
    [kx, -ky],
    [-kx, -ky],
  ]
  let best: { dx: number; dy: number; box: Box } | null = null
  let bestCost = Infinity
  let bestLight = Infinity
  for (const [dx, dy] of tries) {
    const box: Box = { x: anchor.x + dx - size.w / 2, y: anchor.y + dy - size.h / 2, w: size.w, h: size.h }
    const inside = overlap(box, { x: 0, y: 0, w: frame.w, h: frame.h })
    let cost = (size.w * size.h - inside) * 2
    let light = 0
    for (const o of obstacles) {
      if (o.light) light += overlap(box, o)
      else cost += overlap(box, o)
    }
    if (cost < bestCost - 0.5 || (cost < bestCost + 0.5 && light < bestLight - 0.5)) {
      bestCost = cost
      bestLight = light
      best = { dx, dy, box }
    }
  }
  return best!
}
