// 「既存の Flex を読み込む」で「住民ページで見るだけにする」を選んで、住民ページ（check.html#open）へ移るとき、どの画面から来たかの印。
// 住民ページの戻るリンクを「来た画面」に戻すために使う（最初の画面から来た → 最初の画面、作成画面のメニューから来た → 入力の続き）。
// アドレス（check.html#open）は変えないので、印はこのタブの sessionStorage に置く（タブを閉じると消える。どこにも送らない）。

const KEY = 'flexmaker:openFrom'

export type OpenFrom = 'first' | 'editor'

/** 移る直前に呼ぶ。保存できない環境では、何もしない（戻るリンクは「最初の画面に戻る」になる） */
export function markOpenFrom(from: OpenFrom): void {
  try {
    sessionStorage.setItem(KEY, from)
  } catch {
    /* 印が置けなくても、画面の動作は止めない */
  }
}

/**
 * 作成画面のメニューから来たか。印が無い・読めないとき、アドレスを直接開いたときは false（最初の画面から来たものとして扱う）。
 * 印は前に置いたものが残っていることがあるので、このサイトの中から移ってきたときだけ使う（アドレスを直接開いたときは、来た元が空になる）
 */
export function cameFromEditor(): boolean {
  try {
    if (sessionStorage.getItem(KEY) !== 'editor') return false
    return document.referrer !== '' && new URL(document.referrer).origin === location.origin
  } catch {
    return false
  }
}
