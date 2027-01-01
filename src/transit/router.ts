// 乗り継ぎを考慮した経路探索（RAPTOR 方式の簡易実装）。
//
// 「乗り物に乗る回数」を1回ずつ増やしながら、各停留所への最早到着を更新していく。
// 1回の round で：
//   1. 路線バスなど時刻の決まった便を、前の round で着いた停留所から乗って先の停留所へ
//   2. デマンド交通（Flex）を、乗れる場所（停留所／区域の中の地点）から降りられる場所へ
//      — 時間帯の中なら呼んだ時刻に乗れるとみなし、距離から所要時間を見積もる
//   3. 徒歩で近くの停留所へ移る
// 到着先は「目的地まで歩ける停留所」か「目的地を含む Flex の降車区域」。
//
// 出すのは「到着が早い順に、乗り換え回数が少ないものだけ」（パレート）最大3件。
// 予約の締切（当日◯分前・前日◯時）も見て、間に合わない便は使わない。
//
// デマンド交通の時間帯は、すき間なく続いていて予約の締切も同じものを、つなげて1つとして扱う（timetable.ts の addFlexView。
// 決まりは joinWindows.ts）。同じデマンド交通（同じエリア）から同じデマンド交通への乗りかえは、案内に出さない（2026-12-31）。

import type { ViewBooking } from '../gtfs/flexReader.ts'
import {
  calendarRuns,
  distanceM,
  dowOf,
  flexRideSec,
  insideRings,
  walkSec,
  ymdOf,
  type Rings,
  type TFlex,
  type TPattern,
  type TTrip,
  type TWindow,
  type Timetable,
} from './timetable.ts'

export interface Pt {
  lat: number
  lon: number
  name?: string
}

export type Leg =
  | { kind: 'walk'; from: Pt; to: Pt; sec: number; m: number }
  | { kind: 'bus'; pattern: TPattern; trip: TTrip; fromIdx: number; toIdx: number; dep: number; arr: number }
  | { kind: 'flex'; flex: TFlex; from: Pt; to: Pt; dep: number; arr: number; fromZone: boolean; toZone: boolean; booking?: ViewBooking }
  /**
   * 駅から先のデマンド交通（「◯◯駅まで来れば、行けます」の向きだけ）。駅に着く時刻がこのページでは分からないので、
   * 乗る時刻・着く時刻は持たない。所要の目安（迎えの時間を含む）と、その日に乗れる時間帯だけを持つ
   */
  | { kind: 'flexOpen'; flex: TFlex; from: Pt; to: Pt; rideSec: number; windows: TWindow[] }
  /** 範囲の外の区間（鉄道など）。時刻表に無いので時刻は持たない。stationEnd はどちらの端が駅か */
  | { kind: 'rail'; from: Pt; to: Pt; stationEnd: 'from' | 'to' }

export interface Journey {
  legs: Leg[]
  /** 家を出る時刻（秒） */
  dep: number
  /** 目的地に着く時刻（秒） */
  arr: number
  /** 乗り物に乗る回数 */
  rides: number
  /** 歩く距離の合計（m）。到着が同じなら歩きの少ない方を出す */
  walkM: number
}

export interface SearchOptions {
  /** 利用する日 */
  date: Date
  /** 出発したい時刻（0時からの秒） */
  depSec: number
  /** 予約の締切判定に使う「いま」。省略時は現在時刻 */
  now?: Date
  /** 乗る回数の上限（既定 3） */
  maxRounds?: number
  /** 出発地・目的地から歩く距離の上限（m。既定 1200） */
  accessM?: number
}

/** 乗り継ぎのときに見ておく余裕 */
const TRANSFER_SEC = 120
/** デマンド車両が来るまでの余裕（呼んだ時刻＝乗る時刻として、迎えの到着ぶん） */
const FLEX_BOARD_SEC = 300
/** これより近ければ徒歩区間を出さない */
const NO_WALK_M = 30

interface Label {
  time: number
  kind: 'access' | 'bus' | 'flex' | 'walk'
  round: number
  /** 乗った・歩いた元の停留所。-1 は出発地 */
  prevStop: number
  pattern?: number
  trip?: TTrip
  boardIdx?: number
  alightIdx?: number
  flex?: number
  dep?: number
  /** Flex の乗車地点（区域の中の出発地など、停留所でないとき） */
  fromPt?: Pt
  booking?: ViewBooking
}

/**
 * 予約ルールを当てはめて、実際に乗れる最早時刻を返す。予約が間に合わなければ null。
 * - 当日◯分前まで：利用日がきょうなら「いま＋◯分」より前には乗れない
 * - 前日◯時まで  ：締切（利用日の前日◯時）を過ぎていれば使えない
 */
function applyBooking(pickup: number, b: ViewBooking | undefined, date: Date, now: Date): number | null {
  if (!b || b.type === 0) return pickup
  const todayYmd = ymdOf(now)
  const dateYmd = ymdOf(date)
  const nowSec = now.getHours() * 3600 + now.getMinutes() * 60
  if (b.type === 1) {
    if (dateYmd === todayYmd) return Math.max(pickup, nowSec + (b.durationMin ?? 0) * 60)
    return dateYmd > todayYmd ? pickup : null
  }
  // type 2：前日（lastDay 日前）の lastTime まで
  const deadline = new Date(date)
  deadline.setDate(deadline.getDate() - (b.lastDay ?? 1))
  const dlYmd = ymdOf(deadline)
  if (dlYmd < todayYmd) return null
  if (dlYmd === todayYmd) {
    const m = /^(\d{1,2}):(\d{2})/.exec(b.lastTime ?? '')
    const lastSec = m ? Number(m[1]) * 3600 + Number(m[2]) * 60 : 24 * 3600
    if (nowSec > lastSec) return null
  }
  return pickup
}

/**
 * 時間帯 w のデマンド交通に、depSec 以降でいちばん早く乗れる時刻と、着く時刻。乗れなければ null。
 * 時間帯・予約の締切（applyBooking）・所要（rideSec。迎えの時間 FLEX_BOARD_SEC を含む）の当てはめは、ここ1か所
 * （viaStation の flexLeg と、駅に着く時刻からの計算 rideFromStation で共用する）
 */
function flexRideInWindow(
  w: TWindow,
  rule: ViewBooking | undefined,
  depSec: number,
  rideSec: number,
  date: Date,
  now: Date,
): { pickup: number; arr: number } | null {
  const pickup = applyBooking(Math.max(depSec, w.start), rule, date, now)
  if (pickup === null || pickup > w.end) return null
  const arr = pickup + rideSec
  return arr > w.end ? null : { pickup, arr }
}

/** その日に走る、pattern の idx 番目を time 以降に出る最初の便 */
function earliestTrip(tt: Timetable, p: TPattern, idx: number, time: number, ymd: string, dow: number): TTrip | null {
  const cals = tt.calendars[p.feed]
  for (const t of p.trips) {
    if (t.dep[idx] < time) continue
    if (calendarRuns(cals.get(t.serviceId), ymd, dow)) return t
  }
  return null
}

export function search(tt: Timetable, origin: Pt, dest: Pt, opts: SearchOptions): Journey[] {
  const now = opts.now ?? new Date()
  const maxRounds = opts.maxRounds ?? 3
  const accessM = opts.accessM ?? 1200
  const ymd = ymdOf(opts.date)
  const dow = dowOf(opts.date)
  const n = tt.stops.length

  const labels: (Label | undefined)[][] = [new Array<Label | undefined>(n)]
  const best = new Array<number>(n).fill(Infinity)
  let marked = new Set<number>()

  // 出発地から歩ける停留所
  for (let s = 0; s < n; s++) {
    const st = tt.stops[s]
    const m = distanceM(origin.lat, origin.lon, st.lat, st.lon)
    if (m > accessM) continue
    const t = opts.depSec + (m < NO_WALK_M ? 0 : walkSec(m))
    labels[0][s] = { time: t, kind: 'access', round: 0, prevStop: -1 }
    best[s] = t
    marked.add(s)
  }
  // 目的地まで歩ける停留所
  const egress = new Map<number, number>()
  for (let s = 0; s < n; s++) {
    const st = tt.stops[s]
    const m = distanceM(dest.lat, dest.lon, st.lat, st.lon)
    if (m <= accessM) egress.set(s, m)
  }
  // 出発地を含む乗車区域 / 目的地を含む降車区域を持つ Flex
  const originZoneFlex = new Set<number>()
  const destZoneFlex = new Set<number>()
  tt.flex.forEach((f, fi) => {
    if (f.pickupZones.some((z) => insideRings(origin.lat, origin.lon, z))) originZoneFlex.add(fi)
    if (f.dropZones.some((z) => insideRings(dest.lat, dest.lon, z))) destZoneFlex.add(fi)
  })
  // 乗れる場所・降りられる場所：決まった乗り場に加えて、乗車区域・降車区域の中にある停留所（路線バスのバス停や駅）。
  // 区域の中のバス停でデマンド交通と路線バスを乗りかえられるようにする。内外判定は検索1回につきここで1度だけ
  // （区域の箱で先に絞り、停留所×区域の多角形判定を減らす）
  const stopsInZones = (zones: Rings[]): number[] => {
    const out: number[] = []
    for (const rings of zones) {
      let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity
      for (const ring of rings) for (const [lon, lat] of ring) {
        if (lat < minLat) minLat = lat
        if (lat > maxLat) maxLat = lat
        if (lon < minLon) minLon = lon
        if (lon > maxLon) maxLon = lon
      }
      for (let s = 0; s < n; s++) {
        const st = tt.stops[s]
        if (st.lat < minLat || st.lat > maxLat || st.lon < minLon || st.lon > maxLon) continue
        if (insideRings(st.lat, st.lon, rings)) out.push(s)
      }
    }
    return out
  }
  const pickupAt = tt.flex.map((f) => new Set<number>([...f.pickupStops, ...stopsInZones(f.pickupZones)]))
  const dropAt = tt.flex.map((f) => [...new Set<number>([...f.dropStops, ...stopsInZones(f.dropZones)])])

  const candidates: Journey[] = []
  const ptOf = (s: number): Pt => ({ lat: tt.stops[s].lat, lon: tt.stops[s].lon, name: tt.stops[s].name })

  /** ラベルの連なりを出発地までたどって区間の列にする（出発地側が先頭） */
  function legsTo(label: Label, stop: number): Leg[] {
    const legs: Leg[] = []
    let cur: Label | undefined = label
    let curStop = stop
    while (cur) {
      if (cur.kind === 'access') {
        const to = ptOf(curStop)
        const m = distanceM(origin.lat, origin.lon, to.lat, to.lon)
        if (m >= NO_WALK_M) legs.push({ kind: 'walk', from: origin, to, sec: walkSec(m), m })
        break
      }
      if (cur.kind === 'walk') {
        const from = ptOf(cur.prevStop)
        const to = ptOf(curStop)
        const m = distanceM(from.lat, from.lon, to.lat, to.lon)
        legs.push({ kind: 'walk', from, to, sec: walkSec(m), m })
        curStop = cur.prevStop
        cur = labels[cur.round][curStop]
        continue
      }
      if (cur.kind === 'bus') {
        const p = tt.patterns[cur.pattern!]
        legs.push({
          kind: 'bus',
          pattern: p,
          trip: cur.trip!,
          fromIdx: cur.boardIdx!,
          toIdx: cur.alightIdx!,
          dep: cur.trip!.dep[cur.boardIdx!],
          arr: cur.trip!.arr[cur.alightIdx!],
        })
        curStop = cur.prevStop
        cur = labels[cur.round - 1][curStop]
        continue
      }
      // flex
      const f = tt.flex[cur.flex!]
      const fromZone = cur.prevStop < 0
      legs.push({
        kind: 'flex',
        flex: f,
        from: fromZone ? (cur.fromPt ?? origin) : ptOf(cur.prevStop),
        to: ptOf(curStop),
        dep: cur.dep!,
        arr: cur.time,
        fromZone,
        toZone: false,
        booking: cur.booking,
      })
      if (fromZone) break
      curStop = cur.prevStop
      cur = labels[cur.round - 1][curStop]
    }
    return legs.reverse()
  }

  /** 出発地・目的地と停留所のあいだを歩く時間（NO_WALK_M より近ければ 0。上の「出発地から歩ける停留所」と同じ数え方） */
  const footSec = (m: number): number => (m < NO_WALK_M ? 0 : walkSec(m))

  /**
   * 最初に乗る便（時刻の決まった便。路線バスも鉄道も）の乗る停留所を、出発地に近いほうへ替える。
   * 便をさがすとき（下の「1. 時刻の決まった便」）は、路線の手前の停留所から順に見て、先に乗れた停留所を乗る場所にする。
   * そのため、出発地が駅の目の前でも、歩ける範囲に1つ手前の駅があると「手前の駅まで歩いて乗る」案内になっていた
   * （その便は、このあと目の前の駅にも停まる）。
   * 同じ便があとで停まる停留所（降りる停留所より前）のうち、出発地から歩ける距離（accessM）にあって、歩いて間に合う
   * （出発したい時刻＋歩く時間 ≦ その停留所を出る時刻）ものがあれば、いちばん歩く距離の短い停留所から乗る形にする。
   * 乗る便・降りる停留所・着く時刻は変わらない。家を出る時刻と歩く距離は、finish が直したあとの区間から計算する。
   * 最初の便の前にあるのは、出発地からの徒歩1つか、何も無いか（legsTo の作り）。
   */
  function boardNearer(legs: Leg[]): void {
    const first = legs.findIndex((l) => l.kind !== 'walk')
    const ride = legs[first]
    if (!ride || ride.kind !== 'bus') return
    const stops = ride.pattern.stops
    let bestIdx = ride.fromIdx
    let bestM = distanceM(origin.lat, origin.lon, tt.stops[stops[bestIdx]].lat, tt.stops[stops[bestIdx]].lon)
    for (let i = ride.fromIdx + 1; i < ride.toIdx; i++) {
      const st = tt.stops[stops[i]]
      const m = distanceM(origin.lat, origin.lon, st.lat, st.lon)
      if (m > accessM || m >= bestM) continue
      if (opts.depSec + footSec(m) > ride.trip.dep[i]) continue // 歩いて間に合わない
      bestIdx = i
      bestM = m
    }
    if (bestIdx === ride.fromIdx) return
    const head: Leg[] = bestM >= NO_WALK_M ? [{ kind: 'walk', from: origin, to: ptOf(stops[bestIdx]), sec: walkSec(bestM), m: bestM }] : []
    legs.splice(0, first + 1, ...head, { ...ride, fromIdx: bestIdx, dep: ride.trip.dep[bestIdx] })
  }

  /**
   * 最後に乗る便（時刻の決まった便）の降りる停留所を、目的地に近いほうへ替える。boardNearer と同じ考え方。
   * 同じ便が停まる停留所（乗る停留所よりあと）のうち、目的地から歩ける距離（accessM）にあって、そこで降りて歩いても
   * 着く時刻がいまより遅くならないものがあれば、いちばん歩く距離の短い停留所で降りる形にする。
   * 返すのは、目的地に着く時刻（替えなければ arr のまま。替えたときは、同じか、早くなる）。
   * 最後の便のあとにあるのは、目的地までの徒歩1つか、何も無いか。
   */
  function alightNearer(legs: Leg[], arr: number): number {
    let last = legs.length - 1
    while (last >= 0 && legs[last].kind === 'walk') last--
    const ride = legs[last]
    if (!ride || ride.kind !== 'bus') return arr
    const stops = ride.pattern.stops
    let bestIdx = ride.toIdx
    let bestM = distanceM(dest.lat, dest.lon, tt.stops[stops[bestIdx]].lat, tt.stops[stops[bestIdx]].lon)
    let bestArr = arr
    for (let i = ride.fromIdx + 1; i < stops.length; i++) {
      if (i === ride.toIdx) continue
      const st = tt.stops[stops[i]]
      const m = distanceM(dest.lat, dest.lon, st.lat, st.lon)
      if (m > accessM || m >= bestM) continue
      const t = ride.trip.arr[i] + footSec(m)
      if (t > arr) continue // 着く時刻が遅くなる
      bestIdx = i
      bestM = m
      bestArr = t
    }
    if (bestIdx === ride.toIdx) return arr
    const tail: Leg[] = bestM >= NO_WALK_M ? [{ kind: 'walk', from: ptOf(stops[bestIdx]), to: dest, sec: walkSec(bestM), m: bestM }] : []
    legs.splice(last, legs.length - last, { ...ride, toIdx: bestIdx, arr: ride.trip.arr[bestIdx] }, ...tail)
    return bestArr
  }

  function finish(legs: Leg[], arr: number): void {
    const rides = legs.filter((l) => l.kind !== 'walk').length
    if (rides === 0) return
    // 同じデマンド交通（同じエリア）を続けて2回乗る経路は、案内に出さない。乗るところ（下の「2. デマンド交通」）で外してあるので、
    // ここに来ることは無いはずだが、出す直前にもう一度確かめる
    let prevRide: Leg | undefined
    for (const l of legs) {
      if (l.kind === 'walk') continue
      if (l.kind === 'flex' && prevRide?.kind === 'flex' && prevRide.flex === l.flex) return
      prevRide = l
    }
    // 乗る停留所・降りる停留所を、歩く距離の短いほうへ（手前の駅まで歩かせない）。先に乗る側、そのあと降りる側
    boardNearer(legs)
    arr = alightNearer(legs, arr)
    // 家を出る時刻：最初の乗り物の出発から、そこまでの徒歩を引く
    const first = legs.findIndex((l) => l.kind !== 'walk')
    const firstRide = legs[first] as Exclude<Leg, { kind: 'walk' | 'rail' | 'flexOpen' }>
    const dep = firstRide.dep - (first > 0 ? (legs[0] as { sec: number }).sec : 0)
    const walkM = legs.reduce((a, l) => a + (l.kind === 'walk' ? l.m : 0), 0)
    candidates.push({ legs, dep, arr, rides, walkM })
  }

  // 出発地から歩ける停留所が無くても、出発地が乗車区域の中なら1回目は回る（区域だけの形態で区域の中どうしを調べるとき）
  for (let k = 1; k <= maxRounds && (marked.size > 0 || (k === 1 && originZoneFlex.size > 0)); k++) {
    labels[k] = labels[k - 1].slice()
    const newMarked = new Set<number>()
    const buffer = (prev: Label): number => (prev.kind === 'access' || prev.kind === 'walk' ? 0 : TRANSFER_SEC)
    /**
     * その停留所に、どのデマンド交通で着いたか（tt.flex の添字。デマンド交通でなければ -1）。
     * デマンド交通で着いたあと歩いて移った停留所も、そのデマンド交通で着いたものとして数える
     */
    const arrivedByFlex = (label: Label): number => {
      let cur: Label | undefined = label
      for (let guard = 0; cur && cur.kind === 'walk' && guard < 8; guard++) cur = labels[cur.round][cur.prevStop]
      return cur && cur.kind === 'flex' ? cur.flex! : -1
    }

    // 1. 時刻の決まった便
    const queue = new Map<number, number>()
    for (const s of marked) {
      for (const pi of tt.patternsByStop[s]) {
        const idx = tt.patterns[pi].stops.indexOf(s)
        const cur = queue.get(pi)
        if (cur === undefined || idx < cur) queue.set(pi, idx)
      }
    }
    for (const [pi, startIdx] of queue) {
      const p = tt.patterns[pi]
      let trip: TTrip | null = null
      let boardIdx = -1
      for (let i = startIdx; i < p.stops.length; i++) {
        const s = p.stops[i]
        if (trip && i > boardIdx && trip.arr[i] < best[s]) {
          labels[k][s] = { time: trip.arr[i], kind: 'bus', round: k, prevStop: p.stops[boardIdx], pattern: pi, trip, boardIdx, alightIdx: i }
          best[s] = trip.arr[i]
          newMarked.add(s)
        }
        const prev = labels[k - 1][s]
        if (prev && (!trip || prev.time + buffer(prev) < trip.dep[i])) {
          const t2 = earliestTrip(tt, p, i, prev.time + buffer(prev), ymd, dow)
          if (t2 && (!trip || t2.dep[i] < trip.dep[i])) {
            trip = t2
            boardIdx = i
          }
        }
      }
    }

    // 2. デマンド交通
    tt.flex.forEach((f, fi) => {
      if (!calendarRuns(f.calendar, ymd, dow)) return
      const boards: { time: number; fromStop: number; pt: Pt }[] = []
      for (const s of marked) {
        if (!pickupAt[fi].has(s)) continue
        const prev = labels[k - 1][s]
        if (!prev) continue
        // 同じデマンド交通（同じエリア）で着いた停留所からは、もう一度同じデマンド交通に乗らない（途中で乗りかえさせない）。
        // 続けて乗れるなら、乗った場所から1回で行ける。時間帯の都合で1回では行けないとき（締切の違う時間帯の境目・
        // 時間帯のすき間をまたぐ）も、途中の停留所で降りて乗り直す案内は出さない
        if (arrivedByFlex(prev) === fi) continue
        boards.push({ time: prev.time + buffer(prev), fromStop: s, pt: ptOf(s) })
      }
      if (k === 1 && originZoneFlex.has(fi)) boards.push({ time: opts.depSec, fromStop: -1, pt: origin })
      if (boards.length === 0) return
      for (const b of boards) {
        for (const w of f.windows) {
          const rule = w.booking ?? f.booking
          const pickup = applyBooking(Math.max(b.time, w.start), rule, opts.date, now)
          if (pickup === null || pickup > w.end) continue
          for (const d of dropAt[fi]) {
            if (d === b.fromStop) continue
            const st = tt.stops[d]
            const arr = pickup + FLEX_BOARD_SEC + flexRideSec(distanceM(b.pt.lat, b.pt.lon, st.lat, st.lon))
            if (arr > w.end || arr >= best[d]) continue
            labels[k][d] = { time: arr, kind: 'flex', round: k, prevStop: b.fromStop, flex: fi, dep: pickup, fromPt: b.pt, booking: rule }
            best[d] = arr
            newMarked.add(d)
          }
          // 目的地が降車区域の中なら、そのまま目的地まで
          if (destZoneFlex.has(fi)) {
            const arr = pickup + FLEX_BOARD_SEC + flexRideSec(distanceM(b.pt.lat, b.pt.lon, dest.lat, dest.lon))
            if (arr > w.end) continue
            const head = b.fromStop >= 0 ? legsTo(labels[k - 1][b.fromStop]!, b.fromStop) : []
            head.push({ kind: 'flex', flex: f, from: b.pt, to: dest, dep: pickup, arr, fromZone: b.fromStop < 0, toZone: true, booking: rule })
            finish(head, arr)
          }
        }
      }
    })

    // 3. 徒歩で近くの停留所へ
    for (const s of [...newMarked]) {
      const from = labels[k][s]!
      if (from.kind === 'walk') continue
      for (const { to, sec } of tt.transfers[s] ?? []) {
        const t = from.time + sec
        if (t >= best[to]) continue
        labels[k][to] = { time: t, kind: 'walk', round: k, prevStop: s }
        best[to] = t
        newMarked.add(to)
      }
    }

    // 目的地まで歩ける停留所に着いたら経路として記録
    for (const s of newMarked) {
      const m = egress.get(s)
      if (m === undefined) continue
      const label = labels[k][s]!
      if (label.kind === 'walk') continue // 歩いて着いた停留所からまた歩くのは無駄
      const legs = legsTo(label, s)
      if (m >= NO_WALK_M) legs.push({ kind: 'walk', from: ptOf(s), to: dest, sec: walkSec(m), m })
      finish(legs, label.time + (m >= NO_WALK_M ? walkSec(m) : 0))
    }

    marked = newMarked
  }

  // パレート：到着が早い順に並べ、それまでより乗る回数が少ないものだけ残す
  candidates.sort((a, b) => a.arr - b.arr || a.rides - b.rides || a.walkM - b.walkM || b.dep - a.dep)
  const out: Journey[] = []
  let minRides = Infinity
  for (const j of candidates) {
    if (j.rides >= minRides) continue
    minRides = j.rides
    out.push(j)
  }
  return out.slice(0, 3)
}

export interface SearchResult {
  journeys: Journey[]
  /** 実際に探した日（指定日に無ければ後ろの日） */
  date: Date
  /** 指定日に行き方が無く、別の日の結果を返したとき true */
  shifted: boolean
}

/** 指定の日に行き方が無くて、翌日以降を探すときの、探し始めの時刻（朝 5:00。0時からの秒） */
export const NEXT_DAY_START_SEC = 5 * 3600

/**
 * 指定の日時で探し、無ければ翌日以降（最大 days 日）を朝から探して最初に見つかった日を返す。
 * 「きょうは運休」「もう終バスが出た」でも、利用者に何かしらの行き方を見せるため。
 */
export function searchNextDays(tt: Timetable, origin: Pt, dest: Pt, opts: SearchOptions, days = 7): SearchResult {
  const first = search(tt, origin, dest, opts)
  if (first.length > 0) return { journeys: first, date: opts.date, shifted: false }
  for (let i = 1; i <= days; i++) {
    const d = new Date(opts.date)
    d.setDate(d.getDate() + i)
    const js = search(tt, origin, dest, { ...opts, date: d, depSec: NEXT_DAY_START_SEC })
    if (js.length > 0) return { journeys: js, date: d, shifted: true }
  }
  return { journeys: [], date: opts.date, shifted: false }
}

// ── 範囲の外からの案内（駅から先）2026-12-30 ─────────────────────────────
// 出発地がデマンド交通の範囲の外で、間をつなぐ時刻表が公開データに無いとき（鉄道の時刻表が公開されていない町から来る、など）、
// 「範囲の中の駅まで来れば、そこからデマンド交通で行ける」ことだけを案内する。
// 範囲の外の区間（鉄道など）の時刻は調べない・作らない（kind:'rail' に時刻は無い）。

/** 駅（国土数値情報の鉄道データから駅名と座標だけ。public/data/stations.json） */
export interface Station {
  name: string
  lat: number
  lon: number
}

/** 駅と行き先（出発地）がこの距離以内なら、デマンド交通ではなく徒歩と案内する */
export const STATION_WALK_M = 500

export interface StationJourney {
  /** 'in'：出発地が範囲の外で「◯◯駅まで来れば、行けます」。'out'：行き先が範囲の外で「◯◯駅までは、行けます」 */
  dir: 'in' | 'out'
  station: Station
  /** 範囲の外の区間は kind:'rail'。範囲の中はデマンド交通（'out' は時刻つきの kind:'flex'、'in' は時刻なしの kind:'flexOpen'）か徒歩（kind:'walk'） */
  legs: Leg[]
}

/**
 * 通常の検索で1件も見つからなかったときの、途中までの案内。
 *  a. 出発地が範囲の外・行き先が降車区域の中：そのエリアの乗車区域の中にある駅のうち、行き先にいちばん近い駅から、デマンド交通で行き先まで
 *  b. 出発地が乗車区域の中・行き先が範囲の外：そのエリアの降車区域の中にある駅のうち、出発地にいちばん近い駅まで、デマンド交通で
 * 駅と行き先（出発地）が STATION_WALK_M 以内なら徒歩。運行日・時間帯・予約の締切は search() と同じ判定。
 * ただし a（駅まで来れば）は、駅に着く時刻が分からないので、出発したい時刻（opts.depSec）では絞らない。その日が運行日で、
 * まだ予約が間に合う時間帯が残っているかだけを見て、乗る時刻・着く時刻は出さない（kind:'flexOpen'。2026-12-30）。
 * 出発したい時刻をそのまま駅で乗る時刻にすると、7:30 に遠くの町を出る人が、7:30 に範囲の中の駅で乗ることになってしまうため。
 * 範囲の中に駅が無ければ null（「見つかりませんでした」のまま）。
 * 出発地がどれかのエリアの乗車区域の中にあり、行き先もどれかのエリアの降車区域の中にあるとき（エリアをまたぐ移動。
 * となりのエリアへ行く、など）も null。別のエリアの中を「範囲の外」と見なして「◯◯駅まで鉄道などで」と誤って案内しないため（2026-12-30）。
 */
export function viaStation(tt: Timetable, origin: Pt, dest: Pt, stations: Station[], opts: SearchOptions): StationJourney | null {
  const now = opts.now ?? new Date()
  const ymd = ymdOf(opts.date)
  const dow = dowOf(opts.date)
  const inZones = (p: { lat: number; lon: number }, zones: Rings[]): boolean => zones.some((z) => insideRings(p.lat, p.lon, z))
  const nearestTo = (list: Station[], p: Pt): Station | null => {
    let best: Station | null = null
    let bm = Infinity
    for (const s of list) {
      const m = distanceM(s.lat, s.lon, p.lat, p.lon)
      if (m < bm) {
        bm = m
        best = s
      }
    }
    return best
  }
  const stPt = (s: Station): Pt => ({ lat: s.lat, lon: s.lon, name: `${s.name}駅` })
  const walk = (from: Pt, to: Pt): Leg => {
    const m = distanceM(from.lat, from.lon, to.lat, to.lon)
    return { kind: 'walk', from, to, sec: walkSec(m), m }
  }
  /** 運行日・時間帯・予約の締切を当てはめた from→to のデマンド区間（乗れなければ null） */
  const flexLeg = (f: TFlex, from: Pt, to: Pt, fromZone: boolean, toZone: boolean): Leg | null => {
    if (!calendarRuns(f.calendar, ymd, dow)) return null
    const rideSec = FLEX_BOARD_SEC + flexRideSec(distanceM(from.lat, from.lon, to.lat, to.lon))
    for (const w of f.windows) {
      const rule = w.booking ?? f.booking
      const r = flexRideInWindow(w, rule, opts.depSec, rideSec, opts.date, now)
      if (r) return { kind: 'flex', flex: f, from, to, dep: r.pickup, arr: r.arr, fromZone, toZone, booking: rule }
    }
    return null
  }
  /**
   * 駅 → 行き先のデマンド区間（時刻なし）。出発したい時刻では絞らず、その日が運行日で、予約がまだ間に合う時間帯
   * （きょうなら、いまから予約して乗っても時間帯の終わりまでに着ける）が1つでも残っていれば、その時間帯を返す
   */
  const flexOpenLeg = (f: TFlex, from: Pt, to: Pt): Leg | null => {
    if (!calendarRuns(f.calendar, ymd, dow)) return null
    const rideSec = FLEX_BOARD_SEC + flexRideSec(distanceM(from.lat, from.lon, to.lat, to.lon))
    const windows = f.windows.filter((w) => {
      const pickup = applyBooking(w.start, w.booking ?? f.booking, opts.date, now)
      return pickup !== null && pickup + rideSec <= w.end
    })
    return windows.length > 0 ? { kind: 'flexOpen', flex: f, from, to, rideSec, windows } : null
  }

  if (tt.flex.some((f) => inZones(origin, f.pickupZones)) && tt.flex.some((f) => inZones(dest, f.dropZones))) return null

  for (const f of tt.flex) {
    const originIn = inZones(origin, f.pickupZones)
    const destIn = inZones(dest, f.dropZones)
    if (destIn && !originIn) {
      const st = nearestTo(stations.filter((s) => inZones(s, f.pickupZones)), dest)
      if (!st) continue
      const sp = stPt(st)
      const rail: Leg = { kind: 'rail', from: origin, to: sp, stationEnd: 'to' }
      if (distanceM(sp.lat, sp.lon, dest.lat, dest.lon) <= STATION_WALK_M) return { dir: 'in', station: st, legs: [rail, walk(sp, dest)] }
      const leg = flexOpenLeg(f, sp, dest)
      if (leg) return { dir: 'in', station: st, legs: [rail, leg] }
    } else if (originIn && !destIn) {
      const st = nearestTo(stations.filter((s) => inZones(s, f.dropZones)), origin)
      if (!st) continue
      const sp = stPt(st)
      const rail: Leg = { kind: 'rail', from: sp, to: dest, stationEnd: 'from' }
      if (distanceM(origin.lat, origin.lon, sp.lat, sp.lon) <= STATION_WALK_M) return { dir: 'out', station: st, legs: [walk(origin, sp), rail] }
      const leg = flexLeg(f, origin, sp, true, false)
      if (leg) return { dir: 'out', station: st, legs: [leg, rail] }
    }
  }
  return null
}

/** 駅に着く時刻から先を計算した結果（rideFromStation） */
export type StationOnward =
  | { ok: true; leg: Extract<Leg, { kind: 'flex' }> }
  | {
      ok: false
      /** outside：乗れる時間帯の外。tooLate：その時間帯の終わりまでに行き先に着けない。booking：予約の締切を過ぎている */
      reason: 'outside' | 'tooLate' | 'booking'
      /** tooLate のとき、その時間帯の終わり（秒） */
      end?: number
      /** booking のとき、その時間帯の予約の決まり */
      booking?: ViewBooking
    }

/**
 * 駅に着く時刻（arriveSec。0時からの秒）から、その先のデマンド交通の乗る時刻・着く時刻を出す
 * （「◯◯駅まで来れば、行けます」の向き。open は viaStation が返した時刻なしの区間）。
 * 駅に着く時刻を受け取って先を計算するのは、この関数1つにまとめてある。いまは利用者が画面に入れた時刻を渡しているが、
 * 鉄道の時刻表のデータが手に入れば、手入力の代わりにその時刻を渡せば同じ計算になる。
 * 計算は viaStation の flexLeg と同じ（運行日・時間帯・予約の締切・迎えの時間＝flexRideInWindow）。
 * 駅に着いた時刻より前に乗ることはなく、その時刻に乗れないとき（時間帯の外・予約の締切を過ぎている）は、
 * 別の時刻や別の日にずらさずに、乗れない理由を返す。
 */
export function rideFromStation(open: Extract<Leg, { kind: 'flexOpen' }>, arriveSec: number, date: Date, now: Date = new Date()): StationOnward {
  const f = open.flex
  let fail: StationOnward = { ok: false, reason: 'outside' }
  if (!calendarRuns(f.calendar, ymdOf(date), dowOf(date))) return fail
  for (const w of f.windows) {
    if (arriveSec < w.start || arriveSec > w.end) continue
    const rule = w.booking ?? f.booking
    const r = flexRideInWindow(w, rule, arriveSec, open.rideSec, date, now)
    // 予約の都合で乗る時刻が後ろにずれるとき（きょうで、いまから予約しても間に合わない）は、ずらさずに「乗れない」とする
    if (r && r.pickup === arriveSec) {
      return { ok: true, leg: { kind: 'flex', flex: f, from: open.from, to: open.to, dep: r.pickup, arr: r.arr, fromZone: false, toZone: true, booking: rule } }
    }
    const bookable = applyBooking(arriveSec, rule, date, now)
    fail = bookable === null || bookable > arriveSec ? { ok: false, reason: 'booking', booking: rule } : { ok: false, reason: 'tooLate', end: w.end }
  }
  return fail
}

// ── いちばん近い駅までの案内 2027-01-01 ─────────────────────────────
// 通常の検索でも、途中までの案内（viaStation）でも見つからないとき（行き先のエリアの区域の中に駅が1つも無い、など）、
// 「見つかりませんでした」で終わらせず、いちばん近い駅までの鉄道などの区間と、駅から先の直線の距離だけを伝える。
// 「行けます」とは言わない。時刻・所要時間・到着時刻は作らない（駅から先に乗れるかは、電話で確かめてもらう）。
// search()・viaStation() の探し方は変えていない。

/** 出発地と行き先が、直線でこの距離（m）を超えるときは、いちばん近い駅までの案内を出さない（線路の形をたどる上限 RAIL_MAX_M と同じ） */
export const NEAR_GUIDE_MAX_M = 150_000

export interface NearStationGuide {
  /**
   * 'in'：駅まで鉄道などで来て、その先が行き先（出発地が乗れる範囲の外）。
   * 'out'：出発地から駅まで行き、その先が鉄道など（出発地が乗れる範囲の中で、行き先が外）
   */
  dir: 'in' | 'out'
  /** 見出しの駅。'in' は行き先に、'out' は出発地に、いちばん近い駅 */
  station: Station
  /**
   * 地図に描く区間：鉄道などの区間（kind:'rail'）と、駅からその端までが STATION_WALK_M 以内のときの徒歩（kind:'walk'）。
   * 歩けない距離のときは、駅から先（'out' は駅まで）の区間は入れない（行き方を調べていないので、線も描かない）
   */
  legs: Leg[]
  /** 駅と、その端（'in' は行き先、'out' は出発地）の直線の距離（m） */
  gapM: number
  /** その端が、乗れる範囲（どれかのエリアの区域の中か、乗り場・降り場から歩ける所）か */
  endInRange: boolean
  /** その端が入っているエリアの予約の電話番号（endInRange のときだけ） */
  phone?: string
}

/**
 * いちばん近い駅までの案内。通常の検索（search）でも viaStation でも見つからなかったときに呼ぶ。
 *  - 出発地が乗れる範囲の外：行き先にいちばん近い駅まで鉄道など（'in'）。行き先が範囲の中なら、その先は電話で確かめてもらう
 *  - 出発地が乗れる範囲の中で、行き先が外：出発地にいちばん近い駅から先が鉄道など（'out'）
 * 「乗れる範囲の中」は、どれかのエリアの区域の中か、乗り場（行き先は降り場）から accessM 以内。
 * 次のときは null（「見つかりませんでした」のまま）：
 *  - 出発地も行き先も乗れる範囲の中（エリアをまたぐ移動、または運行日・予約の締切で乗れない）
 *  - 出発地と行き先が直線で NEAR_GUIDE_MAX_M を超える
 *  - 出発地にいちばん近い駅と、行き先にいちばん近い駅が同じ（鉄道などの区間が無い）
 *  - その駅が、行き先（'out' は出発地）と同じエリアに入っている（「同じエリアに入っていません」と書けない。
 *    viaStation が、運行日や予約の締切のために見つけられなかったとき）
 */
export function nearStationGuide(tt: Timetable, origin: Pt, dest: Pt, stations: Station[], accessM: number): NearStationGuide | null {
  const near = (p: { lat: number; lon: number }, stops: number[]): boolean =>
    stops.some((i) => distanceM(p.lat, p.lon, tt.stops[i].lat, tt.stops[i].lon) <= accessM)
  const pickIn = (f: TFlex, p: { lat: number; lon: number }): boolean => f.pickupZones.some((z) => insideRings(p.lat, p.lon, z)) || near(p, f.pickupStops)
  const dropIn = (f: TFlex, p: { lat: number; lon: number }): boolean => f.dropZones.some((z) => insideRings(p.lat, p.lon, z)) || near(p, f.dropStops)
  const nearestTo = (p: Pt): Station | null => {
    let best: Station | null = null
    let bm = Infinity
    for (const s of stations) {
      const m = distanceM(s.lat, s.lon, p.lat, p.lon)
      if (m < bm) {
        bm = m
        best = s
      }
    }
    return best
  }
  const stPt = (s: Station): Pt => ({ lat: s.lat, lon: s.lon, name: `${s.name}駅` })
  const walk = (from: Pt, to: Pt, m: number): Leg => ({ kind: 'walk', from, to, sec: walkSec(m), m })

  const originF = tt.flex.find((f) => pickIn(f, origin))
  const destF = tt.flex.find((f) => dropIn(f, dest))
  if (originF && destF) return null
  if (distanceM(origin.lat, origin.lon, dest.lat, dest.lon) > NEAR_GUIDE_MAX_M) return null
  const so = nearestTo(origin)
  const sd = nearestTo(dest)
  if (!so || !sd || so === sd) return null

  if (originF) {
    // 出発地は範囲の中、行き先は外：出発地にいちばん近い駅から先が、鉄道など
    if (tt.flex.some((f) => pickIn(f, origin) && dropIn(f, so))) return null
    const sp = stPt(so)
    const gapM = distanceM(origin.lat, origin.lon, so.lat, so.lon)
    const rail: Leg = { kind: 'rail', from: sp, to: dest, stationEnd: 'from' }
    return { dir: 'out', station: so, legs: gapM <= STATION_WALK_M ? [walk(origin, sp, gapM), rail] : [rail], gapM, endInRange: true, phone: originF.phone }
  }
  // 出発地は範囲の外：行き先にいちばん近い駅まで、鉄道など
  if (destF && tt.flex.some((f) => dropIn(f, dest) && pickIn(f, sd))) return null
  const sp = stPt(sd)
  const gapM = distanceM(sd.lat, sd.lon, dest.lat, dest.lon)
  const rail: Leg = { kind: 'rail', from: origin, to: sp, stationEnd: 'to' }
  return { dir: 'in', station: sd, legs: gapM <= STATION_WALK_M ? [rail, walk(sp, dest, gapM)] : [rail], gapM, endInRange: !!destF, phone: destF?.phone }
}

export interface StationResult {
  journey: StationJourney
  date: Date
  shifted: boolean
}

/** viaStation を指定日で試し、無ければ翌日以降（最大 days 日）を朝から試す（searchNextDays と同じ考え方） */
export function viaStationNextDays(tt: Timetable, origin: Pt, dest: Pt, stations: Station[], opts: SearchOptions, days = 7): StationResult | null {
  const first = viaStation(tt, origin, dest, stations, opts)
  if (first) return { journey: first, date: opts.date, shifted: false }
  for (let i = 1; i <= days; i++) {
    const d = new Date(opts.date)
    d.setDate(d.getDate() + i)
    const j = viaStation(tt, origin, dest, stations, { ...opts, date: d, depSec: NEXT_DAY_START_SEC })
    if (j) return { journey: j, date: d, shifted: true }
  }
  return null
}
