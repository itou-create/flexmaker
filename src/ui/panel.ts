// 入力パネル。1画面に全部を縦に並べる（スマホで上から順に埋める前提）。
// 入力は change イベントで拾う（input だと再描画でフォーカスが飛ぶ）。
// 時刻の欄だけは、変わっても入力欄を作り直さない（keepFields の説明を参照）。
// 地図の上に浮かぶ操作チップ（区域を描く／場所を置く）も、ここから同じ状態で描く。

import { buildFlexFiles, emptyArea, needsStops, needsZone } from '../gtfs/flexWriter'
import { readFlexFiles } from '../gtfs/flexReader.ts'
import { checkService } from '../gtfs/screenIssues.ts'
import { buildZip, downloadBytes } from '../gtfs/zip'
import { savePreview } from '../preview'
import { zoneFromGeojson } from '../gtfs/geo'
import { clearDraft, emptyService } from '../draft'
import { getState, setState, subscribe, updateArea, updateService } from '../state'
import { areaColor } from '../areaColors'
import { ENTRY_NOTICE, contactLineHtml } from '../viewText'
import { PATTERN_LABEL, type Agency, type BookingRule, type Calendar, type DemandArea, type DemandService, type OperationPattern, type ScreenIssue } from '../types'
import { addHolidays, holidayName, holidayYearNotes, holidaysAllIn, removeHolidays } from '../holidays.ts'
import { HOLIDAY_FETCHED_ON, HOLIDAY_FIRST_YEAR, HOLIDAY_LAST_YEAR, HOLIDAY_SOURCE_URL } from '../holidayData.ts'
import { SHARE_PREFIX, ShareError, encodeShare } from '../shareLink'
import { fitToAll, fitToService } from './map'
import { LOGO_SVG, showIntro } from './intro'
import { clearImportNotice, importNotice, pickFlexZip } from './importFlex'

const DAY_LABEL = ['月', '火', '水', '木', '金', '土', '日']

function esc(s: string | number | undefined): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

/** "20261229" → "2026/12/29"（表示用） */
function fmtYmd(d: string): string {
  return d.length === 8 ? `${d.slice(0, 4)}/${d.slice(4, 6)}/${d.slice(6)}` : d
}

// 運行形態ごとの補足と図。図は「区域（点線の塊）」「決まった場所（点）」「向き（矢印）」だけで描く。
const PATTERN_SUB: Record<OperationPattern, string> = {
  zone_to_point: '自宅前などで乗って、病院・役場・駅で降りる',
  point_to_zone: '病院・役場・駅で乗って、自宅前などで降りる',
  zone_only: '区域の中ならどこからどこへでも',
  checkpoint: '決まった場所の間を、時刻表なしで結ぶ',
}
const PATTERN_ICON: Record<OperationPattern, string> = {
  zone_to_point: `<svg viewBox="0 0 64 36" aria-hidden="true">
      <path class="z" d="M4 12 C8 4 20 4 24 10 C28 16 26 26 18 30 C10 34 2 26 4 12 Z"/>
      <path class="a" d="M30 18 H46"/><path class="ah" d="M45 13 L53 18 L45 23 Z"/>
      <circle class="p" cx="58" cy="18" r="4"/>
    </svg>`,
  point_to_zone: `<svg viewBox="0 0 64 36" aria-hidden="true">
      <circle class="p" cx="6" cy="18" r="4"/>
      <path class="a" d="M12 18 H28"/><path class="ah" d="M27 13 L35 18 L27 23 Z"/>
      <path class="z" d="M40 12 C44 4 56 4 60 10 C64 16 62 26 54 30 C46 34 38 26 40 12 Z"/>
    </svg>`,
  zone_only: `<svg viewBox="0 0 64 36" aria-hidden="true">
      <path class="z" d="M14 8 C26 0 48 2 56 12 C62 20 54 32 40 33 C26 34 8 28 8 18 C8 14 10 10 14 8 Z"/>
      <path class="a" d="M22 20 H42"/><path class="ah" d="M41 15 L49 20 L41 25 Z"/><path class="ah" d="M23 15 L15 20 L23 25 Z"/>
    </svg>`,
  checkpoint: `<svg viewBox="0 0 64 36" aria-hidden="true">
      <path class="a" d="M10 26 L32 8 L54 26 M10 26 H54"/>
      <circle class="p" cx="10" cy="26" r="4"/><circle class="p" cx="32" cy="8" r="4"/><circle class="p" cx="54" cy="26" r="4"/>
    </svg>`,
}

interface Step {
  key: string
  label: string
  done: boolean
  skip?: boolean
}

// 手順の進み具合。番号は本当に順番があるので使う。進み具合は編集中のエリアについて見る。
function steps(agency: Agency, a: DemandArea, issues: ScreenIssue[] | null): Step[] {
  const b = a.bookingRule
  const zoneNeeded = needsZone(a.pattern)
  const stopsNeeded = needsStops(a.pattern)
  const datesOk = a.calendar.startDate.length === 8 && a.calendar.endDate.length === 8
  return [
    { key: 'basic', label: '事業者', done: !!(agency.name && agency.id && a.routeName && a.routeId) },
    { key: 'pattern', label: '運行形態', done: true },
    { key: 'zone', label: '区域', done: !zoneNeeded || (!!a.zone && a.zone.polygon.length >= 3), skip: !zoneNeeded },
    { key: 'stops', label: '乗降場所', done: !stopsNeeded || a.stops.length > 0, skip: !stopsNeeded },
    { key: 'booking', label: '予約', done: b.type === 0 || !!(b.phone || b.bookingUrl) },
    { key: 'calendar', label: '運行日', done: a.calendar.days.some(Boolean) && a.windows.length > 0 && datesOk },
    { key: 'export', label: '出力', done: !!issues && !issues.some((i) => i.level === 'error') },
  ]
}

let panelRoot: HTMLElement
let overlayRoot: HTMLElement
/**
 * 時刻の欄（type=time）の変更を反映しているあいだ true。このあいだ render は、入力欄を作り直さない。
 * 時刻の欄は、キーボードで打っている途中でも値がそろうたびに change が起きる（07:00 の欄に「1830」と打つと、1文字目で 01:00）。
 * そこでパネルを全部作り直すと、入力欄ごと作り直されて欄から外れ、残りの文字が入らない。
 * 時刻が変わっても、パネルの中で変わるのは検証結果に関わるところ（ISSUE_PARTS）だけなので、そこだけを書き替える。
 * 住民ページ（check.ts）の「駅に着く時刻」と同じ考え方。
 * **時刻の値をパネルのほかの場所にも出すようにしたら、ISSUE_PARTS にその場所を足すこと**（足さないと、打っても古いまま）
 */
let keepFields = false
/** 検証結果（state の issues）で中身が変わるところ：手順のチップ、「確かめて出す」の見出しの印、検証結果、下の帯の文 */
const ISSUE_PARTS = ['.steps', '#sec-export > .card-head', '#issues-slot', '#share-slot', '.actionbar .status']

/**
 * 「住民に見せるリンクを作る」で作ったリンク（src/shareLink.ts）。作ったときの入力（service）を覚えておき、
 * 入力が変わったら出さない（古いリンクを見せないため。入力は、変わるたびに新しいオブジェクトになる）。
 * view・edit が無いのは、作れなかったとき（why＝この入力では作れない理由。空なら、このブラウザでは作れない）
 */
let share: { service: DemandService; view?: string; edit?: string; why?: string } | null = null

/**
 * 「祝日をまとめて入れる」「祝日を外す」を押したあとに、ボタンのそばに出す文（入れた日数など。決まりは src/holidays.ts）。
 * 押したときの運行日（calendar）を覚えておき、曜日・期間・お休みの日が変わったら出さない
 * （変わるたびに新しいオブジェクトになる。エリアを切りかえたときも、別のオブジェクトなので出ない）。
 * warn は、日を入れなかったとき（開始日・終了日が入っていない）
 */
let holidayNote: { calendar: Calendar; text: string; warn?: boolean } | null = null

/**
 * 入力欄を作り直さずに、ISSUE_PARTS だけを、描き直した HTML のものに差し替える。
 * 差し替えるところが見つからないとき（まだ1回も描いていない）は false を返す（呼んだ側が全部描き直す）
 */
function patchIssueParts(html: string): boolean {
  const next = document.createElement('div')
  next.innerHTML = html
  const pairs = ISSUE_PARTS.map(
    (sel) => [panelRoot.querySelector<HTMLElement>(sel), next.querySelector<HTMLElement>(sel)] as const,
  )
  if (pairs.some(([now, to]) => !now || !to)) return false
  for (const [now, to] of pairs) {
    if (now!.outerHTML === to!.outerHTML) continue
    // 手順のチップは横に送れる。送った位置を保つ
    const x = now!.scrollLeft
    now!.replaceWith(to!)
    to!.scrollLeft = x
  }
  return true
}

export function mountPanel(root: HTMLElement, overlay: HTMLElement): void {
  panelRoot = root
  overlayRoot = overlay
  root.addEventListener('change', onChange)
  root.addEventListener('click', onClick)
  overlay.addEventListener('click', onClick)
  subscribe(() => {
    render()
    renderOverlay()
  })
  render()
  renderOverlay()
}

/** パネルを描き直す（入力は変わらないが、いちばん上の知らせを出す・消すとき。src/ui/importFlex.ts） */
export function refreshPanel(): void {
  render()
}

// ── 地図の上のチップ ─────────────────────────────

function renderOverlay(): void {
  const { mapMode, draftPolygon } = getState()
  if (mapMode === 'zone') {
    overlayRoot.innerHTML = `
      <div class="map-chip zone" role="status">
        <span class="dot"></span>
        <span><strong>区域を描いています</strong> <span class="count">${draftPolygon.length}点</span></span>
        <button type="button" data-act="zone-finish" class="primary" ${draftPolygon.length < 3 ? 'disabled' : ''}>閉じて確定</button>
        <button type="button" data-act="zone-undo" class="secondary" ${draftPolygon.length === 0 ? 'disabled' : ''}>1点戻す</button>
        <button type="button" data-act="zone-cancel" class="secondary">やめる</button>
      </div>`
  } else if (mapMode === 'stop') {
    overlayRoot.innerHTML = `
      <div class="map-chip stop" role="status">
        <span class="dot"></span>
        <span><strong>地図をタップして場所を置く</strong></span>
        <button type="button" data-act="stop-done" class="primary">置き終わり</button>
      </div>`
  } else {
    overlayRoot.innerHTML = ''
  }
}

// ── パネル本体 ────────────────────────────────────

function render(): void {
  const { service: sv, activeArea: ai, mapMode, draftPolygon, issues } = getState()
  const a = sv.areas[ai]
  const b = a.bookingRule
  const zoneNeeded = needsZone(a.pattern)
  const stopsNeeded = needsStops(a.pattern)
  const st = steps(sv.agency, a, issues)
  const done = (k: string) => st.find((x) => x.key === k)!.done
  const isEmpty = !sv.agency.name && sv.areas.length === 1 && !a.routeName && a.stops.length === 0 && !a.zone
  // 祝日が全部入っているときは、ボタンを「祝日を外す」に変える（曜日や期間を変えて、足りない祝日が出たら「祝日をまとめて入れる」に戻る）
  const holidaysIn = holidaysAllIn(a.calendar)
  if (holidayNote && holidayNote.calendar !== a.calendar) holidayNote = null

  const html = `
  <div class="panel-inner">
  <div id="import-note-slot">${renderImportNote()}</div>
  <header class="panel-head">
    <div>
      <div class="title">
        <span class="logo" aria-hidden="true">${LOGO_SVG}</span>
        <h1>GTFS-Flex メーカー</h1>
      </div>
      <p class="lead">デマンド交通の運行要領を、地図と数問の入力で GTFS-Flex にします。</p>
    </div>
    <nav class="head-actions" aria-label="メニュー">
      <button type="button" data-act="open-flex" class="link">既存の Flex を読み込む</button>
      <a href="mypage.html" class="link link-a">マイページ</a>
      <button type="button" data-act="show-intro" class="link">使い方</button>
    </nav>
  </header>

  <nav class="steps" aria-label="手順">
    ${st
      .map(
        (x, i) =>
          `<button type="button" class="step ${x.done ? 'done' : ''} ${x.skip ? 'skip' : ''}" data-act="goto" data-target="sec-${x.key}">
             <span class="n">${x.done ? '✓' : i + 1}</span>${esc(x.label)}
           </button>`,
      )
      .join('')}
  </nav>

  ${
    isEmpty
      ? `<div class="welcome">
           <p><strong>はじめての方へ</strong><br>まず「使い方」のサンプルで、どんな入力が要るかを確かめると早いです。</p>
         </div>`
      : ''
  }

  <section class="card" id="sec-basic">
    <div class="card-head"><span class="num ${done('basic') ? 'done' : ''}">${done('basic') ? '✓' : '1'}</span><h2>事業者と路線</h2></div>
    <div class="grid-2">
      <label class="field"><span>自治体・事業者名</span><input id="agency-name" name="agency.name" value="${esc(sv.agency.name)}" placeholder="○○町" autocomplete="organization"></label>
      <label class="field"><span>事業者ID<span class="opt">半角英数</span></span><input id="agency-id" name="agency.id" value="${esc(sv.agency.id)}" placeholder="example_town" autocapitalize="off" autocorrect="off" spellcheck="false"></label>
    </div>
    <div class="grid-2">
      <label class="field"><span>Webサイト</span><input id="agency-url" name="agency.url" type="url" value="${esc(sv.agency.url)}" placeholder="https://" inputmode="url"></label>
      <label class="field"><span>電話番号</span><input id="agency-phone" name="agency.phone" type="tel" value="${esc(sv.agency.phone)}" placeholder="0000-00-0000"></label>
    </div>

    <div class="area-bar">
      <div class="area-bar-head">
        <span class="area-bar-label">エリア</span>
        ${sv.areas.length > 1 ? `<button type="button" data-act="area-fit-all" class="link">全体を見る</button>` : ''}
      </div>
      <div class="area-chips" role="tablist" aria-label="運行エリア">
        ${sv.areas
          .map(
            (x, i) =>
              `<button type="button" role="tab" aria-selected="${i === ai}" class="area-chip ${i === ai ? 'active' : ''}" data-act="area-select" data-i="${i}"><span class="area-dot" style="background:${areaColor(i)}"></span>${esc(x.routeName || `エリア${i + 1}`)}</button>`,
          )
          .join('')}
        <button type="button" class="area-chip add" data-act="area-add">＋エリアを足す</button>
      </div>
    </div>
    <p class="hint">「滝根地区」「南部線」のように、運行エリア（路線）ごとに分けて入力します。1つだけでも構いません。</p>

    <div class="grid-2">
      <label class="field"><span>このエリアのサービス名</span><input id="route-name" name="routeName" value="${esc(a.routeName)}" placeholder="○○号（△△地区）"></label>
      <label class="field"><span>路線ID<span class="opt">半角英数</span></span><input id="route-id" name="routeId" value="${esc(a.routeId)}" placeholder="example_demand" autocapitalize="off" autocorrect="off" spellcheck="false"></label>
    </div>
    ${sv.areas.length > 1 ? `<button type="button" data-act="area-remove" class="secondary small">このエリアを削除</button>` : ''}
  </section>

  <section class="card" id="sec-pattern">
    <div class="card-head"><span class="num done">✓</span><h2>運行形態</h2></div>
    <p class="hint top">どれか1つ。これで必要な入力と、便の組み立て方が決まります。</p>
    <div class="patterns" role="radiogroup" aria-label="運行形態">
    ${(Object.keys(PATTERN_LABEL) as OperationPattern[])
      .map(
        (p) => `<label class="pattern">
            <input type="radio" id="pattern-${p}" name="pattern" value="${p}" ${a.pattern === p ? 'checked' : ''}>
            ${PATTERN_ICON[p]}
            <span class="label">${esc(PATTERN_LABEL[p])}<br><span class="sub">${esc(PATTERN_SUB[p])}</span></span>
          </label>`,
      )
      .join('')}
    </div>
  </section>

  <section class="card ${zoneNeeded ? '' : 'skip'}" id="sec-zone">
    <div class="card-head">
      <span class="num ${done('zone') && zoneNeeded ? 'done' : ''}">${done('zone') && zoneNeeded ? '✓' : '3'}</span>
      <h2>区域</h2>
      ${zoneNeeded ? '' : '<span class="tag">この形態では使いません</span>'}
    </div>
    ${
      zoneNeeded
        ? `<label class="field"><span>区域の名前</span><input id="zone-name" name="zone.name" value="${esc(a.zone?.name)}" placeholder="○○町全域"></label>
           ${
             mapMode === 'zone'
               ? `<div class="map-status active-zone">
                    <span class="grow">上の地図をタップして頂点を置いてください。<span class="count">${draftPolygon.length}点</span></span>
                    <button type="button" data-act="zone-finish" class="primary" ${draftPolygon.length < 3 ? 'disabled' : ''}>閉じて確定</button>
                    <button type="button" data-act="zone-undo" class="secondary" ${draftPolygon.length === 0 ? 'disabled' : ''}>1点戻す</button>
                    <button type="button" data-act="zone-cancel" class="secondary">やめる</button>
                  </div>`
               : a.zone && a.zone.polygon.length >= 3
                 ? `<div class="map-status">
                      <span class="grow">地図に <span class="count">${a.zone.polygon.length}頂点</span> の区域があります</span>
                      <button type="button" data-act="zone-start" class="zone">描き直す</button>
                      <button type="button" data-act="zone-clear" class="secondary">消す</button>
                    </div>`
                 : `<div class="map-status">
                      <span class="grow">乗り降りできる範囲を地図に描きます</span>
                      <button type="button" data-act="zone-start" class="zone">地図で区域を描く</button>
                    </div>`
           }
           <div class="zone-import">
             <label class="file-btn">区域ファイルを読み込む（GeoJSON）<input type="file" name="zonefile" accept=".geojson,.json,application/geo+json,application/json" hidden></label>
             <span class="hint-inline">行政界などの複雑な形は、手で描かずにファイルから。国土数値情報（行政区域）や
             市のGIS担当からもらった GeoJSON を選ぶと、自動で軽く間引いて区域にします。</span>
           </div>`
        : `<p class="skip-note">決まった乗降場所どうしを結ぶ形態なので、区域はいりません。</p>`
    }
  </section>

  <section class="card ${stopsNeeded ? '' : 'skip'}" id="sec-stops">
    <div class="card-head">
      <span class="num ${done('stops') && stopsNeeded ? 'done' : ''}">${done('stops') && stopsNeeded ? '✓' : '4'}</span>
      <h2>決まった乗降場所</h2>
      ${stopsNeeded ? '' : '<span class="tag">この形態では使いません</span>'}
    </div>
    ${
      stopsNeeded
        ? `${
            mapMode === 'stop'
              ? `<div class="map-status active-stop">
                   <span class="grow">上の地図をタップすると名前を聞かれます。病院・役場・駅など。</span>
                   <button type="button" data-act="stop-done" class="primary">置き終わり</button>
                 </div>`
              : `<div class="map-status">
                   <span class="grow">${a.stops.length ? `<span class="count">${a.stops.length}か所</span> あります` : '病院・役場・駅など、決まった場所を置きます'}</span>
                   <button type="button" data-act="stop-start" class="stop">${a.stops.length ? '場所を足す' : '地図で場所を置く'}</button>
                 </div>`
          }
          <ul class="stops">
            ${a.stops
              .map(
                (x, i) => `<li>
                  <span class="pin" aria-hidden="true"></span>
                  <span>${esc(x.name)}<small>${x.lat.toFixed(5)}, ${x.lon.toFixed(5)}</small></span>
                  <button type="button" data-act="stop-remove" data-i="${i}" class="x" aria-label="${esc(x.name)} を削除">×</button>
                </li>`,
              )
              .join('')}
          </ul>`
        : `<p class="skip-note">区域の中ならどこでも乗り降りできる形態なので、決まった場所はいりません。</p>`
    }
  </section>

  <section class="card" id="sec-booking">
    <div class="card-head"><span class="num ${done('booking') ? 'done' : ''}">${done('booking') ? '✓' : '5'}</span><h2>予約のしかた</h2></div>
    <label class="choice"><input type="radio" id="booking-2" name="booking.type" value="2" ${b.type === 2 ? 'checked' : ''}>
      <span class="body">前日までに予約<small>「利用日の前日17時まで」のような決まり</small></span></label>
    ${
      b.type === 2
        ? `<div class="indent"><div class="grid-2">
            <label class="field"><span>何日前まで</span><input id="booking-lastday" name="booking.lastDay" type="number" min="1" inputmode="numeric" value="${esc(b.priorNoticeLastDay ?? 1)}"></label>
            <label class="field"><span>その日の何時まで</span><input id="booking-lasttime" name="booking.lastTime" type="time" value="${esc(b.priorNoticeLastTime ?? '17:00')}"></label>
           </div></div>`
        : ''
    }
    <label class="choice"><input type="radio" id="booking-1" name="booking.type" value="1" ${b.type === 1 ? 'checked' : ''}>
      <span class="body">当日でも可<small>「乗りたい時刻の60分前まで」のような決まり</small></span></label>
    ${
      b.type === 1
        ? `<div class="indent"><label class="field"><span>何分前まで</span><input id="booking-duration" name="booking.durationMin" type="number" min="0" inputmode="numeric" value="${esc(b.priorNoticeDurationMin ?? 60)}"></label></div>`
        : ''
    }
    <label class="choice"><input type="radio" id="booking-0" name="booking.type" value="0" ${b.type === 0 ? 'checked' : ''}>
      <span class="body">その場で<small>呼んだらすぐ来る、リアルタイム配車</small></span></label>
    <div class="grid-2">
      <label class="field"><span>予約の電話番号</span><input id="booking-phone" name="booking.phone" type="tel" value="${esc(b.phone)}" placeholder="0000-00-0000"></label>
      <label class="field"><span>予約サイト<span class="opt">あれば</span></span><input id="booking-url" name="booking.url" type="url" value="${esc(b.bookingUrl)}" placeholder="https://" inputmode="url"></label>
    </div>
    <label class="field"><span>利用者への一言</span><input id="booking-message" name="booking.message" value="${esc(b.message)}" placeholder="前日17時までにお電話ください"></label>
  </section>

  <section class="card" id="sec-calendar">
    <div class="card-head"><span class="num ${done('calendar') ? 'done' : ''}">${done('calendar') ? '✓' : '6'}</span><h2>運行日と時間帯</h2></div>
    <div class="days" role="group" aria-label="運行する曜日">
      ${DAY_LABEL.map(
        (d, i) =>
          `<label class="day ${i === 5 ? 'sat' : ''} ${i === 6 ? 'sun' : ''}"><input type="checkbox" id="day-${i}" name="day.${i}" ${a.calendar.days[i] ? 'checked' : ''}>${d}</label>`,
      ).join('')}
    </div>
    <div class="grid-2">
      <label class="field"><span>開始日<span class="opt">年月日8桁</span></span><input id="cal-start" name="calendar.startDate" value="${esc(a.calendar.startDate)}" placeholder="20260401" inputmode="numeric" maxlength="8"></label>
      <label class="field"><span>終了日<span class="opt">年月日8桁</span></span><input id="cal-end" name="calendar.endDate" value="${esc(a.calendar.endDate)}" placeholder="20270331" inputmode="numeric" maxlength="8"></label>
    </div>

    <div class="closed-block">
      <span class="field-label">お休みの日<span class="opt">祝日・年末年始など</span></span>
      <div class="closed-dates">
        ${(a.calendar.closedDates ?? [])
          .map(
            (d) =>
              // 祝日の札には、日付のそばに名前（成人の日 など）を小さく出す
              `<span class="closed-chip">${esc(fmtYmd(d))}${holidayName(d) ? `<small class="closed-name">${esc(holidayName(d))}</small>` : ''}<button type="button" data-act="closed-remove" data-d="${esc(d)}" class="x" aria-label="${esc(fmtYmd(d))} を削除">×</button></span>`,
          )
          .join('')}
      </div>
      <div class="closed-add-row">
        <input type="date" id="closed-date" aria-label="お休みにする日">
        <button type="button" data-act="closed-add" class="secondary small">この日を休みにする</button>
      </div>
      <div class="holiday-row">
        <button type="button" data-act="${holidaysIn ? 'holiday-remove' : 'holiday-add'}" class="secondary small">${holidaysIn ? '祝日を外す' : '祝日をまとめて入れる'}</button>
        <span class="holiday-note ${holidayNote?.warn ? 'warn' : ''}" id="holiday-note" role="status">${esc(holidayNote?.text)}</span>
      </div>
      ${holidayYearNotes(a.calendar)
        .map((t) => `<p class="hint holiday-year">${esc(t)}</p>`)
        .join('')}
    </div>

    <p class="hint" id="windows-hint">時間帯ごとに1便になります。昼休みがあるなら午前と午後に分けてください。</p>
    <ul class="windows">
      ${a.windows
        .map(
          (w, i) => `<li>
            <div class="window-row">
              <span class="trip">${i + 1}便</span>
              <input id="win-${i}-start" name="window.${i}.start" type="time" value="${esc(w.start)}" aria-label="${i + 1}便の開始">
              <span class="tilde">〜</span>
              <input id="win-${i}-end" name="window.${i}.end" type="time" value="${esc(w.end)}" aria-label="${i + 1}便の終了">
              <button type="button" data-act="window-remove" data-i="${i}" class="x" aria-label="${i + 1}便を削除">×</button>
            </div>
            <label class="win-early-toggle"><input type="checkbox" id="win-${i}-early" name="window.${i}.early" ${w.booking ? 'checked' : ''}>${w.booking && w.booking.type !== 2 ? 'この便だけ別の締切にする' : 'この便だけ前日締切にする'}</label>
            ${
              w.booking && w.booking.type !== 2
                ? // 読み込んだ zip の「この便だけ別の締切」が、前日締切でないとき。入力欄は前日締切のものしか無いので、決まりを文で出す
                  `<div class="indent"><p class="note win-other">この便の締切：${esc(windowRuleText(w.booking))}（読み込んだデータの決まりです。変えるときは、チェックを外して、入れ直してください）</p></div>`
                : w.booking
                ? `<div class="indent"><div class="grid-2">
                     <label class="field"><span>何日前まで</span><input id="win-${i}-lastday" name="winbook.${i}.lastDay" type="number" min="1" inputmode="numeric" value="${esc(w.booking.priorNoticeLastDay ?? 1)}"></label>
                     <label class="field"><span>その日の何時まで</span><input id="win-${i}-lasttime" name="winbook.${i}.lastTime" type="time" value="${esc(w.booking.priorNoticeLastTime ?? '16:30')}"></label>
                   </div></div>`
                : ''
            }
          </li>`,
        )
        .join('')}
    </ul>
    <button type="button" data-act="window-add" class="secondary">時間帯を足す</button>
  </section>

  <section class="card" id="sec-export">
    <div class="card-head"><span class="num ${done('export') ? 'done' : ''}">${done('export') ? '✓' : '7'}</span><h2>確かめて出す</h2></div>
    <div class="grid-2">
      <label class="field"><span>データ公開者名</span><input id="pub-name" name="feedPublisherName" value="${esc(sv.feedPublisherName)}" placeholder="${esc(sv.agency.name || '○○町')}"></label>
      <label class="field"><span>公開者URL</span><input id="pub-url" name="feedPublisherUrl" type="url" value="${esc(sv.feedPublisherUrl)}" placeholder="https://" inputmode="url"></label>
    </div>
    <div id="issues-slot">${renderIssues(issues)}</div>
    <div class="next-steps" id="next-steps">
      <span class="field-label">このあと、すること</span>
      <ol>
        <li><strong>zip を保存する</strong>：これが GTFS-Flex のデータです。庁内の共有フォルダなど、なくならない場所に置いてください。</li>
        <li><strong>正規の検査にかける</strong>：<a href="https://gtfs-validator.mobilitydata.org/" target="_blank" rel="noopener">MobilityData の正規バリデータ</a>で確かめます。</li>
        <li><strong>公開する</strong>：町のホームページに zip を置くか、公共交通オープンデータセンターや GTFSデータリポジトリに、GTFS-Flex を載せられるか相談してください。</li>
        <li><strong>住民に知らせる</strong>：チラシ（A4）を印刷して配れます。
          <a data-act="flyer" class="btn" href="flyer.html#preview" target="_blank" rel="noopener">チラシ（A4）を印刷する</a></li>
        <li><strong>住民に見せるリンクを作る</strong>
          <div class="share" id="share-slot">${renderShare(sv)}</div></li>
      </ol>
    </div>
    <div class="export-extra">
      <button type="button" data-act="reset" class="secondary small">入力を白紙に戻す</button>
    </div>
    <p class="note">入力はこの端末に自動保存されます（次に開いたとき続きから）。ここでの検査は簡易なものです。本番のデータは MobilityData の正規バリデータにもかけてください。</p>
    <p class="note">${ENTRY_NOTICE}</p>
  </section>
  <footer class="panel-foot">
    <p class="source-line">祝日の出典：<a href="${HOLIDAY_SOURCE_URL}" target="_blank" rel="noopener">内閣府「国民の祝日について」</a>（${HOLIDAY_FIRST_YEAR}年〜${HOLIDAY_LAST_YEAR}年の分を抜き出して使っています。${HOLIDAY_FETCHED_ON} 取得）</p>
    ${contactLineHtml()}
  </footer>
  </div>

  <div class="actionbar">
    <span class="status ${statusClass(issues)}">${statusText(issues)}</span>
    <button type="button" data-act="validate" class="secondary">検証する</button>
    <a data-act="preview" class="btn" href="check.html#preview">住民ページで見る</a>
    <button type="button" data-act="download" class="primary">zip を出す</button>
    <p class="bar-note">この端末だけで見られる確認用です。ほかの人には見えません</p>
  </div>
  `
  if (keepFields && patchIssueParts(html)) return
  panelRoot.innerHTML = html
}

// 「住民に見せるリンクを作る」の中身。作る前はボタン、作ったあとはリンク・長さ・注意の文と、小さく「別の端末で続きを直すリンク」
/** 作成画面のいちばん上の知らせ（「既存の Flex を読み込む」の結果。src/ui/importFlex.ts）。読み込めた・読めなかった、は「×」で閉じられる */
function renderImportNote(): string {
  const n = importNotice()
  if (!n) return ''
  return `<div class="import-note ${n.kind}" role="${n.kind === 'error' ? 'alert' : 'status'}">
    <p>${esc(n.text)}</p>
    ${n.kind === 'busy' ? '' : '<button type="button" data-act="import-note-close" class="x" aria-label="この知らせを閉じる">×</button>'}
  </div>`
}

/** 予約の決まりを、画面の言葉で（読み込んだ zip の「この便だけ別の締切」が、前日締切でないときに出す） */
function windowRuleText(b: BookingRule): string {
  if (b.type === 0) return '予約なしで、その場で乗れる'
  if (b.type === 1) return b.priorNoticeDurationMin === undefined ? '当日でも予約できる' : `乗りたい時刻の ${b.priorNoticeDurationMin}分前まで`
  return `${b.priorNoticeLastDay ?? 1}日前の ${b.priorNoticeLastTime ?? ''} まで`
}

function renderShare(sv: DemandService): string {
  if (share && share.service !== sv) share = null
  if (!share) return `<button type="button" data-act="share-make" class="secondary small">リンクを作る</button>`
  if (!share.view || !share.edit) {
    return `<p class="hint">${share.why ? `この入力のままでは、リンクを作れません。${esc(share.why)}。` : 'このブラウザでは、リンクを作れません。'}</p>`
  }
  const n = share.view.length
  return `
    <div class="share-row">
      <input id="share-view" readonly value="${esc(share.view)}" aria-label="住民に見せるリンク">
      <button type="button" data-act="share-copy" data-copy="share-view" class="secondary small">コピーする</button>
    </div>
    <p class="hint">リンクの長さ：${n.toLocaleString('ja-JP')}文字${n > 1000 ? '。長いので、QRコードには向きません。ホームページなどに貼って使ってください' : ''}</p>
    <p class="hint">データを直したら、リンクも作り直して、貼りかえてください</p>
    <div class="share-edit">
      <span>別の端末で続きを直すリンク</span>
      <div class="share-row">
        <input id="share-edit" readonly value="${esc(share.edit)}" aria-label="別の端末で続きを直すリンク">
        <button type="button" data-act="share-copy" data-copy="share-edit" class="secondary small">コピーする</button>
      </div>
    </div>`
}

function statusClass(issues: ScreenIssue[] | null): string {
  if (!issues) return ''
  return issues.some((i) => i.level === 'error') ? 'ng' : 'ok'
}

function statusText(issues: ScreenIssue[] | null): string {
  if (!issues) return '検証してから出力します'
  const e = issues.filter((i) => i.level === 'error').length
  const w = issues.filter((i) => i.level === 'warning').length
  if (e) return `エラー ${e} 件。直してから出せます`
  if (w) return `警告 ${w} 件。出力はできます`
  return '問題ありません。出力できます'
}

// 検証結果。1件ごとに、画面の言葉の文（押すと、そのエリアに切り替わって直す欄まで動く）と、小さい「くわしく」
// （まとめた元の検査結果。ファイル名と英語の項目名は、ここにだけ出す。元の検査結果が無いもの＝入力を見て足したエラーには付けない）。
// 文は src/gtfs/screenIssues.ts が作る
function renderIssues(issues: ScreenIssue[] | null): string {
  if (!issues) return ''
  if (issues.length === 0) {
    return `<div class="result"><p class="ok"><span aria-hidden="true">✓</span><span>ここで確認できる範囲では問題ありません。</span></p></div>`
  }
  const errors = issues.filter((i) => i.level === 'error')
  return `
    <div class="result">
      ${errors.length ? `<p class="ng-head">エラー ${errors.length} 件。このままでは仕様違反になるので、出力を止めています。</p>` : ''}
      <ul class="issues">${issues
        .map((i) => {
          // 画面の言葉に直せたものは、押すと直す欄へ動く。元の文（ファイル名と英語の項目名）は「くわしく」の中にたたむ。
          // 直せなかったものは、元の文しか手がかりが無いので、「くわしく」を開いたままにして見せる
          const known = i.target !== undefined
          // エリアによらないもの（事業者名）は、エリアを切り替えずに動く（data-area を付けない）
          const text = known
            ? `<button type="button" class="issue-go" data-act="issue-goto"${i.area === undefined ? '' : ` data-area="${i.area}"`} data-target="${esc(i.target!)}">${esc(i.text)}</button>`
            : `<span>${esc(i.text)}</span>`
          const more = i.details.length
            ? `<details class="issue-more"${known ? '' : ' open'}><summary>くわしく</summary>${i.details
                .map((d) => `<p><code>${esc(d.file)}</code>${esc(d.message)}</p>`)
                .join('')}</details>`
            : ''
          return `<li class="${i.level}"><span class="lvl">${i.level === 'error' ? 'エラー' : '警告'}</span><div class="issue-body">${text}${more}</div></li>`
        })
        .join('')}</ul>
    </div>`
}

// ── 入力の反映 ────────────────────────────────────

function onChange(e: Event): void {
  const t = e.target as HTMLInputElement
  // 時刻の欄は、入力欄を作り直さずに反映する（keepFields の説明を参照）
  keepFields = t.type === 'time'
  try {
    applyChange(t)
  } finally {
    keepFields = false
  }
}

function applyChange(t: HTMLInputElement): void {
  if (!t.name) return
  const st = getState()
  const sv = st.service
  const a = sv.areas[st.activeArea]
  const v = t.value
  const [head, ...rest] = t.name.split('.')
  if (head === 'zonefile') {
    const file = t.files?.[0]
    if (!file) return
    void file.text().then((text) => {
      try {
        const z = zoneFromGeojson(text)
        const cur = getState()
        const area = cur.service.areas[cur.activeArea]
        updateArea({
          zone: {
            id: area.zone?.id ?? 'zone_1',
            name: area.zone?.name || z.name || '運行区域',
            polygon: z.polygon,
          },
        })
        setState({ mapMode: 'none', draftPolygon: [] })
        fitToService()
        window.alert(`区域を読み込みました（${z.originalPoints}点 → ${z.polygon.length}点に間引き）`)
      } catch (err) {
        window.alert(err instanceof Error ? err.message : '区域ファイルを読み込めませんでした')
      }
    })
    return
  }
  switch (head) {
    case 'agency':
      updateService({ agency: { ...sv.agency, [rest[0]]: v } })
      break
    case 'feedPublisherName':
    case 'feedPublisherUrl':
      updateService({ [head]: v })
      break
    case 'routeName':
    case 'routeId':
      updateArea({ [head]: v })
      break
    case 'pattern':
      updateArea({ pattern: v as OperationPattern })
      break
    case 'zone':
      updateArea({ zone: { id: a.zone?.id ?? 'zone_1', polygon: a.zone?.polygon ?? [], name: v } })
      break
    case 'booking': {
      const b = { ...a.bookingRule }
      if (rest[0] === 'type') {
        b.type = Number(v) as 0 | 1 | 2
        if (b.type === 2) {
          b.priorNoticeLastDay ??= 1
          b.priorNoticeLastTime ??= '17:00'
        }
        if (b.type === 1) b.priorNoticeDurationMin ??= 60
      } else if (rest[0] === 'lastDay') b.priorNoticeLastDay = Number(v)
      else if (rest[0] === 'lastTime') b.priorNoticeLastTime = v
      else if (rest[0] === 'durationMin') b.priorNoticeDurationMin = Number(v)
      else if (rest[0] === 'phone') b.phone = v
      else if (rest[0] === 'url') b.bookingUrl = v
      else if (rest[0] === 'message') b.message = v
      updateArea({ bookingRule: b })
      break
    }
    case 'day': {
      const days = [...a.calendar.days] as typeof a.calendar.days
      days[Number(rest[0])] = t.checked
      updateArea({ calendar: { ...a.calendar, days } })
      break
    }
    case 'calendar':
      updateArea({ calendar: { ...a.calendar, [rest[0]]: v.replace(/\D/g, '') } })
      break
    case 'window': {
      const i = Number(rest[0])
      if (rest[1] === 'early') {
        // 「この便だけ前日締切」。共通ルールの連絡先を引き継いだ上書きルールを付け外しする
        const windows = a.windows.map((w, j) => {
          if (j !== i) return w
          if (!t.checked) return { start: w.start, end: w.end }
          return {
            ...w,
            booking: {
              id: '',
              type: 2 as const,
              priorNoticeLastDay: 1,
              priorNoticeLastTime: '16:30',
              message: a.bookingRule.message,
              phone: a.bookingRule.phone,
              infoUrl: a.bookingRule.infoUrl,
              bookingUrl: a.bookingRule.bookingUrl,
            },
          }
        })
        updateArea({ windows })
      } else {
        const windows = a.windows.map((w, j) => (j === i ? { ...w, [rest[1]]: v } : w))
        updateArea({ windows })
      }
      break
    }
    case 'winbook': {
      const i = Number(rest[0])
      const windows = a.windows.map((w, j) => {
        if (j !== i || !w.booking) return w
        const b = { ...w.booking }
        if (rest[1] === 'lastDay') b.priorNoticeLastDay = Number(v)
        else if (rest[1] === 'lastTime') b.priorNoticeLastTime = v
        return { ...w, booking: b }
      })
      updateArea({ windows })
      break
    }
  }
}

function onClick(e: Event): void {
  const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-act]')
  if (!btn) return
  const st = getState()
  const sv = st.service
  const a = sv.areas[st.activeArea]
  switch (btn.dataset.act) {
    case 'goto': {
      const el = panelRoot.querySelector<HTMLElement>(`#${btn.dataset.target}`)
      el?.scrollIntoView({ block: 'start' })
      break
    }
    case 'issue-goto': {
      // 検証結果の文を押した：そのエリアに切り替え（エリアのチップを押したときと同じ）、直す欄まで動く（goto と同じ動き）。
      // 入力欄が相手のときは、その欄の行（時間帯の1行、ラベルつきの欄）の頭に合わせる
      const i = btn.dataset.area === undefined ? st.activeArea : Number(btn.dataset.area)
      if (i !== st.activeArea && sv.areas[i]) {
        setState({ activeArea: i, mapMode: 'none', draftPolygon: [] })
        fitToService()
      }
      const el = panelRoot.querySelector<HTMLElement>(`#${btn.dataset.target}`)
      ;(el?.closest<HTMLElement>('ul.windows > li, .field') ?? el)?.scrollIntoView({ block: 'start' })
      break
    }
    case 'open-flex':
      // 既存の Flex を読み込む：そのままファイルを選ぶ窓を開く（住民ページには移らない）。
      // 選んだ zip は、作成画面の入力欄と地図に入る（src/ui/importFlex.ts）
      commitFocusedField()
      pickFlexZip()
      return
    case 'import-note-close':
      // いちばん上の知らせを閉じる
      clearImportNotice()
      render()
      return
    case 'show-intro':
      // 使い方：見本（サンプルの町・実例の白鷹町）を読み込むボタンも、この中にある（src/ui/intro.ts）
      showIntro()
      break
    case 'area-select':
      setState({ activeArea: Number(btn.dataset.i), mapMode: 'none', draftPolygon: [] })
      fitToService()
      break
    case 'area-fit-all':
      fitToAll()
      scrollToMapOnPhone()
      break
    case 'area-add':
      setState((s) => ({
        service: { ...s.service, areas: [...s.service.areas, emptyArea(s.service.areas.length + 1)] },
        activeArea: s.service.areas.length,
        mapMode: 'none',
        draftPolygon: [],
        issues: null,
      }))
      break
    case 'area-remove': {
      if (sv.areas.length <= 1) break
      if (!window.confirm(`「${a.routeName || `エリア${st.activeArea + 1}`}」を削除しますか？`)) break
      setState((s) => ({
        service: { ...s.service, areas: s.service.areas.filter((_, i) => i !== s.activeArea) },
        activeArea: Math.max(0, s.activeArea - 1),
        mapMode: 'none',
        draftPolygon: [],
        issues: null,
      }))
      fitToService()
      break
    }
    case 'zone-start':
      setState({ mapMode: 'zone', draftPolygon: [] })
      scrollToMapOnPhone()
      break
    case 'zone-undo':
      setState({ draftPolygon: st.draftPolygon.slice(0, -1) })
      break
    case 'zone-cancel':
      setState({ mapMode: 'none', draftPolygon: [] })
      break
    case 'zone-finish':
      updateArea({ zone: { id: a.zone?.id ?? 'zone_1', name: a.zone?.name || '運行区域', polygon: st.draftPolygon } })
      setState({ mapMode: 'none', draftPolygon: [] })
      break
    case 'zone-clear':
      updateArea({ zone: undefined })
      break
    case 'stop-start':
      setState({ mapMode: 'stop' })
      scrollToMapOnPhone()
      break
    case 'stop-done':
      setState({ mapMode: 'none' })
      break
    case 'stop-remove': {
      const i = Number(btn.dataset.i)
      updateArea({ stops: a.stops.filter((_, j) => j !== i) })
      break
    }
    case 'window-add': {
      const last = a.windows[a.windows.length - 1]
      updateArea({ windows: [...a.windows, last ? { start: last.end, end: '17:00' } : { start: '08:00', end: '17:00' }] })
      break
    }
    case 'window-remove': {
      const i = Number(btn.dataset.i)
      updateArea({ windows: a.windows.filter((_, j) => j !== i) })
      break
    }
    case 'closed-add': {
      const input = panelRoot.querySelector<HTMLInputElement>('#closed-date')
      const ymd = (input?.value ?? '').replace(/-/g, '')
      if (ymd.length !== 8) break
      const dates = [...new Set([...(a.calendar.closedDates ?? []), ymd])].sort()
      updateArea({ calendar: { ...a.calendar, closedDates: dates } })
      break
    }
    case 'closed-remove': {
      const d = btn.dataset.d
      updateArea({ calendar: { ...a.calendar, closedDates: (a.calendar.closedDates ?? []).filter((x) => x !== d) } })
      break
    }
    case 'holiday-add': {
      // 開始日から終了日までの祝日のうち、選んでいる曜日に当たる日を、いま選んでいるエリアのお休みの日に入れる
      const r = addHolidays(a.calendar)
      if (!r || r.added === 0) {
        // 日は入れない（入力は変えない）。文だけ出す
        holidayNote = r
          ? { calendar: a.calendar, text: 'この期間と曜日に当たる祝日は、ありません' }
          : { calendar: a.calendar, text: '先に、開始日と終了日を入れてください', warn: true }
        render()
        break
      }
      const calendar = { ...a.calendar, closedDates: r.closedDates }
      holidayNote = {
        calendar,
        text: r.added === r.total ? `祝日を${r.added}日入れました` : `祝日を${r.added}日入れました（もう入っていた日と合わせて${r.total}日）`,
      }
      updateArea({ calendar })
      break
    }
    case 'holiday-remove': {
      // 祝日だけを外す。祝日でない日（手で入れた年末年始など）は、そのまま残す
      const r = removeHolidays(a.calendar)
      const calendar = { ...a.calendar, closedDates: r.closedDates }
      holidayNote = { calendar, text: `祝日を${r.removed}日外しました` }
      updateArea({ calendar })
      break
    }
    case 'validate':
      setState({ issues: checkService(sv).issues })
      panelRoot.querySelector('#sec-export')?.scrollIntoView({ block: 'start' })
      break
    case 'download': {
      const { files, issues } = checkService(sv)
      setState({ issues })
      if (issues.some((i) => i.level === 'error')) {
        panelRoot.querySelector('#sec-export')?.scrollIntoView({ block: 'start' })
        return
      }
      downloadBytes(buildZip(files), `${sv.agency.id || sv.areas[0]?.routeId || 'gtfs-flex'}.zip`)
      // zip を出したあと、何をすればよいか（「このあと、すること」）まで画面を動かして見せる
      panelRoot.querySelector('#next-steps')?.scrollIntoView({ block: 'start' })
      break
    }
    case 'share-make': {
      // エラーがあるときは作れない（zip と同じ検査）
      const { issues } = checkService(sv)
      if (issues.some((i) => i.level === 'error')) {
        setState({ issues })
        panelRoot.querySelector('#sec-export')?.scrollIntoView({ block: 'start' })
        return
      }
      const page = (name: string): string => new URL(name, location.href).href
      void encodeShare(sv)
        .then(
          (d) => {
            share = { service: sv, view: page('check.html') + SHARE_PREFIX + d, edit: page('index.html') + SHARE_PREFIX + d }
          },
          (e: unknown) => {
            share = { service: sv, why: e instanceof ShareError ? e.message : '' }
          },
        )
        .then(() => {
          // 描き直す（検証結果も出す）。入力がそのあいだに変わっていたら、リンクは出ない
          setState({ issues: getState().service === sv ? issues : null })
          panelRoot.querySelector('#share-slot')?.scrollIntoView({ block: 'nearest' })
        })
      break
    }
    case 'share-copy': {
      const input = panelRoot.querySelector<HTMLInputElement>(`#${btn.dataset.copy}`)
      if (!input) break
      // コピーできなかったときも、リンクを選んだ状態にして、手でコピーできるようにする
      input.select()
      void navigator.clipboard?.writeText(input.value).then(
        () => {
          btn.textContent = 'コピーしました'
          setTimeout(() => {
            if (btn.isConnected) btn.textContent = 'コピーする'
          }, 2000)
        },
        () => {},
      )
      break
    }
    case 'preview': {
      // 住民ページで見る：出力と同じ経路（書く → 読む）を通したデータを置いてから、住民ページへ移る。
      // zip と違い、エラーがあっても見られる（直す手がかりになるので止めない）。
      // 同じタブで開く（新しいタブで開くと、戻ったときに作成画面のタブが2つになり、古いほうの入力で上書きしてしまうため）。
      // リンクの標準の動きは止めて、データを置き終えてから、ここで移る
      e.preventDefault()
      commitFocusedField()
      const now = getState().service
      const view = readFlexFiles(buildFlexFiles(now))
      if (view.areas.length === 0 || !savePreview(view, now.notices)) {
        setState({ issues: checkService(now).issues })
        panelRoot.querySelector('#sec-export')?.scrollIntoView({ block: 'start' })
        return
      }
      leaveTo('check.html#preview')
      return
    }
    case 'flyer': {
      // チラシ：住民ページと同じデータを置いてから、チラシのページへ渡す（エラーがあっても見られる）。
      // ボタンは <a target="_blank">。ここでデータを置いてから、リンクの標準動作で新しいタブが開く
      const view = readFlexFiles(buildFlexFiles(sv))
      if (view.areas.length === 0 || !savePreview(view, sv.notices)) {
        e.preventDefault()
        setState({ issues: checkService(sv).issues })
        panelRoot.querySelector('#sec-export')?.scrollIntoView({ block: 'start' })
        return
      }
      break
    }
    case 'reset': {
      if (!window.confirm('入力をすべて消して白紙に戻しますか？（この端末の自動保存も消えます）')) break
      clearDraft()
      clearImportNotice()
      setState({ service: emptyService(), activeArea: 0, mapMode: 'none', draftPolygon: [], issues: null })
      break
    }
  }
}

/** 入力の途中の欄があれば、確定させる（入力は、欄を離れたときに拾っている。確定しないままページを移ると、その文字は残らない） */
function commitFocusedField(): void {
  const focused = document.activeElement
  if (focused instanceof HTMLElement && panelRoot.contains(focused)) focused.blur()
}

/**
 * 同じタブで、住民ページ（プレビュー）へ移る。
 * ブラウザの「戻る」で戻ってきたときも、最初の画面を出さずに続きを見せるように、いまのアドレスに #back の印を付けておく（読むのは src/main.ts）
 */
function leaveTo(url: string): void {
  history.replaceState(null, '', `${location.pathname}${location.search}#back`)
  location.assign(url)
}

// スマホでは地図が上に固定されているので、描き始めたらパネルの先頭に戻して地図を見せる。
function scrollToMapOnPhone(): void {
  if (window.matchMedia('(min-width: 900px)').matches) return
  panelRoot.scrollTo({ top: 0 })
}
