// 住民ページの検索バー：「出発地」「目的地」を文字で探す入力欄と、その下に出す候補の一覧。
//
// - 入力欄は renderPanel（check.ts）の外に置く。時刻表が届いたときなどにパネルが描き直されても、
//   この入力欄は作り直されない（打っている途中・日本語の変換の途中の文字が消えない）
// - 候補は、手元のデータ（最大3件。通信しない）→ Google の候補（Google マップで表示しているときだけ）の順に、合わせて最大6件。
//   手元のデータの候補と同じ名前の Google の候補は出さない
//   Google への問い合わせは、打つのが 400ms 止まってから。同じ文字では問い合わせ直さず、古い返事は捨てる（placeSuggest.ts）
// - 候補は、指やクリックで選ぶか、上下キーと Enter で選ぶ。Esc で閉じる。
//   日本語の変換を確定する Enter では選ばない（isComposing を見る。Safari は確定の Enter が変換の後に来るので keyCode 229 も見る）
// - 候補を選ばずに欄を離れたら、打ちかけの文字は捨てて、いま選ばれている場所の名前に戻す
//   （欄に出ている文字と、検索に使う場所が食い違わないように）
// - 候補を選んだら、欄を離れる（続けて打った文字が、選んだ名前の後ろに付かないように）
// - スマホ（指で操作する幅の狭い画面）では、欄に入っているあいだ、検索バーを画面のいちばん上に重ねて出す。
//   文字を打つキーボードが画面の下半分を隠しても、入力欄と候補が見える
// - Google の候補を出すときは、一覧の中に「Google Maps」と出す（Google Maps Platform の表記の決まり。
//   自前の候補一覧では、同じ枠の中にロゴか「Google Maps」の文字を出す。文字は translate="no"・折り返さない・12〜16px・#5e5e5e）

import { normalizeForSearch, type LocalPlace } from './localPlaces.ts'
import { fetchPlaceLocation, fetchPlaceSuggestions, placeSuggestionsKnown, renewPlaceSession, type PlaceLocation, type PlaceSuggestion } from './placeSuggest.ts'

export type PlaceField = 'origin' | 'dest'

/** 候補から選んだ場所 */
export interface PickedPlace {
  name: string
  lat: number
  lon: number
  /** その場所の周囲が入る範囲（Google の候補にあるとき） */
  viewport?: PlaceLocation['viewport']
}

export interface PlaceBarHooks {
  /** 手元のデータから、名前が一致する場所（通信しない） */
  local(query: string): LocalPlace[]
  /** Google の候補を使うか（Google マップで表示していて、まだ失敗していないとき） */
  useGoogle(): boolean
  /** Google の候補を優先して探す中心（いま見ているエリアの中心） */
  center(): { lat: number; lng: number }
  /** その欄にいま選ばれている場所の名前。選ばれていなければ '' */
  label(field: PlaceField): string
  /** 入力欄に入った（駅のデータを読み始める合図） */
  onFocus(): void
  /** 候補を選んだ */
  onSelect(field: PlaceField, place: PickedPlace): void
  /** 「消す」を押した（その欄に場所が選ばれていたとき） */
  onClear(field: PlaceField): void
}

export interface PlaceBar {
  /** 入力欄の文字を、いま選ばれている場所の名前に合わせる（地図を押して選んだとき、消したときなど） */
  sync(): void
  /** いま出している候補を作り直す（駅のデータを読み終えたとき） */
  refresh(): void
  /** 入力欄の、何を打てばよいかの薄い文字 */
  setPlaceholder(text: string): void
}

/** 候補を出し始める文字数 */
const MIN_CHARS = 2
/** 候補の数の上限（手元のデータ＋Google） */
const MAX_ITEMS = 6
/** 手元のデータの候補の上限 */
const MAX_LOCAL = 3
/** Google に問い合わせるまで、打つのが止まるのを待つ時間 */
const DEBOUNCE_MS = 400
const NONE_TEXT = '見つかりませんでした。地図を押しても選べます。'
/** 文字を打つキーボードが出たとみなす、見えている高さの減り（px） */
const KEYBOARD_MIN_PX = 120

interface Cand {
  name: string
  sub: string
  local?: LocalPlace
  google?: PlaceSuggestion
}

interface FieldState {
  field: PlaceField
  root: HTMLElement
  input: HTMLInputElement
  clear: HTMLButtonElement
  list: HTMLElement
  /** いま候補を出している（返事を待っている）文字。出していなければ '' */
  query: string
  cands: Cand[]
  /** 上下キーで選んでいる候補（-1 は、なし） */
  active: number
  open: boolean
  timer: number
  /** 選んだ候補の位置を問い合わせているあいだ */
  busy: boolean
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function fieldHtml(field: PlaceField, label: string): string {
  return `<div class="place-field" data-field="${field}">
    <label class="place-label" for="place-${field}">${label}</label>
    <input id="place-${field}" class="place-input" type="text" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false"
      role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="place-list-${field}">
    <button type="button" class="place-clear" data-clear="${field}" aria-label="${label}を消す">消す</button>
    <div class="place-list" id="place-list-${field}" hidden></div>
  </div>`
}

/**
 * 検索バーを slot の中に作る。scroller は、検索バーが入っている、縦に送れる欄（候補が欄の下にはみ出すときに送る）。
 */
export function mountPlaceBar(slot: HTMLElement, scroller: HTMLElement, hooks: PlaceBarHooks): PlaceBar {
  slot.innerHTML = `<div class="place-bar" id="place-bar">
    ${fieldHtml('origin', '出発地')}
    ${fieldHtml('dest', '目的地')}
    <p class="place-credit" id="place-credit" hidden></p>
  </div>`
  const bar = slot.querySelector<HTMLElement>('.place-bar')!
  const credit = slot.querySelector<HTMLElement>('#place-credit')!
  const fields: FieldState[] = (['origin', 'dest'] as PlaceField[]).map((field) => {
    const root = bar.querySelector<HTMLElement>(`[data-field="${field}"]`)!
    return {
      field,
      root,
      input: root.querySelector<HTMLInputElement>('.place-input')!,
      clear: root.querySelector<HTMLButtonElement>('.place-clear')!,
      list: root.querySelector<HTMLElement>('.place-list')!,
      query: '',
      cands: [],
      active: -1,
      open: false,
      timer: 0,
      busy: false,
    }
  })
  const byInput = (el: EventTarget | null): FieldState | undefined => fields.find((fs) => fs.input === el)
  /** 選んだ場所についての、情報の提供元（Google が返したときだけ出す） */
  const credits: Record<PlaceField, PlaceLocation['attributions']> = { origin: [], dest: [] }

  function setValue(fs: FieldState, v: string): void {
    fs.input.value = v
    fs.clear.classList.toggle('shown', v !== '')
  }

  function renderCredit(): void {
    const all = [...credits.origin, ...credits.dest]
    credit.hidden = all.length === 0
    credit.innerHTML = all.length
      ? `情報の提供：${all.map((a) => (a.uri ? `<a href="${esc(a.uri)}" target="_blank" rel="noopener">${esc(a.provider)}</a>` : esc(a.provider))).join('、')}`
      : ''
  }

  function closeList(fs: FieldState): void {
    window.clearTimeout(fs.timer)
    fs.query = ''
    fs.cands = []
    fs.active = -1
    if (!fs.open) return
    fs.open = false
    fs.list.hidden = true
    fs.list.innerHTML = ''
    fs.input.setAttribute('aria-expanded', 'false')
    fs.input.removeAttribute('aria-activedescendant')
  }

  /** 候補の一覧を出す。cands が空なら「見つかりませんでした」 */
  function showList(fs: FieldState, cands: Cand[]): void {
    fs.cands = cands
    fs.active = -1
    fs.open = true
    fs.input.setAttribute('aria-expanded', 'true')
    fs.input.removeAttribute('aria-activedescendant')
    if (cands.length === 0) {
      fs.list.innerHTML = `<p class="place-none" role="status">${NONE_TEXT}</p>`
    } else {
      const items = cands
        .map(
          (c, i) =>
            `<li class="place-opt" id="place-opt-${fs.field}-${i}" role="option" aria-selected="false" data-i="${i}"><span class="place-name">${esc(c.name)}</span>${
              c.sub ? `<span class="place-addr">${esc(c.sub)}</span>` : ''
            }</li>`,
        )
        .join('')
      // Google の候補を出すときは、同じ枠の中に「Google Maps」と出す（表記の決まり）
      const attr = cands.some((c) => c.google) ? `<div class="place-attr"><span translate="no">Google Maps</span></div>` : ''
      fs.list.innerHTML = `<ul class="place-opts" role="listbox" aria-label="${fs.field === 'origin' ? '出発地' : '目的地'}の候補">${items}</ul>${attr}`
    }
    fs.list.hidden = false
    ensureVisible(fs)
  }

  /**
   * text の候補を出す。Google の返事をまだ待っているあいだは、出ている一覧をそのままにする
   * （一覧が出ていなければ、手元のデータの候補だけを先に出す）。「見つかりませんでした」は、返事がそろってから。
   */
  function renderFor(fs: FieldState, text: string): void {
    const local = hooks.local(text).slice(0, MAX_LOCAL)
    const google = hooks.useGoogle() ? placeSuggestionsKnown(text) : []
    const cands: Cand[] = local.map((p) => ({ name: p.name, sub: p.note, local: p }))
    if (google === undefined) {
      if (!fs.open && cands.length > 0) showList(fs, cands)
      return
    }
    // 手元のデータの候補と同じ名前の Google の候補は出さない（同じ駅などが2つ並ばないように。手元のデータなら、位置の問い合わせも要らない）
    const names = new Set(local.map((p) => normalizeForSearch(p.name)))
    for (const g of google) {
      if (cands.length >= MAX_ITEMS) break
      if (!names.has(normalizeForSearch(g.name))) cands.push({ name: g.name, sub: g.address, google: g })
    }
    showList(fs, cands)
  }

  async function askGoogle(fs: FieldState, text: string): Promise<void> {
    await fetchPlaceSuggestions(text, hooks.center())
    // 古い返事（待っているあいだに文字が変わった・欄を離れた・候補を閉じた）は捨てる
    if (fs.query !== text || document.activeElement !== fs.input) return
    renderFor(fs, text)
  }

  function onInput(fs: FieldState): void {
    const text = fs.input.value.trim()
    fs.clear.classList.toggle('shown', fs.input.value !== '')
    if (text === fs.query) return
    if ([...text].length < MIN_CHARS) {
      closeList(fs)
      return
    }
    window.clearTimeout(fs.timer)
    fs.query = text
    renderFor(fs, text)
    // Google には、打つのが止まってから問い合わせる（すでに分かっている文字では問い合わせない）
    if (hooks.useGoogle() && placeSuggestionsKnown(text) === undefined) {
      fs.timer = window.setTimeout(() => void askGoogle(fs, text), DEBOUNCE_MS)
    }
  }

  function setActive(fs: FieldState, i: number): void {
    fs.active = i
    fs.list.querySelectorAll<HTMLElement>('.place-opt').forEach((el, n) => {
      el.classList.toggle('active', n === i)
      el.setAttribute('aria-selected', n === i ? 'true' : 'false')
      if (n === i) el.scrollIntoView({ block: 'nearest' })
    })
    if (i >= 0) fs.input.setAttribute('aria-activedescendant', `place-opt-${fs.field}-${i}`)
    else fs.input.removeAttribute('aria-activedescendant')
  }

  function finish(fs: FieldState, place: PickedPlace, attributions: PlaceLocation['attributions']): void {
    closeList(fs)
    credits[fs.field] = attributions
    renderCredit()
    setValue(fs, place.name)
    hooks.onSelect(fs.field, place)
    // 選んだら欄を離れる（スマホではキーボードが閉じて地図が見える。続けて打ち直すときは、欄に入り直すと全部が選ばれた状態になる。
    // 欄に入ったままだと、続けて打った文字が、選んだ名前の後ろに付いてしまう）
    fs.input.blur()
  }

  async function select(fs: FieldState, i: number): Promise<void> {
    const c = fs.cands[i]
    if (!c || fs.busy) return
    window.clearTimeout(fs.timer)
    if (c.local) {
      renewPlaceSession()
      finish(fs, { name: c.name, lat: c.local.lat, lon: c.local.lon }, [])
      return
    }
    if (!c.google) return
    const text = fs.query
    fs.busy = true
    fs.list.querySelector(`[data-i="${i}"]`)?.classList.add('busy')
    const loc = await fetchPlaceLocation(c.google)
    // 位置を問い合わせるとセッションが終わるので、次に打つときは新しいセッションにする
    renewPlaceSession()
    fs.busy = false
    if (!loc) {
      // 位置を取れなかった：以後は Google の候補を使わない。手元のデータの候補だけを出し直す
      if (fs.query === text && document.activeElement === fs.input) renderFor(fs, text)
      else setValue(fs, hooks.label(fs.field))
      return
    }
    finish(fs, { name: c.name, lat: loc.lat, lon: loc.lon, viewport: loc.viewport }, loc.attributions)
  }

  function onKeydown(fs: FieldState, ev: KeyboardEvent): void {
    // 日本語の変換の途中のキー（確定の Enter、候補を選ぶ上下キー、取り消しの Esc）は、変換のためのもの
    if (ev.isComposing || ev.keyCode === 229) return
    switch (ev.key) {
      case 'ArrowDown':
        if (!fs.open || fs.cands.length === 0) return
        ev.preventDefault()
        setActive(fs, fs.active < fs.cands.length - 1 ? fs.active + 1 : 0)
        break
      case 'ArrowUp':
        if (!fs.open || fs.cands.length === 0) return
        ev.preventDefault()
        setActive(fs, fs.active > 0 ? fs.active - 1 : fs.cands.length - 1)
        break
      case 'Enter':
        if (fs.open && fs.active >= 0) {
          ev.preventDefault()
          void select(fs, fs.active)
        }
        break
      case 'Escape':
        if (fs.open) {
          ev.preventDefault()
          closeList(fs)
        }
        break
    }
  }

  // ── スマホ：欄に入っているあいだ、検索バーを画面のいちばん上に重ねる ──
  let compact = false
  /** 欄に入ったときの画面の高さ（キーボードが出る前） */
  let baseH = 0
  let keyboardShown = false
  const softKeyboard = (): boolean => window.matchMedia('(pointer: coarse)').matches && window.matchMedia('(max-width: 899px)').matches
  const visible = (): { top: number; height: number } => {
    const vv = window.visualViewport
    return vv ? { top: vv.offsetTop, height: vv.height } : { top: 0, height: window.innerHeight }
  }
  function fitCompact(): void {
    const v = visible()
    bar.style.top = `${v.top}px`
    bar.style.maxHeight = `${v.height}px`
  }
  function onViewport(): void {
    if (!compact) return
    fitCompact()
    const h = visible().height
    if (h < baseH - KEYBOARD_MIN_PX) keyboardShown = true
    else if (keyboardShown && h > baseH - KEYBOARD_MIN_PX / 2) {
      // キーボードだけ閉じられた（欄には入ったまま）：欄を離れて、検索バーを元の場所に戻す
      const el = document.activeElement
      if (el instanceof HTMLElement && bar.contains(el)) el.blur()
      return
    }
    const fs = fields.find((f) => f.open)
    if (fs) ensureVisible(fs)
  }
  function enterCompact(): void {
    if (compact || !softKeyboard()) return
    compact = true
    baseH = visible().height
    keyboardShown = false
    // 抜けたあとの場所の高さを保つ（下の内容が動かないように）
    slot.style.minHeight = `${bar.offsetHeight}px`
    bar.classList.add('place-compact')
    fitCompact()
    window.visualViewport?.addEventListener('resize', onViewport)
    window.visualViewport?.addEventListener('scroll', onViewport)
  }
  function exitCompact(): void {
    if (!compact) return
    compact = false
    window.visualViewport?.removeEventListener('resize', onViewport)
    window.visualViewport?.removeEventListener('scroll', onViewport)
    bar.classList.remove('place-compact')
    bar.style.top = ''
    bar.style.maxHeight = ''
    bar.scrollTop = 0
    slot.style.minHeight = ''
  }

  /** 候補の一覧が、見えている範囲の下にはみ出すときは、入力欄が上に隠れない範囲で送る */
  function ensureVisible(fs: FieldState): void {
    if (!fs.open) return
    const box = compact ? bar : scroller
    const v = visible()
    const br = box.getBoundingClientRect()
    const top = Math.max(br.top, v.top)
    const bottom = Math.min(br.bottom, v.top + v.height)
    const over = fs.list.getBoundingClientRect().bottom + 6 - bottom
    const room = fs.root.getBoundingClientRect().top - top - 6
    if (over > 0 && room > 0) box.scrollTop += Math.min(over, room)
  }

  // ── 操作 ──
  bar.addEventListener('focusin', (ev) => {
    const fs = byInput(ev.target)
    if (!fs) return
    hooks.onFocus()
    enterCompact()
    // 選ばれている場所の名前が入っているときは、全部を選んだ状態にする（そのまま打てば置きかわる）。
    // クリックで入ったときは、ブラウザが文字の位置にカーソルを置いたあとで選び直す。そのあいだに打ち始めていたら何もしない
    const atFocus = fs.input.value
    if (atFocus !== '') {
      window.setTimeout(() => {
        if (document.activeElement === fs.input && fs.input.value === atFocus) fs.input.select()
      }, 0)
    }
  })
  bar.addEventListener('focusout', (ev) => {
    const fs = byInput(ev.target)
    if (!fs) return
    // 候補を選ばずに欄を離れた：打ちかけの文字は捨てて、いま選ばれている場所の名前に戻す
    closeList(fs)
    if (!fs.busy) setValue(fs, hooks.label(fs.field))
    const to = ev.relatedTarget
    if (!(to instanceof HTMLInputElement && bar.contains(to))) exitCompact()
  })
  bar.addEventListener('input', (ev) => {
    const fs = byInput(ev.target)
    if (fs) onInput(fs)
  })
  // 変換を確定したあとに input が来ないブラウザのため
  bar.addEventListener('compositionend', (ev) => {
    const fs = byInput(ev.target)
    if (fs) onInput(fs)
  })
  bar.addEventListener('keydown', (ev) => {
    const fs = byInput(ev.target)
    if (fs) onKeydown(fs, ev)
  })
  // 候補や「消す」を押しても、入力欄から出ない（出ると、押し終わる前に候補が閉じる）
  bar.addEventListener('mousedown', (ev) => {
    if (!(ev.target instanceof HTMLInputElement)) ev.preventDefault()
  })
  bar.addEventListener('click', (ev) => {
    const t = ev.target as HTMLElement
    const opt = t.closest<HTMLElement>('.place-opt')
    if (opt) {
      const fs = fields.find((f) => f.list.contains(opt))
      if (fs) void select(fs, Number(opt.dataset.i))
      return
    }
    const clear = t.closest<HTMLElement>('.place-clear')
    if (clear) {
      const fs = fields.find((f) => f.clear === clear)
      if (!fs) return
      const had = hooks.label(fs.field) !== ''
      closeList(fs)
      setValue(fs, '')
      credits[fs.field] = []
      renderCredit()
      if (had) hooks.onClear(fs.field)
    }
  })

  return {
    sync(): void {
      for (const fs of fields) {
        const label = hooks.label(fs.field)
        closeList(fs)
        if (fs.input.value !== label) {
          // 候補から選んだ名前と違う＝地図などで選び直された。提供元の表示は消す
          credits[fs.field] = []
        }
        setValue(fs, label)
      }
      renderCredit()
    },
    refresh(): void {
      for (const fs of fields) if (fs.query && document.activeElement === fs.input) renderFor(fs, fs.query)
    },
    setPlaceholder(text: string): void {
      for (const fs of fields) fs.input.placeholder = text
    },
  }
}
