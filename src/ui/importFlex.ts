// 「既存の Flex を読み込む」：選んだ zip（GTFS-Flex）を、作成画面の入力欄と地図に入れて、続きから直せるようにする。
// 入口は3つ：最初の画面のボタン（src/ui/intro.ts）、作成画面の上のメニュー（src/ui/panel.ts）、
// 作成画面に zip を落とす（パソコン。このファイルの下のほう）。どれも住民ページには移らず、その場でファイルを選ぶ。
//
// 流れ（importFlexZip）：
//   1. zip を読む（src/openZip.ts。大きさの上限、デマンド交通のデータかどうか。中身を信用しない）。
//      読めなければ、その場に「「◯◯」は読めませんでした。（理由）。このツールの「zip を出す」で保存したファイルを選んでください。」
//   2. 入力に戻す（src/gtfs/flexImport.ts）
//   3. 作成画面に入りきらないものがあれば、短い言葉で並べて、選んでもらう（黙って捨てない）：
//      「このまま作成画面に読み込む」「住民ページで見るだけにする」「やめる」。入れられる所が1つも無ければ、後ろの2つだけ
//   4. 自分で入力した内容があるときは、見本を読み込むときと同じ確認（いまの入力は消えます）。やめたら、入力はそのまま。
//      確認は、zip が読めると分かってから出す
//   5. 入力に入れる。最初の画面は閉じ、地図は読み込んだデータの全体に合わせ、作成画面のいちばん上に
//      「◯◯のデータを読み込みました。直したら「zip を出す」で保存してください」を出す（閉じられる）
// 読み込んだものは、ほかの入力と同じ扱い（自動保存される。「住民ページで見る」「チラシ」「リンクを作る」もそのまま使える）。
//
// ファイルの名前と、zip の中の名前・文字は、textContent で出す（HTML にしない）。
// パネルに出す知らせ（importNotice）は、panel.ts が esc を通して出す。

import { importFlexFiles, type FlexImport } from '../gtfs/flexImport.ts'
import type { FlexView } from '../gtfs/flexReader.ts'
import { OPEN_ZIP_ERROR_TEXT, handOverView, readFlexZipFiles } from '../openZip.ts'
import { markOpenFrom, type OpenFrom } from '../openFrom'
import { setState } from '../state'
import { confirmLoadSample } from './loadSample'
import { fitToAll } from './map'

/** 読めなかったときに、理由のあとに出す文（住民ページの入口 check.html#open と同じ） */
const PICK_HINT = 'このツールの「zip を出す」で保存したファイルを選んでください。'

/** 作成画面のいちばん上に出す知らせ。loaded：読み込めた／error：読めなかった／busy：読んでいる途中 */
export interface ImportNotice {
  kind: 'loaded' | 'error' | 'busy'
  text: string
}

let notice: ImportNotice | null = null

/** 作成画面のいちばん上に出す知らせ（無ければ null）。描くのは panel.ts */
export function importNotice(): ImportNotice | null {
  return notice
}

/**
 * 知らせを消す（画面は描き直さない）。「×」で閉じたときと、入力がまるごと入れ替わるとき
 * （見本を読み込む・白紙にする・リンクを読み込む・自動保存を読み直す）に呼ぶ
 */
export function clearImportNotice(): void {
  notice = null
}

/** 最初の画面（src/ui/intro.ts）・パネル（src/ui/panel.ts）とのやりとり。main.ts が渡す（このファイルから、その2つを読み込まないため） */
interface Hooks {
  /** 最初の画面（使い方）が出ているか */
  introOpen(): boolean
  /** 最初の画面を閉じる */
  closeIntro(): void
  /** 最初の画面の「既存の Flex を読み込む」の下に、文を出す（空なら消す） */
  introMessage(text: string): void
  /** パネルを描き直す（いちばん上の知らせを出す・消す。入力は変えないので、自動保存もしない） */
  refreshPanel(): void
}

let hooks: Hooks
let input: HTMLInputElement
let busy = false
let dialogOpen = false

export function mountImportFlex(h: Hooks): void {
  hooks = h
  // ファイルを選ぶ窓を開くための、見えない入力欄（画面は描き直されるので、body に1つだけ置く）
  input = document.createElement('input')
  input.type = 'file'
  input.id = 'flex-zip-input'
  input.accept = '.zip,application/zip,application/x-zip-compressed'
  input.hidden = true
  document.body.appendChild(input)
  input.addEventListener('change', () => {
    const file = input.files?.[0]
    // 同じファイルを続けて選んでも change が起きるように、空に戻しておく
    input.value = ''
    if (file) void importFlexZip(file)
  })

  // パソコン：作成画面（最初の画面の上でも）に zip を落としても読み込む。
  // zip でないファイル（区域の GeoJSON など）には触らない（いままでどおり、ブラウザに任せる）。
  // dragover を止めるのは、落とせるようにするため。落とす前はファイルの名前が分からないので、種類が zip か、種類の分からないファイルのときだけ止める
  window.addEventListener('dragover', (e) => {
    const items = Array.from(e.dataTransfer?.items ?? [])
    if (items.some((it) => it.kind === 'file' && (it.type === '' || /zip/i.test(it.type)))) e.preventDefault()
  })
  window.addEventListener('drop', (e) => {
    const file = e.dataTransfer?.files?.[0]
    if (!file || !isZipFile(file)) return
    e.preventDefault()
    void importFlexZip(file)
  })
}

function isZipFile(file: File): boolean {
  return /\.zip$/i.test(file.name) || /zip/i.test(file.type)
}

/** ファイルを選ぶ窓を開く（ボタンを押したときに呼ぶ。住民ページには移らない） */
export function pickFlexZip(): void {
  if (busy || dialogOpen) return
  input.click()
}

/** その場に文を出す：最初の画面が出ていれば、そのボタンの下。出ていなければ、作成画面のいちばん上 */
function say(inIntro: boolean, n: ImportNotice | null): void {
  if (inIntro) {
    hooks.introMessage(n ? n.text : '')
    return
  }
  notice = n
  hooks.refreshPanel()
  if (n) document.getElementById('panel')?.scrollTo({ top: 0 })
}

/** 選ばれた（落とされた）ファイルを読んで、作成画面に入れる */
export async function importFlexZip(file: File): Promise<void> {
  if (busy || dialogOpen) return
  busy = true
  // 最初の画面から来たか、作成画面から来たか（文を出す場所と、住民ページから戻る先が変わる）
  const inIntro = hooks.introOpen()
  try {
    say(inIntro, { kind: 'busy', text: '読み込んでいます…' })
    const r = await readFlexZipFiles(file)
    if ('error' in r) {
      const name = file.name.length > 60 ? `${file.name.slice(0, 60)}…` : file.name
      say(inIntro, { kind: 'error', text: `「${name}」は読めませんでした。${OPEN_ZIP_ERROR_TEXT[r.error]}。${PICK_HINT}` })
      return
    }
    const imp = importFlexFiles(r.files, r.names)
    say(inIntro, null)

    // 作成画面に入りきらないものがあるとき：何が入らないかを並べて、選んでもらう
    if (imp.notes.length > 0 || !imp.service) {
      const choice = await askChoice(file.name, imp)
      if (choice === 'view') {
        viewOnly(r.view, inIntro ? 'first' : 'editor')
        return
      }
      if (choice !== 'load') return
    }
    if (!imp.service) return

    // 自分で入力した内容があるときは、消してよいか聞く（見本を読み込むときと同じ確認）。やめたら、入力はそのまま
    if (!confirmLoadSample()) return

    const name = imp.service.agency.name.trim().slice(0, 60)
    notice = { kind: 'loaded', text: `${name ? `${name}の` : ''}データを読み込みました。直したら「zip を出す」で保存してください` }
    setState({ service: imp.service, activeArea: 0, draftPolygon: [], mapMode: 'none', issues: null })
    fitToAll()
    hooks.closeIntro()
    document.getElementById('panel')?.scrollTo({ top: 0 })
  } finally {
    busy = false
  }
}

/**
 * 「住民ページで見るだけにする」：読んだ表示用の形を、住民ページの入口（check.html#open）に渡して、同じタブで移る。
 * 戻るリンクが、来た画面に戻るように、来た元の印を置く。作成画面から来たときは、ブラウザの「戻る」でも続きが出るように #back を付ける
 */
function viewOnly(view: FlexView, from: OpenFrom): void {
  handOverView(view)
  markOpenFrom(from)
  if (from === 'editor') history.replaceState(null, '', `${location.pathname}${location.search}#back`)
  location.assign('check.html#open')
}

type Choice = 'load' | 'view' | 'cancel'

/** 作成画面に入りきらないものを並べて、どうするかを選んでもらう */
function askChoice(fileName: string, imp: FlexImport): Promise<Choice> {
  return new Promise((resolve) => {
    dialogOpen = true
    const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] => {
      const e = document.createElement(tag)
      if (cls) e.className = cls
      if (text !== undefined) e.textContent = text
      return e
    }
    const back = el('div', 'import-dialog')
    const card = el('div', 'import-card')
    card.setAttribute('role', 'dialog')
    card.setAttribute('aria-modal', 'true')
    card.setAttribute('aria-labelledby', 'import-title')
    const title = el('h2', '', imp.service ? 'このファイルには、作成画面に入りきらないものがあります' : 'このファイルは、作成画面に読み込めません')
    title.id = 'import-title'
    card.appendChild(title)
    const name = fileName.length > 60 ? `${fileName.slice(0, 60)}…` : fileName
    const count = imp.service && imp.loaded < imp.routes ? `　エリア ${imp.routes} つのうち、${imp.loaded} つが入ります` : ''
    card.appendChild(el('p', 'import-file', `「${name}」${count}`))

    const list = el('ul', 'import-notes')
    for (const n of imp.notes) {
      const li = el('li', '')
      li.appendChild(el('span', '', n.text))
      if (n.details && n.details.length > 0) {
        const more = el('details', '')
        more.appendChild(el('summary', '', 'くわしく'))
        more.appendChild(el('p', '', n.details.join('、')))
        li.appendChild(more)
      }
      list.appendChild(li)
    }
    card.appendChild(list)

    const actions = el('div', 'import-actions')
    const close = (c: Choice): void => {
      document.removeEventListener('keydown', onKey, true)
      back.remove()
      if (app) app.inert = false
      dialogOpen = false
      resolve(c)
    }
    const button = (label: string, c: Choice, cls: string): HTMLButtonElement => {
      const b = el('button', cls, label)
      b.type = 'button'
      b.dataset.choice = c
      b.addEventListener('click', () => close(c))
      actions.appendChild(b)
      return b
    }
    const first = imp.service ? button('このまま作成画面に読み込む', 'load', 'primary') : null
    const view = button('住民ページで見るだけにする', 'view', imp.service ? '' : 'primary')
    button('やめる', 'cancel', 'secondary')
    card.appendChild(actions)
    back.appendChild(card)

    // Esc は「やめる」。うしろの画面（作成画面・最初の画面）は、選ぶまで触れないようにする
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      close('cancel')
    }
    document.addEventListener('keydown', onKey, true)
    const app = document.getElementById('app')
    if (app) app.inert = true
    document.body.appendChild(back)
    ;(first ?? view).focus({ preventScroll: true })
  })
}
