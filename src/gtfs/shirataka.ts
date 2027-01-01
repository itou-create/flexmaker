// 実例：山形県白鷹町「白鷹町デマンドタクシー」の町内便。
// 作成画面の「使い方」の「実例：山形県白鷹町」、住民ページ・チラシ・待合所の画面の #shirataka（src/exampleEntry.ts）、
// scripts/make-shirataka.mjs（zip を作る）が、これを使う。
//
// これは見本データで、町の公式のデータではない。電話番号は見本の「0000-00-0000」にしてある。
// 本物の予約先の番号は、コードにも文書にも書かない（見本を見た人が、まちがって電話をかけないように）。
//
// 出典（2026-12-31 閲覧）：
//   - 白鷹町「白鷹町デマンドタクシーについて」 https://www.town.shirataka.lg.jp/1197.htm
//   - そこにある「町内便」のチラシ https://www.town.shirataka.lg.jp/secure/7673/nai.pdf
// 書いてあること：
//   - 白鷹町内の全域で、どこでも乗り降りできる（＝区域の中どこでも乗車・降車）
//   - 走る日：月〜金。土・日、祝日、年末年始（12/29〜1/3）は運休
//   - 便：午前5便（8時便〜12時便）、午後4便（13時便〜16時便）の9便
//   - 予約：前の日までに電話。受付は 9:00〜17:00。13時からの便は、当日の 9:00〜11:00 にも予約できる
//   - 1回500円。使えるのは町内に住む人で、はじめての人は利用登録（無料）が要る
//
// データにするときに決めたこと：
//   - エリアは1つ。区域は町の全域（shirataka-zone.ts。歴史的行政区域データセットβ版・CC BY-SA 4.0 を間引いたもの）
//   - 9便は、8:00〜9:00、9:00〜10:00 … 16:00〜17:00 の9つの時間帯にする（1つの時間帯が1便）
//   - **予約の締切は、9便とも「前の日の 17:00 まで」にしてある。**
//     13時からの便の「当日の 9:00〜11:00 にも予約できる」は、GTFS-Flex のいまの作り方では正しく書けない
//     （「前の日まで」と「当日の何時から何時まで」の両方を、1つの便に持たせられない）。
//     そのため、データは「前の日まで」にし、当日の受付は予約の説明文（MSG）で補っている。
//     住民ページの「いま予約できる？」と乗りつぎ検索は、データのとおり「前の日の 17:00 まで」で判定する
//     （当日の午前に、午後の便を「予約できません」と出す。説明文は、そのすぐそばに出る）
//   - 祝日と年末年始は、運休日（closedDates）に入れる。祝日は 2026年度のもの（内閣府の一覧と 2026-12-31 に突き合わせた）。
//     土・日に当たる日は、もともと走らないので入れていない
//   - 町の外の病院へ行く便（町外延伸便・公立置賜総合病院線）は、入れていない

import type { DemandService, ServiceWindow } from '../types.ts'
import { SHIRATAKA_ZONE } from './shirataka-zone.ts'

// 2026年度（2026-04-01〜2027-03-31）の運休日：祝日と年末年始のうち、月〜金に当たる日
const CLOSED_DATES = [
  '20260429', // 昭和の日
  '20260504', // みどりの日
  '20260505', // こどもの日
  '20260506', // 休日（5/3 憲法記念日が日曜）
  '20260720', // 海の日
  '20260811', // 山の日
  '20260921', // 敬老の日
  '20260922', // 休日（敬老の日と秋分の日にはさまれた日）
  '20260923', // 秋分の日
  '20261012', // スポーツの日
  '20261103', // 文化の日
  '20261123', // 勤労感謝の日
  '20261229', '20261230', '20261231', '20270101', // 年末年始（1/2 は土曜、1/3 は日曜）
  '20270111', // 成人の日
  '20270211', // 建国記念の日
  '20270223', // 天皇誕生日
  '20270322', // 休日（3/21 春分の日が日曜）
]

/** 見本の電話番号。本物の番号は書かない */
const PHONE = '0000-00-0000'
const INFO_URL = 'https://www.town.shirataka.lg.jp/1197.htm'
/** 町のページ（白鷹町デマンドタクシーについて）。実例を出す画面の注意書きから、リンクする */
export const SHIRATAKA_INFO_URL = INFO_URL
const NAME = '白鷹町（見本データ）'
const MSG =
  '予約は前の日まで（電話受付 9:00〜17:00）。13時からの便は、当日の9:00〜11:00にも予約できます。1回500円。使えるのは町内に住む人で、はじめての人は利用登録（無料）が要ります'

/** 8時便〜16時便の9便。1時間ごとの時間帯にする（8:00〜9:00 … 16:00〜17:00） */
function windows(): ServiceWindow[] {
  const p2 = (n: number): string => String(n).padStart(2, '0')
  const out: ServiceWindow[] = []
  for (let h = 8; h <= 16; h++) out.push({ start: `${p2(h)}:00`, end: `${p2(h + 1)}:00` })
  return out
}

export function shiratakaService(): DemandService {
  return {
    agency: { id: 'shirataka_town', name: NAME, url: INFO_URL, phone: PHONE },
    areas: [
      {
        routeId: 'shirataka_demand',
        routeName: '白鷹町デマンドタクシー',
        pattern: 'zone_only',
        zone: { id: 'zone', name: '白鷹町内（町の全域）', polygon: SHIRATAKA_ZONE },
        stops: [],
        bookingRule: { id: 'b', type: 2, priorNoticeLastDay: 1, priorNoticeLastTime: '17:00', message: MSG, phone: PHONE, infoUrl: INFO_URL },
        calendar: {
          id: 'shirataka_cal',
          days: [true, true, true, true, true, false, false],
          startDate: '20260401',
          endDate: '20270331',
          closedDates: CLOSED_DATES,
        },
        windows: windows(),
      },
    ],
    feedPublisherName: NAME,
    feedPublisherUrl: INFO_URL,
  }
}
