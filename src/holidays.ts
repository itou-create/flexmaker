// 作成画面の「祝日をまとめて入れる」の決まり（画面は src/ui/panel.ts）。
// 祝日の一覧は src/holidayData.ts（内閣府の CSV から scripts/build-holidays.mjs が作る。アプリは、開くたびに取りに行かない）。
// 一覧に無い年の祝日は、入れない（日付から計算して足すことはしない。春分の日・秋分の日は、前の年の2月に決まるため）。
//
// import に .ts を付けているのは、Node からもそのまま読めるようにするため（flexReader.ts と同じ）。

import { HOLIDAYS, HOLIDAY_FIRST_YEAR, HOLIDAY_LAST_YEAR } from './holidayData.ts'
import type { Calendar } from './types.ts'

/** 祝日の名前（成人の日 など。振替休日などは「休日」）。祝日でなければ undefined */
export function holidayName(ymd: string): string | undefined {
  return Object.hasOwn(HOLIDAYS, ymd) ? HOLIDAYS[ymd] : undefined
}

/** 8桁の正しい日付か（20260231 のような、無い日は正しくない） */
export function validYmd(s: string): boolean {
  if (!/^\d{8}$/.test(s)) return false
  const y = Number(s.slice(0, 4))
  const m = Number(s.slice(4, 6))
  const d = Number(s.slice(6))
  const date = new Date(Date.UTC(y, m - 1, d))
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d
}

/** 開始日と終了日が、どちらも8桁の正しい日付か */
export function hasValidRange(cal: Calendar): boolean {
  return validYmd(cal.startDate) && validYmd(cal.endDate)
}

/** その日の曜日（月=0 … 日=6。Calendar.days の並び） */
function dayIndex(ymd: string): number {
  const dow = new Date(Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(4, 6)) - 1, Number(ymd.slice(6)))).getUTCDay()
  return (dow + 6) % 7
}

/**
 * 入れる祝日：開始日から終了日までの祝日のうち、選んでいる曜日に当たる日（早い順）。
 * 開始日か終了日が正しくないときは null
 */
export function holidaysFor(cal: Calendar): string[] | null {
  if (!hasValidRange(cal)) return null
  return Object.keys(HOLIDAYS)
    .filter((d) => d >= cal.startDate && d <= cal.endDate && cal.days[dayIndex(d)])
    .sort()
}

/** 入れる祝日が、全部お休みの日に入っているか（入れる祝日が1日も無いときは false） */
export function holidaysAllIn(cal: Calendar): boolean {
  const want = holidaysFor(cal)
  if (!want || want.length === 0) return false
  const have = new Set(cal.closedDates ?? [])
  return want.every((d) => have.has(d))
}

/**
 * 祝日を、お休みの日に足す。もう入っている日は重ねない。手で入れた日は、そのまま残す。
 * added は足した日数、total は、入れる祝日の日数（もう入っていた日も数える）
 */
export function addHolidays(cal: Calendar): { closedDates: string[]; added: number; total: number } | null {
  const want = holidaysFor(cal)
  if (!want) return null
  const have = new Set(cal.closedDates ?? [])
  const added = want.filter((d) => !have.has(d))
  return { closedDates: [...new Set([...(cal.closedDates ?? []), ...added])].sort(), added: added.length, total: want.length }
}

/** お休みの日から、祝日だけを外す（祝日でない日＝手で入れた年末年始などは、そのまま残す） */
export function removeHolidays(cal: Calendar): { closedDates: string[]; removed: number } {
  const all = cal.closedDates ?? []
  const closedDates = all.filter((d) => holidayName(d) === undefined)
  return { closedDates, removed: all.length - closedDates.length }
}

/**
 * 祝日の一覧に無い年が、開始日から終了日までに入っているときの注意。無ければ空。
 * 終了日が一覧の終わりの年より後のとき：「2028年からの祝日は、まだ入っていません。…」
 */
export function holidayYearNotes(cal: Calendar): string[] {
  const out: string[] = []
  if (validYmd(cal.endDate) && Number(cal.endDate.slice(0, 4)) > HOLIDAY_LAST_YEAR) {
    out.push(`${HOLIDAY_LAST_YEAR + 1}年からの祝日は、まだ入っていません。発表されたあとに入れ直してください`)
  }
  if (validYmd(cal.startDate) && Number(cal.startDate.slice(0, 4)) < HOLIDAY_FIRST_YEAR) {
    out.push(`${HOLIDAY_FIRST_YEAR - 1}年までの祝日は、入っていません`)
  }
  return out
}
