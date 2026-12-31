// 「検証する」「zip を出す」の結果を、GTFS を知らない担当者に分かる言葉にする。
//
// ファイルの検査（validate.ts）は変えない。ここでは、入力（DemandService）を先に見て「どのエリアの、どの欄が
// 抜けているか」を調べ、その抜けが原因で出たファイルのエラーを、画面の言葉の1件にまとめ直す：
//   - 入力の抜けが見つかっても、それが原因のエラーをファイルの検査が出していなければ、何も出さない
//     （エラーになる・ならないは、ファイルの検査で決まる。例外は、下の「ここで足すエラー」の3つだけ）
//   - 同じ原因のエラー（区域が無いと、乗る側・降りる側の2行と、便の数だけ出る）は1件にまとめる
//   - 画面の言葉に直せなかったエラーは、決まった文を1行出し、いままでの文（ファイル名と英語の項目名つき）を
//     そのまま「くわしく」の中に入れる。捨てない
//
// ここで足すエラー（2026-12-31）。ファイルの検査（Flex 固有の決まりを見る）は何も言わないが、使えないデータになる入力の抜け。
// 入力を見てエラーにし、出力を止める（元の検査結果は無いので「くわしく」は付かない）：
//   - 事業者名が空
//   - 走る曜日が1つも選ばれていない（エリアごと）
//   - 時間帯が1つも無い（エリアごと）
//
// ファイルのエラーとの対応は、flexWriter.ts が付ける ID（便 = `${routeId}_t${n}`、区域 = `${routeId}_${zone.id}`、
// 場所の集まり = `${routeId}_stops`、予約の決まり = `${routeId}_b${n}`）と、validate.ts の文で取る。
// どちらかを変えたら、ここの文も合わせること（合わなくなっても、エラーは「直せなかったもの」として残る）。

import type { BookingRule, DemandService, GtfsFiles, OperationPattern, ScreenIssue, ValidationIssue } from '../types.ts'
import { buildFlexFiles, needsStops, needsZone } from './flexWriter.ts'
import { validateFlexFiles } from './validate.ts'

/** 画面の言葉に直せなかったものに出す文 */
const LEFTOVER_TEXT = {
  error: '出力するデータに、決まりに合わないところがあります。',
  warning: '出力するデータに、気をつけたほうがよいところがあります。',
}

/** 「決まった乗降場所」が、その運行形態で何にあたるか */
function stopWord(p: OperationPattern): string {
  if (p === 'zone_to_point') return '降りる場所'
  if (p === 'point_to_zone') return '乗る場所'
  return '乗り降りする場所'
}

/** "7:00" "07:00" "07:00:00" → 秒。時刻の形でなければ null（validate.ts と同じ読み方） */
function toSec(t: string): number | null {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(t.trim())
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] ?? 0) : null
}

function noContact(b: BookingRule): boolean {
  return !b.phone && !b.bookingUrl && !b.infoUrl
}

/** ファイルを作り、検査し、結果を画面の言葉にまとめる。files は zip にそのまま使える */
export function checkService(sv: DemandService): { files: GtfsFiles; issues: ScreenIssue[] } {
  const files = buildFlexFiles(sv)
  return { files, issues: toScreenIssues(sv, validateFlexFiles(files)) }
}

export function toScreenIssues(sv: DemandService, fileIssues: ValidationIssue[]): ScreenIssue[] {
  // まだ説明のついていない検査結果。説明がついたものから抜いていく
  const rest = fileIssues.slice()
  /** file と文がぴったり同じものを1つ抜く。無ければ空 */
  const take = (file: string, message: string): ValidationIssue[] => {
    const k = rest.findIndex((x) => x.file === file && x.message === message)
    return k < 0 ? [] : rest.splice(k, 1)
  }
  /** at は並べる位置（エリアの添字。エリアによらないものは -1 で、いちばん前）、order はパネルの欄の並び順 */
  const found: (ScreenIssue & { at: number; order: number })[] = []
  /** 抜けが原因の検査結果（details）が1つでもあるときだけ、画面の1件にする */
  const add = (area: number, order: number, target: string, text: string, details: ValidationIssue[]): void => {
    if (details.length === 0) return
    found.push({ level: details.some((d) => d.level === 'error') ? 'error' : 'warning', text, area, target, details, at: area, order })
  }
  /** ここで足すエラー（ファイルの検査には無い）。area を省くと、エリアによらないもの */
  const addOwn = (order: number, target: string, text: string, area?: number): void => {
    found.push({ level: 'error', text, area, target, details: [], at: area ?? -1, order })
  }
  const nameOf = (i: number): string => sv.areas[i].routeName || `エリア${i + 1}`

  // 事業者名（ここで足すエラー）
  if (!sv.agency.name.trim()) addOwn(0, 'agency-name', '事業者名が入っていません。')

  // 路線ID が同じ（または、どれも空の）エリアがあると、路線ID から作る区域の ID と、乗降場所の ID が重なる
  const byRoute = new Map<string, number[]>()
  sv.areas.forEach((a, i) => byRoute.set(a.routeId, [...(byRoute.get(a.routeId) ?? []), i]))
  for (const [R, idx] of byRoute) {
    if (idx.length < 2) continue
    /** 同じ ID を持つエリアが n 個あると、重複のエラーは n-1 個出る。その分だけ抜く */
    const dups = (ids: string[][], messages: (id: string) => [string, string][]): ValidationIssue[] => {
      const count = new Map<string, number>()
      for (const one of ids) for (const id of new Set(one)) count.set(id, (count.get(id) ?? 0) + 1)
      const got: ValidationIssue[] = []
      for (const [id, n] of count) {
        for (let k = 1; k < n; k++) {
          for (const [file, message] of messages(id)) {
            const d = take(file, message)
            got.push(...d)
            if (d.length) break
          }
        }
      }
      return got
    }
    const zoneIds = idx.map((i) => (needsZone(sv.areas[i].pattern) && sv.areas[i].zone ? [sv.areas[i].zone!.id] : []))
    const stopIds = idx.map((i) => (needsStops(sv.areas[i].pattern) ? sv.areas[i].stops.map((st) => st.id) : []))
    const details = [
      ...dups(zoneIds, (id) => [['locations.geojson', `id "${R}_${id}" が重複しています`]]),
      // 乗降場所の ID は、ほかの路線が先に使っていると、頭に路線ID が付く（flexWriter）。どちらの形でも探す
      ...dups(stopIds, (id) => [
        ['stops.txt', `stop_id "${id}" が重複しています`],
        ['stops.txt', `stop_id "${R}_${id}" が重複しています`],
      ]),
    ]
    const what = R ? '路線IDが同じです' : '路線IDが入っていません'
    add(idx[idx.length - 1], 0, 'route-id', `${idx.map(nameOf).join('と')}：${what}。エリアごとに違う路線IDを入れてください。`, details)
  }

  sv.areas.forEach((a, i) => {
    const name = nameOf(i)
    const R = a.routeId
    /** j 番目の便の、乗る側・降りる側の行に出た msg を抜く */
    const rowsOf = (j: number, msg: string): ValidationIssue[] =>
      [1, 2].flatMap((n) => take('stop_times.txt', `${R}_t${j + 1}#${n}: ${msg}`))
    const rows = (msg: string): ValidationIssue[] => a.windows.flatMap((_, j) => rowsOf(j, msg))

    // 区域
    if (needsZone(a.pattern) && !a.zone) {
      add(i, 1, 'sec-zone', `${name}：区域がまだ描かれていません。`, rows('stop_id / location_group_id / location_id はちょうど1つだけ指定します（今は 0 個）'))
    } else if (needsZone(a.pattern) && a.zone && a.zone.polygon.length < 3) {
      // 区域の名前だけ入れて、まだ描いていない
      add(i, 1, 'sec-zone', `${name}：区域がまだ描かれていません。`, take('locations.geojson', `id "${R}_${a.zone.id}": ポリゴンの頂点が足りません（閉じた環で4点以上）`))
    }

    // 決まった乗降場所
    if (needsStops(a.pattern) && a.stops.length === 0) {
      add(i, 2, 'sec-stops', `${name}：${stopWord(a.pattern)}がまだ1つもありません。`, rows(`location_group_id "${R}_stops" が location_groups.txt にありません`))
    }

    // 予約のしかた（エリア共通の決まり）
    const b = a.bookingRule
    const LAST_TIME_MSG = 'prior_notice_last_day と prior_notice_last_time は両方書くか両方空にします'
    const NO_CONTACT_MSG = '電話番号・予約URL・案内URLのどれも無いと、利用者は予約方法が分かりません'
    if (b.type === 2 && !b.priorNoticeLastTime) {
      add(i, 3, 'booking-lasttime', `${name}：予約の「その日の何時まで」が入っていません。`, take('booking_rules.txt', `${R}_b1: ${LAST_TIME_MSG}`))
    }
    // 便ごとの決まり（「この便だけ前日締切にする」）。ID は、付いている便の順に b2, b3, …
    const overrides: { j: number; id: string; rule: BookingRule }[] = []
    a.windows.forEach((w, j) => {
      if (w.booking) overrides.push({ j, id: `${R}_b${overrides.length + 2}`, rule: w.booking })
    })
    if (noContact(b)) {
      // 共通の決まりに連絡先が無いと、それを引き継いだ便ごとの決まりにも無い。原因は同じなので1件にする
      const details = [
        ...take('booking_rules.txt', `${R}_b1: ${NO_CONTACT_MSG}`),
        ...overrides.filter((o) => noContact(o.rule)).flatMap((o) => take('booking_rules.txt', `${o.id}: ${NO_CONTACT_MSG}`)),
      ]
      add(i, 3, 'booking-phone', `${name}：予約の電話番号と予約サイトが、どちらも入っていません。利用者は予約のしかたが分かりません。`, details)
    }

    // 運行日と時間帯：曜日と、時間帯の数（ここで足すエラー）。
    // 走る日を1日ずつ足したデータ（extraDates。画面からは入れられない）は、曜日が無くても走る日があるので、エラーにしない
    if (!a.calendar.days.some(Boolean) && !(a.calendar.extraDates ?? []).length) {
      addOwn(3.5, 'sec-calendar', `${name}：走る曜日が選ばれていません。`, i)
    }
    if (a.windows.length === 0) addOwn(4, 'windows-hint', `${name}：走る時間帯が入っていません。`, i)

    // 運行日と時間帯（便ごと）
    a.windows.forEach((w, j) => {
      const n = j + 1
      const [s, e] = [w.start.trim(), w.end.trim()]
      if (!s || !e) {
        const details = [
          ...rowsOf(j, 'location_group_id / location_id を使うときは start/end_pickup_drop_off_window が必須です'),
          ...rowsOf(j, '窓の開始と終了は両方書きます'),
        ]
        const which = !s && !e ? '始まりと終わりの時刻' : !s ? '始まりの時刻' : '終わりの時刻'
        add(i, 4, `win-${j}-${s ? 'end' : 'start'}`, `${name}：${n}便の${which}が入っていません。`, details)
      } else {
        const [ss, es] = [toSec(s), toSec(e)]
        if (ss !== null && es !== null && es <= ss) {
          const text = es === ss ? `${name}：${n}便の始まりと終わりの時刻が同じです。` : `${name}：${n}便の終わりの時刻が、始まりの時刻より前です。`
          add(i, 4, `win-${j}-end`, text, rowsOf(j, '窓の終了が開始より前です'))
        }
      }
    })
    for (const o of overrides) {
      const n = o.j + 1
      if (o.rule.type === 2 && !o.rule.priorNoticeLastTime) {
        add(i, 4, `win-${o.j}-lasttime`, `${name}：${n}便の「その日の何時まで」が入っていません。`, take('booking_rules.txt', `${o.id}: ${LAST_TIME_MSG}`))
      }
      if (noContact(o.rule) && !noContact(b)) {
        // チェックを入れたあとで、予約の電話番号などを入れた：便ごとの決まりには引き継がれていない
        add(
          i,
          4,
          `win-${o.j}-early`,
          `${name}：${n}便の「この便だけ前日締切にする」に、予約の連絡先（電話番号・予約サイト）が入っていません。チェックを外して、もう一度入れると、いま入れてある連絡先が入ります。`,
          take('booking_rules.txt', `${o.id}: ${NO_CONTACT_MSG}`),
        )
      }
    }
  })

  // エリアの順、その中ではパネルの欄の順。入力の抜けを先に、直せなかったものをあとに
  found.sort((x, y) => x.at - y.at || x.order - y.order)
  const out: ScreenIssue[] = found.map(({ at: _at, order: _order, ...x }) => x)
  for (const x of rest) out.push({ level: x.level, text: LEFTOVER_TEXT[x.level], details: [x] })
  return out
}
