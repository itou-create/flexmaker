// 見本（サンプル／実例）を読み込む前の確認。
// 読み込むと入力中の内容が置き換わるので、自分で入力した内容があるときだけ「消してよいか」を尋ねる。
// 白紙のとき、または見本を読み込んだまま変えていないときは尋ねない。

import { emptyService } from '../draft'
import { exampleService } from '../gtfs/example'
import { shiratakaService } from '../gtfs/shirataka.ts'
import { getState } from '../state'

/** 自分で入力した内容があるか（白紙・サンプル・実例のどれとも同じでなければ、ある） */
export function hasOwnInput(): boolean {
  const cur = JSON.stringify(getState().service)
  return ![emptyService(), exampleService(), shiratakaService()].some((s) => JSON.stringify(s) === cur)
}

/** 見本を読み込んでよいか。自分で入力した内容があるときだけ確認を出す */
export function confirmLoadSample(): boolean {
  return !hasOwnInput() || window.confirm('いまの入力は消えます。読み込みますか？')
}
