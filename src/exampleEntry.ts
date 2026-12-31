// 実例（白鷹町の見本データ。src/gtfs/shirataka.ts）を、住民ページ・チラシ・待合所の画面で出すための入口。
// 3つの画面とも、アドレスの後ろに #shirataka を付けて開く（check.html#shirataka・flyer.html#shirataka・signage.html#shirataka）。
// 前の実例の入口（#tamura）で開かれたときは、#shirataka に切りかえる（前に配ったリンクが切れないように）。

import { normalizeView, readFlexFiles, type FlexView } from './gtfs/flexReader.ts'
import { buildFlexFiles } from './gtfs/flexWriter.ts'
import { SHIRATAKA_INFO_URL, shiratakaService } from './gtfs/shirataka.ts'

export const EXAMPLE_HASH = '#shirataka'
const OLD_EXAMPLE_HASH = '#tamura'

/** 実例の入口で開かれたか。前の入口（#tamura）のときは、アドレスの後ろを #shirataka に書きかえてから答える */
export function openedAsExample(): boolean {
  if (location.hash === OLD_EXAMPLE_HASH) history.replaceState(null, '', EXAMPLE_HASH)
  return location.hash === EXAMPLE_HASH
}

/** 実例を、作成画面で作ったデータと同じ道筋（書き出し → 読み込み）で、表示用の形にする */
export function exampleView(): FlexView {
  return normalizeView(readFlexFiles(buildFlexFiles(shiratakaService())))
}

/** 実例を出す画面（住民ページ・チラシ・待合所の画面）に、読める大きさで出す注意書き */
export const EXAMPLE_NOTICE = '見本です。町の公式の案内ではありません。電話番号も見本です'
/** 町のページ（注意書きのそばに、リンクを出す） */
export const EXAMPLE_INFO_URL = SHIRATAKA_INFO_URL
export const EXAMPLE_INFO_LABEL = '白鷹町のページ'
/** 実例の名前（見出し・タブの名前） */
export const EXAMPLE_TOWN = '白鷹町'
export const EXAMPLE_SERVICE = '白鷹町デマンドタクシー'
