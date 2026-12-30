// 乗り継ぎ検索の結果を、住民向けの言葉で HTML にする（check.ts から使う）。
// GTFS の項目名は出さない。高齢の方が読める大きさ・言い回しで。

import type { ViewBooking } from '../gtfs/flexReader.ts'
import type { Journey, Leg, StationJourney } from './router.ts'

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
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

/** 時間帯を「7:00〜18:30」に。続いている時間帯（6:30〜7:30 と 7:30〜18:30）は1つにまとめる */
function windowsText(ws: { start: number; end: number }[]): string {
  const sorted = [...ws].sort((a, b) => a.start - b.start)
  const merged: { start: number; end: number }[] = []
  for (const w of sorted) {
    const last = merged[merged.length - 1]
    if (last && w.start <= last.end) last.end = Math.max(last.end, w.end)
    else merged.push({ start: w.start, end: w.end })
  }
  return merged.map((w) => `${fmtTime(w.start)}〜${fmtTime(w.end)}`).join('、')
}

/**
 * Google マップの乗換案内を開くリンク（鉄道などの区間用。時刻はこのアプリに取り込まず、Google マップの側で見てもらう）。
 * 同じ名前の駅がほかにもあるので、駅も名前ではなく緯度,経度で渡す。
 */
export function transitUrl(from: { lat: number; lon: number }, to: { lat: number; lon: number }): string {
  const q = (p: { lat: number; lon: number }): string => encodeURIComponent(`${p.lat.toFixed(6)},${p.lon.toFixed(6)}`)
  return `https://www.google.com/maps/dir/?api=1&origin=${q(from)}&destination=${q(to)}&travelmode=transit`
}

function legHtml(leg: Leg): string {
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
    return `<li class="jr-leg jr-bus" ${color} data-from="${from}" data-to="${to}">
      <span class="jr-ico" aria-hidden="true">🚌</span>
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
    return `<li class="jr-leg jr-rail">
      <span class="jr-ico" aria-hidden="true">🚆</span>
      <div class="jr-body">
        <div class="jr-main">${text}</div>
        <div class="jr-sub">（この区間の時刻は、このページでは調べていません）</div>
        <div class="jr-maplink"><a href="${esc(transitUrl(leg.from, leg.to))}" target="_blank" rel="noopener">この区間を Google マップで調べる</a></div>
      </div>
    </li>`
  }
  if (leg.kind === 'flexOpen') {
    // 駅から先のデマンド交通。駅に着く時刻が分からないので、乗る時刻・着く時刻・「◯時ごろまでに予約」は書かない
    const f = leg.flex
    const station = leg.from.name ?? '駅'
    const tel = f.phone ? `<a class="jr-tel" href="tel:${esc(f.phone.replace(/[^\d+-]/g, ''))}">📞 ${esc(f.phone)}</a>` : ''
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
      <div class="jr-main">${esc(station)}から <b>約${fmtDuration(leg.rideSec)}</b><span class="jr-sub">（迎えの時間を含む目安）</span></div>
      <div class="jr-main">この日に乗れる時間：<b>${windowsText(leg.windows)}</b></div>
      <div class="jr-note">${lead}${esc(bookingRuleText(base))} ${tel}</div>
      ${extra}
    </div>
  </li>`
  }
  const f = leg.flex
  const fromName = leg.fromZone ? '乗りたい場所（区域の中）' : (leg.from.name ?? '乗り場')
  const toName = leg.toZone ? '行き先（区域の中）' : (leg.to.name ?? '降り場')
  const tel = f.phone ? `<a class="jr-tel" href="tel:${esc(f.phone.replace(/[^\d+-]/g, ''))}">📞 ${esc(f.phone)}</a>` : ''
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
export function stationJourneyHtml(sj: StationJourney, dateText?: string): string {
  const name = `${sj.station.name}駅`
  const title = sj.dir === 'in' ? `${esc(name)}まで来れば、行けます` : `${esc(name)}までは、行けます`
  return `<article class="jr jr-station">
    <div class="jr-station-head">
      <span class="jr-station-kicker">途中までの案内</span>
      <div class="jr-times">${title}</div>
      ${dateText ? `<div class="jr-meta">${esc(dateText)}</div>` : ''}
    </div>
    <ol class="jr-legs">${sj.legs.map(legHtml).join('')}</ol>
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
      const kinds = j.legs.filter((l) => l.kind !== 'walk').map((l) => (l.kind === 'bus' ? '🚌' : '🚕'))
      return `<article class="jr" data-jr="${i}">
        <button type="button" class="jr-head" data-jr-pick="${i}" aria-expanded="${i === 0 ? 'true' : 'false'}">
          <div class="jr-times"><b>${fmtTime(j.dep)}</b> 出発 → <b>${fmtTime(j.arr)}</b> 着</div>
          <div class="jr-meta">所要 約${fmtDuration(j.arr - j.dep)}・乗りかえ ${transfers}回 <span class="jr-kinds">${kinds.join(' → ')}</span></div>
        </button>
        <ol class="jr-legs" ${i === 0 ? '' : 'hidden'}>${j.legs.map(legHtml).join('')}</ol>
      </article>`
    })
    .join('')
  // 停留所名を埋める
  return html.replace(/<span class="jr-stop" data-stop="(\d+)"><\/span>/g, (_, idx: string) => esc(stopName(Number(idx))))
}
