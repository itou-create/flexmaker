// 乗り継ぎ検索の結果を、住民向けの言葉で HTML にする（check.ts から使う）。
// GTFS の項目名は出さない。高齢の方が読める大きさ・言い回しで。

import type { ViewBooking } from '../gtfs/flexReader.ts'
import type { Journey, Leg, NearStationGuide, StationJourney, StationOnward } from './router.ts'
import { isSamplePhone } from '../viewText.ts'

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** 予約の電話番号。押すと電話がかかるリンクにする。見本の番号（0000-00-0000）は、リンクにせず文字だけ */
function telHtml(phone: string | undefined): string {
  if (!phone) return ''
  if (isSamplePhone(phone)) return `<span class="jr-tel">📞 ${esc(phone)}</span>`
  return `<a class="jr-tel" href="tel:${esc(phone.replace(/[^\d+-]/g, ''))}">📞 ${esc(phone)}</a>`
}

/** 秒 → "9:05"。24時を超えたら「翌0:10」 */
export function fmtTime(sec: number): string {
  const total = Math.round(sec / 60)
  const h = Math.floor(total / 60)
  const m = total % 60
  const mm = String(m).padStart(2, '0')
  return h >= 24 ? `翌${h - 24}:${mm}` : `${h}:${mm}`
}

export function fmtDuration(sec: number): string {
  const min = Math.max(1, Math.round(sec / 60))
  if (min < 60) return `${min}分`
  const h = Math.floor(min / 60)
  const m = min % 60
  return m === 0 ? `${h}時間` : `${h}時間${m}分`
}

function fmtDist(m: number): string {
  return m >= 950 ? `${(m / 1000).toFixed(1)}km` : `${Math.max(10, Math.round(m / 10) * 10)}m`
}

/** 予約ルールを一言で（journey の Flex 区間に添える） */
export function bookingNote(b: ViewBooking | undefined, dep: number): string {
  if (!b) return '予約が必要です。'
  if (b.type === 0) return '予約なしで、その場で呼べます。'
  if (b.type === 2) {
    const day = (b.lastDay ?? 1) === 1 ? '前の日' : `${b.lastDay}日前`
    return b.lastTime ? `${day}の ${b.lastTime} までに予約してください。` : `${day}までに予約してください。`
  }
  if (b.durationMin && b.durationMin > 0) {
    return `乗る ${b.durationMin}分前（${fmtTime(dep - b.durationMin * 60)} ごろ）までに電話で予約してください。`
  }
  return '当日でも予約できます。'
}

/**
 * 予約の決まりを、乗る時刻を入れずに一言で（駅に着く時刻がまだ分からないときに使う）。
 * 「乗る30分前までに電話で予約してください。」「前の日の 16:30 までに電話で予約してください。」
 */
export function bookingRuleText(b: ViewBooking | undefined): string {
  if (!b) return '電話で予約してください。'
  if (b.type === 0) return '予約なしで、その場で呼べます。'
  if (b.type === 2) {
    const day = (b.lastDay ?? 1) === 1 ? '前の日' : `${b.lastDay}日前`
    return b.lastTime ? `${day}の ${b.lastTime} までに電話で予約してください。` : `${day}までに電話で予約してください。`
  }
  if (b.durationMin && b.durationMin > 0) return `乗る${fmtDuration(b.durationMin * 60)}前までに電話で予約してください。`
  return '当日でも予約できます。電話で予約してください。'
}

/** 同じ予約の決まりか（便ごとの決まりが、エリアの決まりと違うときだけ書き添えるため） */
function sameBooking(a: ViewBooking | undefined, b: ViewBooking | undefined): boolean {
  return bookingRuleText(a) === bookingRuleText(b)
}

/**
 * 時間帯を「8:00〜17:00」に（「この日に乗れる時間」）。渡される時間帯は、時刻表に入れるときに、すき間なく続いていて
 * 予約の締切も同じものを、もうつなげてある（timetable.ts の addFlexView。「いつ走っている？」と同じ決まり）。
 * ここでは、それ以上つなげない。締切の違う時間帯（6:30〜8:00 は前の日まで、8:00〜17:00 は当日）は、分けたまま出す
 */
function windowsText(ws: { start: number; end: number }[]): string {
  return [...ws]
    .sort((a, b) => a.start - b.start)
    .map((w) => `${fmtTime(w.start)}〜${fmtTime(w.end)}`)
    .join('、')
}

/**
 * Google マップの乗換案内を開くリンク（時刻はこのアプリに取り込まず、Google マップの側で見てもらう）。
 * 同じ名前の駅がほかにもあるので、駅も名前ではなく緯度,経度で渡す。
 * 渡す位置は、利用者が地図で押した場所と、このアプリの駅・乗り場・停留所の位置だけ（呼び出し側の決まり）。
 *
 * departSec を渡さないとき：Google の説明書にある形（?api=1&…&travelmode=transit）。日にちと時刻は渡せない（開いた時点の「いま」になる）。
 * departSec を渡したとき：日にちと時刻が入った状態で開く形（/maps/dir/出発/目的/data=!4m6!4m5!2m3!6e0!7e2!8j秒!3e3）。
 *   この形は Google の説明書に載っていない（2027-01-01 に伊藤さんがパソコンの Chrome で確かめた）。スマホの Google マップのアプリで
 *   正しく開くかは確かめていないので、呼び出し側は、パソコンのときだけ departSec を渡す（check.ts の mapsDated）。
 *   departSec は mapsDepartSec で作る（日本の日時を、そのまま世界標準時とみなした UNIX 時刻）
 */
export function transitUrl(from: { lat: number; lon: number }, to: { lat: number; lon: number }, departSec?: number): string {
  if (departSec !== undefined) {
    const at = (p: { lat: number; lon: number }): string => `${p.lat.toFixed(6)},${p.lon.toFixed(6)}`
    return `https://www.google.com/maps/dir/${at(from)}/${at(to)}/data=!4m6!4m5!2m3!6e0!7e2!8j${Math.round(departSec)}!3e3`
  }
  const q = (p: { lat: number; lon: number }): string => encodeURIComponent(`${p.lat.toFixed(6)},${p.lon.toFixed(6)}`)
  return `https://www.google.com/maps/dir/?api=1&origin=${q(from)}&destination=${q(to)}&travelmode=transit`
}

/**
 * transitUrl に渡す出発の時刻。日にち（年・月・日）と、0時からの秒（24時を超えたら翌日になる）から、
 * その日時をそのまま世界標準時とみなした UNIX 時刻（秒）を作る。2027年1月4日 8:00 なら 1799049600
 */
export function mapsDepartSec(y: number, m: number, d: number, secOfDay: number): number {
  return Date.UTC(y, m - 1, d) / 1000 + Math.round(secOfDay / 60) * 60
}

/** 「◯◯駅まで来れば、行けます」の案内に置く、駅に着く時刻の入力欄の中身 */
export interface StationArriveView {
  /** 入力欄に入っている時刻（"08:26"。空なら未入力） */
  value: string
  /** 入れた時刻（0時からの秒） */
  sec?: number
  /** 入れた時刻から先を計算した結果（router.ts の rideFromStation。未入力なら無し） */
  onward?: StationOnward
}

/** 途中までの案内（stationJourneyHtml）に添えるもの */
export interface StationViewOpts {
  /** 見出しの下の「◯月◯日 の行き方です。」 */
  dateText?: string
  /** 駅に着く時刻の入力欄の中身（「駅まで来れば」の向きで、駅から先がデマンド交通のときに使う） */
  arrive?: StationArriveView
  /** 選んだ日が今日でないとき、その日（「1月4日（月）」）。Google マップのリンクには日にちを渡せないので、文で伝える */
  mapDate?: string
  /**
   * 地図の鉄道などの線を、線路の形に沿って描いたとき、範囲の外の側（出発地、逆向きなら行き先）にいちばん近い駅の名前（「赤湯駅」）。
   * 渡したときだけ「線は目安です。…」と書く（線路の形が無く直線で描いたときは渡さない）
   */
  railNear?: string
  /**
   * 出発地（逆向きなら行き先）から railNear の駅までが、歩く距離ではない（直線で 2km を超える。railPath.ts の ACCESS_WALK_MAX_M）とき true。
   * 「◯◯駅までは歩く道」と書かず、「車やバスなどで行く区間」と書く
   */
  railNearFar?: boolean
  /**
   * 出発地（逆向きなら行き先）が、railNear の駅そのもののとき（直線で 100m 以内。railPath.ts の ACCESS_NEAR_M）true。
   * 「◯◯駅までは歩く道」と書かず、「線路に沿って描いています」とだけ書く
   */
  railNearClose?: boolean
  /**
   * 「この区間を Google マップで調べる」に入れる出発の時刻（mapsDepartSec）。日にちと時刻が入った状態で開く形にするとき
   * （パソコン）だけ渡す。渡したときは、mapDate（日にちを変えて調べてください）は渡さない
   */
  mapsSec?: number
}

/**
 * 地図の線についての注意書き（鉄道の行に書く）。線は、出発地から最寄り駅までを「歩く」の線、その先を線路に沿った線で描く。
 * 最寄り駅まで歩く距離ではないとき（far）は、「歩く道」と言わない（川内村の役場から神俣駅までは直線でも約13km。
 * 地図の線も、歩く線ではなく細い灰色の直線にしてある）。
 * 駅への行き方も、乗る路線も調べていない（決めつけない）
 */
function railLineNote(near: string, stationEnd: 'to' | 'from', far: boolean, close: boolean): string {
  // 出発地（行き先）が駅そのもの：もう駅にいるので、「◯◯駅までは歩く道」とは書かない（地図の「歩く」の線も出していない）
  if (close) return '線は目安です。線路に沿って描いています。実際に乗る路線とは違うことがあります。'
  if (far) {
    return stationEnd === 'to'
      ? `線は目安です。${near}までは車やバスなどで行く区間です。その先は線路に沿って描いています。実際に乗る路線とは違うことがあります。`
      : `線は目安です。${near}からは車やバスなどで行く区間です。その手前は線路に沿って描いています。実際に乗る路線とは違うことがあります。`
  }
  return stationEnd === 'to'
    ? `線は目安です。${near}までは歩く道、その先は線路に沿って描いています。実際に乗る路線とは違うことがあります。`
    : `線は目安です。${near}からは歩く道、その手前は線路に沿って描いています。実際に乗る路線とは違うことがあります。`
}

/** 鉄道などの区間の時刻を出せない理由（鉄道の行に書く） */
const RAIL_NO_TIME = 'この区間の時刻表は、このページで使える形で公開されていないため、時刻を出せません。'

/** 入れた時刻では乗れないときの理由（文）。その日に乗れる時間は、続けて「この日に乗れる時間：…」の行で出す */
function onwardFailText(sec: number, o: Extract<StationOnward, { ok: false }>): string {
  const t = fmtTime(sec)
  if (o.reason === 'outside') return `${t} は、乗れる時間の外です。`
  if (o.reason === 'tooLate') return `${t} に乗ると、${fmtTime(o.end ?? sec)} までに行き先に着けません。`
  const b = o.booking
  if (b && b.type === 2) {
    const day = (b.lastDay ?? 1) === 1 ? '前の日' : `${b.lastDay}日前`
    return `${t} に乗るには、${b.lastTime ? `${day}の ${b.lastTime} までに` : `${day}までに`}予約が必要です。予約の締切を過ぎています。`
  }
  if (b && b.durationMin && b.durationMin > 0) return `${t} に乗るには、${fmtTime(sec - b.durationMin * 60)} ごろまでに予約が必要です。予約の締切を過ぎています。`
  return `${t} に乗るための、予約の締切を過ぎています。`
}

/** legHtml に渡す、途中までの案内の事情（通常の経路では渡さない） */
interface StationCtx {
  /** 駅に着く時刻の入力欄を置くとき、その中身 */
  arrive?: StationArriveView
  mapDate?: string
  railNear?: string
  railNearFar?: boolean
  railNearClose?: boolean
  mapsSec?: number
}

function legHtml(leg: Leg, st?: StationCtx): string {
  if (leg.kind === 'walk') {
    return `<li class="jr-leg jr-walk">
      <span class="jr-ico" aria-hidden="true">🚶</span>
      <div class="jr-body"><div class="jr-main">歩く <b>約${fmtDuration(leg.sec)}</b><span class="jr-sub">（${fmtDist(leg.m)}）</span></div></div>
    </li>`
  }
  if (leg.kind === 'bus') {
    const p = leg.pattern
    const from = p.stops[leg.fromIdx]
    const to = p.stops[leg.toIdx]
    const nStops = leg.toIdx - leg.fromIdx
    const head = leg.trip.headsign ? `${esc(leg.trip.headsign)} 行き` : ''
    const color = p.color ? `style="--line-color:${esc(p.color)}"` : ''
    // 時刻表にある鉄道の便（routes.txt の route_type が鉄道）は、印を電車にする
    return `<li class="jr-leg jr-bus${p.rail ? ' jr-train' : ''}" ${color} data-from="${from}" data-to="${to}">
      <span class="jr-ico" aria-hidden="true">${p.rail ? '🚆' : '🚌'}</span>
      <div class="jr-body">
        <div class="jr-route"><span class="jr-chip">${esc(p.routeName)}</span> ${head}</div>
        <div class="jr-main"><b>${fmtTime(leg.dep)}</b> <span class="jr-stop" data-stop="${from}"></span></div>
        <div class="jr-sub">↓ ${nStops}つめ（約${fmtDuration(leg.arr - leg.dep)}）</div>
        <div class="jr-main"><b>${fmtTime(leg.arr)}</b> <span class="jr-stop" data-stop="${to}"></span></div>
      </div>
    </li>`
  }
  if (leg.kind === 'rail') {
    // 範囲の外の区間。時刻表に無いので時刻は書かない
    const station = (leg.stationEnd === 'to' ? leg.to.name : leg.from.name) ?? '駅'
    const text = leg.stationEnd === 'to' ? `${esc(station)}まで：鉄道などで` : `${esc(station)}から先：鉄道などで`
    // 駅に着く時刻を入れてもらうとき（「駅まで来れば」の向きで、駅から先がデマンド交通）だけ、入力欄を置く。
    // 時刻はこのページでは調べない・取り込まない。利用者が Google マップで調べた時刻を、自分で入れる
    const arrive = st?.arrive
    const reason = arrive ? `${RAIL_NO_TIME}Google マップで調べて、${esc(station)}に着く時刻を下に入れてください。` : `${RAIL_NO_TIME}Google マップで調べてください。`
    const mapDate = st?.mapDate ? `<div class="jr-sub jr-mapdate">Google マップでは、日にちを${esc(st.mapDate)}に変えて調べてください。</div>` : ''
    const input = arrive
      ? `<label class="jr-arrive">${esc(station)}に着く時刻
          <input type="time" data-act="station-arrive" value="${esc(arrive.value)}">
        </label>`
      : ''
    return `<li class="jr-leg jr-rail">
      <span class="jr-ico" aria-hidden="true">🚆</span>
      <div class="jr-body">
        <div class="jr-main">${text}</div>
        ${st?.railNear ? `<div class="jr-sub">${esc(railLineNote(st.railNear, leg.stationEnd, st.railNearFar === true, st.railNearClose === true))}</div>` : ''}
        <div class="jr-sub">${reason}</div>
        <div class="jr-maplink"><a href="${esc(transitUrl(leg.from, leg.to, st?.mapsSec))}" target="_blank" rel="noopener">この区間を Google マップで調べる</a></div>
        ${mapDate}
        ${input}
      </div>
    </li>`
  }
  if (leg.kind === 'flexOpen') {
    // 駅に着く時刻が入っていて、その時刻に乗れるなら、乗る時刻・着く時刻・「◯時ごろまでに予約」の行に差し替える
    const onward = st?.arrive?.onward
    if (onward?.ok) return legHtml(onward.leg)
    // 入っていないか、その時刻では乗れない：乗る時刻・着く時刻は書かない。乗れないときは理由を先頭に書く
    const cannot =
      onward && st?.arrive?.sec !== undefined
        ? `<div class="jr-main jr-cannot">${esc(onwardFailText(st.arrive.sec, onward))}</div>`
        : ''
    const f = leg.flex
    const station = leg.from.name ?? '駅'
    const tel = telHtml(f.phone)
    const base = f.booking
    const lead = base && base.type === 0 ? '' : `${esc(station)}に着く時刻が決まったら、`
    // 便ごとに決まりが違う時間帯（朝の便だけ前日締切、など）は、その決まりも書く
    const extra = leg.windows
      .filter((w) => w.booking && !sameBooking(w.booking, base))
      .map((w) => `<div class="jr-note">${fmtTime(w.start)}〜${fmtTime(w.end)} に乗るときは、${esc(bookingRuleText(w.booking))}</div>`)
      .join('')
    return `<li class="jr-leg jr-flex">
    <span class="jr-ico" aria-hidden="true">🚕</span>
    <div class="jr-body">
      <div class="jr-route"><span class="jr-chip jr-chip-flex">${esc(f.areaName || f.serviceName)}</span> 予約制</div>
      ${
        cannot
          ? `${cannot}
      <div class="jr-main">この日に乗れる時間：<b>${windowsText(leg.windows)}</b></div>
      <div class="jr-main">${esc(station)}から <b>約${fmtDuration(leg.rideSec)}</b><span class="jr-sub">（迎えの時間を含む目安）</span></div>`
          : `<div class="jr-main">${esc(station)}から <b>約${fmtDuration(leg.rideSec)}</b><span class="jr-sub">（迎えの時間を含む目安）</span></div>
      <div class="jr-main">この日に乗れる時間：<b>${windowsText(leg.windows)}</b></div>`
      }
      <div class="jr-note">${lead}${esc(bookingRuleText(base))} ${tel}</div>
      ${extra}
    </div>
  </li>`
  }
  const f = leg.flex
  const fromName = leg.fromZone ? '乗りたい場所（区域の中）' : (leg.from.name ?? '乗り場')
  const toName = leg.toZone ? '行き先（区域の中）' : (leg.to.name ?? '降り場')
  const tel = telHtml(f.phone)
  return `<li class="jr-leg jr-flex">
    <span class="jr-ico" aria-hidden="true">🚕</span>
    <div class="jr-body">
      <div class="jr-route"><span class="jr-chip jr-chip-flex">${esc(f.areaName || f.serviceName)}</span> 予約制</div>
      <div class="jr-main"><b>${fmtTime(leg.dep)}</b> ${esc(fromName)}</div>
      <div class="jr-sub">↓ 約${fmtDuration(leg.arr - leg.dep)}（迎えの時間を含む目安）</div>
      <div class="jr-main"><b>${fmtTime(leg.arr)}</b> ${esc(toName)}</div>
      <div class="jr-note">${esc(bookingNote(leg.booking ?? f.booking, leg.dep))} ${tel}</div>
    </div>
  </li>`
}

/**
 * 見つからなかったときの説明（HTML）。
 * 「バス停の目の前なのに遠いと言われる」のは、そのバス会社の時刻表が公開されていない（この画面に入っていない）
 * ときなので、乗り場までの距離の事実に続けて、必ず「何の時刻表で調べたか」「公開していない会社の路線は
 * 調べられない」を添える。
 */
export function noResultHtml(info: {
  /** 調べた時刻表の名前（先頭はこのデマンド交通） */
  used: string[]
  /** 歩ける目安（m） */
  limitM: number
  /** 乗り場・停留所が歩ける目安より遠いとき、その側と距離・最寄りの名前 */
  far?: { side: 'origin' | 'dest'; m: number; name: string }
  /** 読み込めなかった時刻表の名前 */
  failed?: string[]
  /** 出発地と行き先が別々のエリアの区域の中（エリアをまたぐ移動。このページでは調べられない） */
  crossArea?: boolean
}): string {
  const km = (m: number): string => (m >= 9500 ? String(Math.round(m / 1000)) : (m / 1000).toFixed(1))
  const limit = `${(info.limitM / 1000).toFixed(1)}km`
  const parts: string[] = []
  if (info.crossArea) parts.push(`<p>エリアをまたぐ移動は、このページでは調べられません。電話でお問い合わせください。</p>`)
  if (info.far) {
    const side = info.far.side === 'origin' ? '乗りたい場所' : '行き先'
    parts.push(
      `<p>${side}から、調べられる乗り場・停留所までは約${km(info.far.m)}km あります（いちばん近いのは「${esc(info.far.name)}」。歩ける目安は ${limit} まで）。</p>`,
    )
  }
  parts.push(
    `<p>この画面で調べたのは <b>${info.used.map(esc).join('・')}</b> の時刻表です。時刻表を公開していないバス会社の路線は、ここでは調べられません。</p>`,
  )
  if (info.failed && info.failed.length > 0) parts.push(`<p>${esc(info.failed.join('・'))} の時刻表は読み込めませんでした。</p>`)
  return parts.join('')
}

/**
 * 途中までの案内（出発地が範囲の外 → 「◯◯駅まで来れば、行けます」／行き先が範囲の外 → 「◯◯駅までは、行けます」）。
 * 時刻の分からない区間（鉄道など）があるので、全体の所要時間と到着時刻は出さない。
 * 通常の検索で見つかった経路と見分けがつくよう、見出しの上に「途中までの案内」と書く。
 */
export function stationJourneyHtml(sj: StationJourney, opts: StationViewOpts = {}): string {
  const name = `${sj.station.name}駅`
  const title = sj.dir === 'in' ? `${esc(name)}まで来れば、行けます` : `${esc(name)}までは、行けます`
  // 駅に着く時刻の入力欄と、日にちの案内は「駅まで来れば」の向きだけ（逆向きは、時刻を出せない理由の文だけ）。
  // 入力欄は、駅から先がデマンド交通のときだけ置く（駅から歩くだけなら、時刻を入れても変わるものが無い）
  const st: StationCtx =
    sj.dir === 'in'
      ? {
          arrive: sj.legs.some((l) => l.kind === 'flexOpen') ? (opts.arrive ?? { value: '' }) : undefined,
          mapDate: opts.mapDate,
          railNear: opts.railNear,
          railNearFar: opts.railNearFar,
          railNearClose: opts.railNearClose,
          mapsSec: opts.mapsSec,
        }
      : { railNear: opts.railNear, railNearFar: opts.railNearFar, railNearClose: opts.railNearClose, mapsSec: opts.mapsSec }
  return `<article class="jr jr-station">
    <div class="jr-station-head">
      <span class="jr-station-kicker">途中までの案内</span>
      <div class="jr-times">${title}</div>
      ${opts.dateText ? `<div class="jr-meta">${esc(opts.dateText)}</div>` : ''}
    </div>
    <ol class="jr-legs">${sj.legs.map((l) => legHtml(l, st)).join('')}</ol>
  </article>`
}

/**
 * いちばん近い駅までの案内（router.ts の nearStationGuide）。通常の検索でも、途中までの案内でも見つからないときに出す。
 * 「行けます」とは書かない。時刻・所要時間・到着時刻は書かない。
 *  - 鉄道などの行は、途中までの案内と同じ見せ方（線路に沿った線の説明、Google マップのリンク）
 *  - 駅から目的地まで（逆向きは、出発地から駅まで）の行は、直線の距離と、
 *    目的地（出発地）が乗れる範囲の中なら「電話でご確認ください」と予約の電話番号、範囲の外なら「この乗りものが走る範囲の外です。」。
 *    500m 以内なら「歩く 約◯分」だけ（legs に徒歩の区間が入っている）
 * 「範囲の外」ではなく「同じエリアに入っていません」と書くのは、その駅が別のエリアの区域の中にあることがあるため
 * （田村市の都路エリアにいちばん近い駅は大越駅で、大越エリアの中にある）
 */
export function nearStationHtml(g: NearStationGuide, opts: StationViewOpts = {}): string {
  const name = `${g.station.name}駅`
  // 「日にちを◯に変えて調べてください」は、途中までの案内と同じく、駅まで来る向きにだけ出す
  const st: StationCtx = {
    mapDate: g.dir === 'in' ? opts.mapDate : undefined,
    railNear: opts.railNear,
    railNearFar: opts.railNearFar,
    railNearClose: opts.railNearClose,
    mapsSec: opts.mapsSec,
  }
  // 駅から先（逆向きは、駅まで）が歩けない距離のとき：行き方は調べていないので、直線の距離だけを書く
  const gap = (): string => {
    // 距離の書き方は、見つからないときの説明（noResultHtml）と同じ：9.5km 以上は km の整数、それより近ければ小数1桁（1km より近ければ m）
    const dist = `直線で約${g.gapM >= 9500 ? `${Math.round(g.gapM / 1000)}km` : fmtDist(g.gapM)}`
    const head = g.dir === 'in' ? `${esc(name)}から目的地まで：${dist}。` : `出発地から${esc(name)}まで：${dist}。`
    const rest = !g.endInRange
      ? 'この乗りものが走る範囲の外です。'
      : g.dir === 'in'
        ? 'このデータでは、この駅は目的地と同じエリアに入っていません。この駅から乗れるかは、電話でご確認ください。'
        : 'このデータでは、この駅は出発地と同じエリアに入っていません。この駅まで乗れるかは、電話でご確認ください。'
    const tel = g.endInRange ? telHtml(g.phone) : ''
    return `<li class="jr-leg jr-gap">
      <span class="jr-ico" aria-hidden="true">📍</span>
      <div class="jr-body">
        <div class="jr-main">${head}</div>
        <div class="jr-gap-note">${rest}</div>
        ${tel ? `<div class="jr-gap-tel">${tel}</div>` : ''}
      </div>
    </li>`
  }
  const rows = g.legs.map((l) => legHtml(l, st))
  // 徒歩の区間が入っていない（歩けない距離）ときだけ、直線の距離の行を足す。向きに合わせて、鉄道などの行の後ろ（逆向きは前）に置く
  if (!g.legs.some((l) => l.kind === 'walk')) {
    if (g.dir === 'in') rows.push(gap())
    else rows.unshift(gap())
  }
  return `<article class="jr jr-station jr-near">
    <div class="jr-station-head">
      <span class="jr-station-kicker">途中までの案内</span>
      <div class="jr-times">いちばん近い駅は、${esc(name)}です</div>
      ${opts.dateText ? `<div class="jr-meta">${esc(opts.dateText)}</div>` : ''}
    </div>
    <ol class="jr-legs">${rows.join('')}</ol>
  </article>`
}

/**
 * 経路の一覧。停留所名は <span class="jr-stop" data-stop="添字"> で空けてあるので、
 * 呼び出し側が tt.stops の名前を埋める（この部品は Timetable を知らなくてよい）。
 */
export function journeysHtml(journeys: Journey[], stopName: (idx: number) => string): string {
  const html = journeys
    .map((j, i) => {
      const transfers = Math.max(0, j.rides - 1)
      const kinds = j.legs.filter((l) => l.kind !== 'walk').map((l) => (l.kind === 'bus' ? (l.pattern.rail ? '🚆' : '🚌') : '🚕'))
      return `<article class="jr" data-jr="${i}">
        <button type="button" class="jr-head" data-jr-pick="${i}" aria-expanded="${i === 0 ? 'true' : 'false'}">
          <div class="jr-times"><b>${fmtTime(j.dep)}</b> 出発 → <b>${fmtTime(j.arr)}</b> 着</div>
          <div class="jr-meta">所要 約${fmtDuration(j.arr - j.dep)}・乗りかえ ${transfers}回 <span class="jr-kinds">${kinds.join(' → ')}</span></div>
        </button>
        <ol class="jr-legs" ${i === 0 ? '' : 'hidden'}>${j.legs.map((l) => legHtml(l)).join('')}</ol>
      </article>`
    })
    .join('')
  // 停留所名を埋める
  return html.replace(/<span class="jr-stop" data-stop="(\d+)"><\/span>/g, (_, idx: string) => esc(stopName(Number(idx))))
}
