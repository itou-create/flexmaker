// 最初の画面（オープニング）。起動時に全面に出す。パネルの「使い方」からいつでも開き直せる。
// 下のボタンは、開き方と、前の内容（この端末に自動保存してある入力）で変わる：
//   ページを開いたとき（first）
//     - 前の内容が無い・白紙・見本（サンプル／実例）のまま：「はじめる」「サンプルで試す」。
//       「はじめる」は、見本が残っていたら白紙にしてから始める（自分の入力ではないので、確認は出さない）
//     - 自分で入力した内容がある（見本を1か所でも直したものを含む）：「続きから」「新しく始める」「サンプルで試す」。
//       「新しく始める」は、確認してから白紙にする
//   「使い方」から開き直したとき（help）：「とじる」だけ。入力には触らない（サンプルを見ている途中でも消えない）
// 見分けは src/ui/loadSample.ts の hasOwnInput()。

import { exampleService } from '../gtfs/example'
import { clearDraft, draftSavedAt, emptyService } from '../draft'
import { getState, setState } from '../state'
import { fitToService, resetMapView } from './map'
import { confirmLoadSample, hasOwnInput, isBlankNow } from './loadSample'
import { ENTRY_NOTICE } from '../viewText'

let root: HTMLElement

/** どちらの開き方で出しているか。first：ページを開いたとき。help：「使い方」から開き直したとき */
type IntroMode = 'first' | 'help'
let mode: IntroMode = 'first'

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

export const LOGO_SVG = `<svg viewBox="0 0 26 26" fill="none" aria-hidden="true">
  <rect x="4" y="4" width="18" height="15" rx="4" fill="#fff"/>
  <rect x="6.5" y="7" width="13" height="5.5" rx="1.5" fill="#cfeedb"/>
  <rect x="7" y="14.5" width="3" height="2" rx="1" fill="#f3a4c0"/>
  <rect x="16" y="14.5" width="3" height="2" rx="1" fill="#f3a4c0"/>
  <circle cx="8.5" cy="20" r="2.2" fill="#fff" stroke="#227a4d" stroke-width="1.5"/>
  <circle cx="17.5" cy="20" r="2.2" fill="#fff" stroke="#227a4d" stroke-width="1.5"/>
</svg>`

const STEPS = [
  {
    title: '運行形態を選ぶ',
    text: '「区域内どこでも乗って病院で降りる」など4つから1つ',
    icon: `<svg viewBox="0 0 40 40" aria-hidden="true">
      <path class="z" d="M6 16 C9 8 20 8 23 13 C26 18 24 27 17 30 C10 33 4 26 6 16 Z"/>
      <path class="a" d="M25 20 H31"/><path class="ah" d="M30 16 L36 20 L30 24 Z"/>
    </svg>`,
  },
  {
    title: '地図で区域と場所を置く',
    text: '指でタップするだけ。線を引く道具はいりません',
    icon: `<svg viewBox="0 0 40 40" aria-hidden="true">
      <path class="z" d="M7 14 C10 6 24 6 29 11 C34 16 32 28 24 32 C15 36 4 28 7 14 Z"/>
      <circle class="p" cx="26" cy="15" r="4.5"/>
      <circle class="p" cx="14" cy="24" r="4.5"/>
    </svg>`,
  },
  {
    title: '予約のしかたと運行日を入れる',
    text: '「前日17時まで」「平日8時〜17時」のように答える',
    icon: `<svg viewBox="0 0 40 40" aria-hidden="true">
      <rect x="8" y="7" width="24" height="26" rx="5" fill="#fff" stroke="#34a06a" stroke-width="2.5"/>
      <path d="M8 14 H32" stroke="#34a06a" stroke-width="2.5"/>
      <circle cx="15" cy="21" r="2" fill="#f3a4c0"/><circle cx="20" cy="21" r="2" fill="#cfeedb"/><circle cx="25" cy="21" r="2" fill="#cfeedb"/>
      <circle cx="15" cy="27" r="2" fill="#cfeedb"/><circle cx="20" cy="27" r="2" fill="#34a06a"/><circle cx="25" cy="27" r="2" fill="#cfeedb"/>
    </svg>`,
  },
]

export function mountIntro(el: HTMLElement): void {
  root = el
  root.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-intro]')
    if (btn) act(btn.dataset.intro ?? '')
  })
  root.addEventListener('keydown', (e) => {
    // Esc は、いちばん目立つボタン（はじめる／続きから／とじる）を押したのと同じ
    if ((e as KeyboardEvent).key === 'Escape') act(mainButton()?.dataset.intro ?? 'close')
  })
  showIntro('first')
}

/** ボタンを押したときの動き。どれも、最後にこの画面を閉じる（確認でやめたときだけ、閉じない） */
function act(what: string): void {
  switch (what) {
    case 'start':
      // はじめる：見本（サンプル／実例）が前のまま残っていたら、白紙にしてから始める。
      // 自分で入力した内容があるときは、ここでは消さない（そのときは、このボタンは出していない）
      if (!hasOwnInput() && !isBlankNow()) startBlank()
      break
    case 'new':
      // 新しく始める：確認してから白紙にする。やめたら、この画面のまま
      if (!window.confirm('いまの入力は消えます。新しく始めますか？')) return
      startBlank()
      break
    case 'example':
      // サンプルで試す：自分で入力した内容があるときは確認する。やめたら、この画面のまま
      if (!confirmLoadSample()) return
      setState({ service: exampleService(), activeArea: 0, draftPolygon: [], mapMode: 'none', issues: null })
      fitToService()
      break
    // continue（続きから）・close（とじる）：入力には触らず、この画面を閉じるだけ
  }
  hideIntro()
}

/** 白紙にして始める。前の内容が無いときと同じ状態にする（自動保存も消す。地図も、開いたときの見え方に戻す） */
function startBlank(): void {
  setState({ service: emptyService(), activeArea: 0, mapMode: 'none', draftPolygon: [], issues: null })
  // setState のたびに自動保存されるので、そのあとで消す（白紙は「前の内容が無い」のと同じ扱いにする）
  clearDraft()
  resetMapView()
}

/** いちばん目立つボタン（はじめる／続きから／とじる） */
function mainButton(): HTMLElement | null {
  return root.querySelector<HTMLElement>('button.primary')
}

/** m を省くと「使い方」から開き直したときの形（「とじる」だけ） */
export function showIntro(m: IntroMode = 'help'): void {
  mode = m
  render()
  root.hidden = false
  document.body.classList.add('intro-open')
  mainButton()?.focus({ preventScroll: true })
}

export function hideIntro(): void {
  root.hidden = true
  document.body.classList.remove('intro-open')
}

/** 出ているあいだに入力が入れ替わったとき（src/main.ts の pageshow）に、ボタンを描き直す */
export function refreshIntro(): void {
  if (!root.hidden) showIntro(mode)
}

/** 「続きから」の下に小さく出す1行：事業者名（無ければエリアの名前）と、最後に保存した日時 */
function savedLine(): string {
  const sv = getState().service
  const name = (sv.agency?.name ?? '').trim() || sv.areas.map((a) => (a.routeName ?? '').trim()).find((n) => n) || ''
  const at = draftSavedAt()
  // 年は、今年でないときだけ付ける
  const year = at && at.getFullYear() !== new Date().getFullYear() ? `${at.getFullYear()}年` : ''
  const when = at ? `${year}${at.getMonth() + 1}月${at.getDate()}日 ${at.getHours()}:${String(at.getMinutes()).padStart(2, '0')} 保存` : ''
  return [name, when].filter(Boolean).join('　')
}

/** 下のボタン。開き方と、前の内容で変わる（このファイルの先頭の説明） */
function actionsHtml(): string {
  if (mode === 'help') {
    return `<div class="intro-actions">
      <button type="button" class="primary big" data-intro="close">とじる</button>
    </div>`
  }
  if (!hasOwnInput()) {
    return `<div class="intro-actions">
      <button type="button" class="primary big" data-intro="start">はじめる</button>
      <button type="button" class="big" data-intro="example">サンプルで試す</button>
    </div>`
  }
  const line = savedLine()
  return `<div class="intro-continue">
      <button type="button" class="primary big" data-intro="continue">続きから</button>
      ${line ? `<p class="intro-saved">${esc(line)}</p>` : ''}
    </div>
    <div class="intro-actions">
      <button type="button" class="big" data-intro="new">新しく始める</button>
      <button type="button" class="big" data-intro="example">サンプルで試す</button>
    </div>`
}

function render(): void {
  root.innerHTML = `
  <div class="intro-card" role="dialog" aria-modal="true" aria-labelledby="intro-title">
    <div class="intro-logo">${LOGO_SVG}</div>
    <p class="intro-eyebrow">デマンド交通のデータづくり</p>
    <h1 id="intro-title">GTFS-Flex メーカー</h1>
    <p class="intro-lead">
      「前日までに電話で予約」「区域はこの範囲」「降りられるのは病院と役場」。<br>
      手元の運行要領を、地図と数問の入力で <strong>GTFS-Flex</strong> のデータにします。
    </p>

    <ol class="intro-steps">
      ${STEPS.map(
        (s, i) => `<li>
          <span class="ico">${s.icon}</span>
          <span class="txt"><span class="n">${i + 1}</span><strong>${s.title}</strong><small>${s.text}</small></span>
        </li>`,
      ).join('')}
    </ol>

    ${actionsHtml()}
    <p class="intro-note">入力したデータはこの端末の中だけで処理され、どこにも送られません。</p>
    <p class="intro-note"><a href="check.html#shirataka">住民向けページを見る</a>（実例：山形県白鷹町「白鷹町デマンドタクシー」。このツールで作った見本データです）</p>
    <p class="intro-note">${ENTRY_NOTICE}</p>
  </div>`
}
