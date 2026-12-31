// 住民向けの言い回し（住民ページ check.ts とチラシ flyer.ts で共用）。
// GTFS の項目名は出さない（CLAUDE.md 設計原則1）。

import type { ViewArea } from './gtfs/flexReader.ts'

const DAY_NAMES = ['月', '火', '水', '木', '金', '土', '日']

export function daysText(days: readonly boolean[]): string {
  if (days.every(Boolean)) return '毎日'
  if (days.slice(0, 5).every(Boolean) && !days[5] && !days[6]) return '月曜日から金曜日'
  return days.map((on, i) => (on ? DAY_NAMES[i] : null)).filter(Boolean).join('・') + '曜日'
}

export function bookingText(a: ViewArea): string {
  const b = a.booking
  if (!b) return ''
  if (b.type === 0) return '予約なしで、その場で呼べます。'
  if (b.type === 2) {
    const day = b.lastDay === 1 ? '前の日' : `${b.lastDay ?? 1}日前`
    return b.lastTime ? `${day}の ${b.lastTime} までに予約してください。` : `${day}までに予約してください。`
  }
  if (b.durationMin && b.durationMin > 0) return `乗りたい時刻の ${b.durationMin}分前 までに予約してください。`
  return '当日でも予約できます。'
}

/**
 * 見本の電話番号（0000-00-0000）か。見本の番号は、押しても電話がかからないよう、リンクにせず文字だけで出す
 * （住民ページの「電話で予約する」と、乗りつぎ検索の結果の電話番号）
 */
export function isSamplePhone(phone: string): boolean {
  return phone.replace(/\D/g, '') === '0000000000'
}

/**
 * 「いつ走っている？」に出す時間帯（住民ページ・チラシ・待合所の画面）。
 * すき間なく続く時間帯（8:00〜9:00、9:00〜10:00 …）は、つなげて「8:00〜17:00」と出す。
 * 続いていても、予約の締切が違う時間帯（朝の便だけ前の日まで、など）は、つなげない。
 * これは表示だけの話で、データ（zip）と、予約の締切の判定（bookingNow・乗りつぎ検索）は、時間帯1つずつのまま。
 */
export function windowsText(a: ViewArea): string {
  const min = (t: string): number => {
    const m = /^(\d{1,2}):(\d{2})/.exec(t)
    return m ? Number(m[1]) * 60 + Number(m[2]) : NaN
  }
  /** その時間帯の予約の締切（種類・何分前・何日前・何時まで）。同じなら同じ文字になる */
  const deadline = (w: ViewArea['windows'][number]): string => {
    const b = w.booking ?? a.booking
    return b ? [b.type, b.durationMin ?? '', b.startDay ?? '', b.lastDay ?? '', b.lastTime ?? ''].join('|') : ''
  }
  // 早い順に並べてから、前の時間帯の終わりと、次の時間帯の始まりが同じで、締切も同じものをつなげる
  const sorted = a.windows.map((w, i) => ({ w, i })).sort((x, y) => (min(x.w.start) - min(y.w.start)) || x.i - y.i)
  const out: { start: string; end: string; deadline: string }[] = []
  for (const { w } of sorted) {
    const last = out[out.length - 1]
    if (last && min(last.end) === min(w.start) && last.deadline === deadline(w)) last.end = w.end
    else out.push({ start: w.start, end: w.end, deadline: deadline(w) })
  }
  return out.map((w) => `${w.start}〜${w.end}`).join('、')
}

// ── 問い合わせ先（応募規約24：作品の問い合わせ先を記載し、データ提供者へ直接問い合わせがいかないようにする）──
// 全ページの末尾に同じ1行を出す。メールアドレスは載せず GitHub の Issues に集める。

export const CONTACT_URL = 'https://github.com/itou-create/flexmaker/issues'
export const CONTACT_LABEL = 'このページについてのお問い合わせ'

/** 応募作品であることの注意書き。作成画面の最初の画面のいちばん下と、「7 確かめて出す」に出す（ほかの説明と同じ見た目で） */
export const ENTRY_NOTICE =
  'このアプリは、公共交通オープンデータチャレンジ2026 の応募作品です。予告なく公開を終えることがあります。' +
  '入力した内容は、この端末のこのブラウザの中にだけ保存されます。ブラウザのデータを消すと無くなるので、できあがったら zip を保存してください。' +
  'zip をこのアプリに読み込んで、続きから直すことはできません。'

/** 住民ページのいちばん下に、小さく出す1行 */
export const ENTRY_NOTICE_SHORT = '応募作品のため、予告なく公開を終えることがあります。'

/** 末尾に置く1行。印刷・モニタ向け（flyer / signage）は URL を文字で見せる */
export function contactLineHtml(opts: { showUrl?: boolean } = {}): string {
  const text = opts.showUrl ? CONTACT_URL.replace(/^https:\/\//, '') : 'GitHub の Issues へ'
  return `<p class="contact-line">${CONTACT_LABEL}：<a href="${CONTACT_URL}" target="_blank" rel="noopener">${text}</a></p>`
}
