// 時間帯をつなげる決まり（ここ1か所）。
// 「いつ走っている？」の表示（viewText.ts の windowsText。住民ページ・チラシ・待合所の画面）と、
// 乗りつぎ検索（transit/timetable.ts の addFlexView。検索・「駅に着く時刻」からの計算・「この日に乗れる時間」）で共用する。
//
// つなげるのは、すき間なく続いていて（前の終わり＝次の始まり）、予約の締切（種類・何分前・何日前・何時まで）も同じ時間帯だけ。
// 白鷹町のように 8:00〜9:00、9:00〜10:00 … と1時間ごとに分けてあるデータでも、時間帯の境目（9:00、10:00 …）をまたぐ移動を
// 1回の乗車として扱えるようにするため。データ（zip）は、時間帯1つずつのまま。

import type { ViewBooking } from './gtfs/flexReader.ts'

/** 予約の締切（種類・何分前・何日前・何時まで）。同じなら同じ文字になる。説明文・電話番号などは見ない */
export function deadlineKey(b: ViewBooking | undefined): string {
  return b ? [b.type, b.durationMin ?? '', b.startDay ?? '', b.lastDay ?? '', b.lastTime ?? ''].join('|') : ''
}

/**
 * 時間帯を早い順に並べ、前の時間帯の終わりと次の時間帯の始まりが同じで、締切（keyOf）も同じものを、1つの組にまとめる。
 * 返すのは組の列（組の中は早い順。1つだけの組もある）。組の始まりは先頭の時間帯の始まり、終わりは最後の時間帯の終わり。
 * すき間のある時間帯・重なっている時間帯・締切の違う時間帯は、別の組のまま。
 */
export function joinWindows<T>(ws: readonly T[], startOf: (w: T) => number, endOf: (w: T) => number, keyOf: (w: T) => string): T[][] {
  const sorted = ws.map((w, i) => ({ w, i })).sort((x, y) => startOf(x.w) - startOf(y.w) || x.i - y.i)
  const out: T[][] = []
  for (const { w } of sorted) {
    const group = out[out.length - 1]
    if (group && endOf(group[group.length - 1]) === startOf(w) && keyOf(group[0]) === keyOf(w)) group.push(w)
    else out.push([w])
  }
  return out
}
