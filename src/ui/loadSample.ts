// 見本（サンプル／実例）を読み込む前の確認と、「自分で入力した内容があるか」の見分け。
// 読み込むと入力中の内容が置き換わるので、自分で入力した内容があるときだけ「消してよいか」を尋ねる。
// 白紙のとき、または見本を読み込んだまま変えていないときは尋ねない。
// 最初の画面（src/ui/intro.ts）も、同じ見分けでボタンを変える。

import { emptyService } from '../draft'
import { exampleService } from '../gtfs/example'
import { shiratakaService } from '../gtfs/shirataka.ts'
import { getState } from '../state'
import type { DemandService } from '../types'

/**
 * 比べる年。白紙とサンプルの中身は、作った日の年で変わる（運行期間が「その年の4月1日〜翌年3月31日」になる）。
 * 前の年に読み込んだまま残っていたものも「変えていない見本」と見分けられるように、
 * 今年のものに加えて、いまの入力の運行期間の年で作ったものとも比べる
 */
function yearsToCompare(sv: DemandService): number[] {
  const now = new Date().getFullYear()
  const y = Number(String(sv.areas[0]?.calendar?.startDate ?? '').slice(0, 4))
  return Number.isInteger(y) && y >= 2000 && y <= 2999 && y !== now ? [now, y] : [now]
}

/** 自分で入力した内容があるか（白紙・サンプル・実例のどれとも同じでなければ、ある） */
export function hasOwnInput(): boolean {
  const sv = getState().service
  const cur = JSON.stringify(sv)
  const same = (s: DemandService): boolean => JSON.stringify(s) === cur
  return !(same(shiratakaService()) || yearsToCompare(sv).some((y) => same(emptyService(y)) || same(exampleService(y))))
}

/** いまの入力が、今年の白紙そのものか（白紙にし直す必要があるかを見る） */
export function isBlankNow(): boolean {
  return JSON.stringify(getState().service) === JSON.stringify(emptyService())
}

/** 見本を読み込んでよいか。自分で入力した内容があるときだけ確認を出す */
export function confirmLoadSample(): boolean {
  return !hasOwnInput() || window.confirm('いまの入力は消えます。読み込みますか？')
}
