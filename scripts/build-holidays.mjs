// 国民の祝日・休日の一覧（src/holidayData.ts）を作り直す。
// 作成画面の「祝日をまとめて入れる」（src/holidays.ts）が、これを使う。アプリは、開くたびに取りに行かない。
//
// 出典：内閣府「国民の祝日について」 https://www8.cao.go.jp/chosei/shukujitsu/gaiyou.html
//       そこにある CSV（syukujitsu.csv、文字コードは Shift_JIS）。振替休日などの「休日」も入っている。
// 次の年の祝日は、毎年2月に発表される（2028年の分は、2027年2月の予定）。**発表されたら、毎年2月に作り直すこと。**
// 日付から計算して足すことはしない（CSV に無い年は、入れない）。
//
// 使い方: node scripts/build-holidays.mjs [はじめの年]   （省略時 2026。CSV の最後の年までを入れる）
//         npm run build-holidays

import { writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const CSV_URL = 'https://www8.cao.go.jp/chosei/shukujitsu/syukujitsu.csv'
const PAGE_URL = 'https://www8.cao.go.jp/chosei/shukujitsu/gaiyou.html'
const OUT = fileURLToPath(new URL('../src/holidayData.ts', import.meta.url))

const firstYear = Number(process.argv[2] ?? 2026)
if (!Number.isInteger(firstYear) || firstYear < 1955) throw new Error('はじめの年は、西暦の数字で入れてください（例：2026）')

const res = await fetch(CSV_URL)
if (!res.ok) throw new Error(`CSV を取れませんでした（${res.status}）`)
const text = new TextDecoder('shift_jis', { fatal: true }).decode(await res.arrayBuffer())

// 1行目は見出し。2行目からは「2026/1/1,元日」の形
const rows = []
for (const line of text.split(/\r?\n/).slice(1)) {
  if (line.trim() === '') continue
  const m = /^(\d{4})\/(\d{1,2})\/(\d{1,2}),(.+)$/.exec(line.trim())
  if (!m) throw new Error(`読めない行があります：${line}`)
  const [, y, mo, d, name] = m
  // 使う年の名前は、漢字・かな・全角のかっこ だけのはず。それ以外の文字が入っていたら、形が変わったと見て止める
  if (Number(y) >= firstYear && !/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー・（）]+$/u.test(name)) {
    throw new Error(`名前が読めない行があります：${line}`)
  }
  const date = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)))
  if (date.getUTCFullYear() !== Number(y) || date.getUTCMonth() !== Number(mo) - 1 || date.getUTCDate() !== Number(d)) {
    throw new Error(`日付が正しくない行があります：${line}`)
  }
  rows.push({ year: Number(y), ymd: `${y}${mo.padStart(2, '0')}${d.padStart(2, '0')}`, name })
}
if (rows.length === 0) throw new Error('CSV に行がありません')

const lastYear = Math.max(...rows.map((r) => r.year))
if (lastYear < firstYear) throw new Error(`CSV の最後の年（${lastYear}）が、はじめの年（${firstYear}）より前です`)
const picked = rows.filter((r) => r.year >= firstYear).sort((a, b) => a.ymd.localeCompare(b.ymd))
for (let y = firstYear; y <= lastYear; y++) {
  const n = picked.filter((r) => r.year === y)
  // 祝日は年に16日＋振替休日など。少なすぎたら、途中までしか載っていないと見て止める
  if (n.length < 15) throw new Error(`${y}年の祝日が ${n.length} 日しかありません（途中までしか載っていないようです）`)
  console.log(`${y}年：${n.length}日  ${n.map((r) => `${Number(r.ymd.slice(4, 6))}/${Number(r.ymd.slice(6))}`).join(' ')}`)
}

const today = new Date()
const fetchedOn = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
const out = `// 国民の祝日・休日（振替休日などの「休日」を含む）。scripts/build-holidays.mjs が作る。手で直さない。
// 出典：内閣府「国民の祝日について」 ${PAGE_URL}
//       の CSV（syukujitsu.csv）から、${firstYear}年〜${lastYear}年の分を抜き出したもの（${fetchedOn} 取得）。
// 次の年の祝日は、毎年2月に発表される。発表されたら \`npm run build-holidays\` で作り直す。

/** 入っている年のはじめと終わり。この外の年の祝日は、入っていない（日付から計算して足さない） */
export const HOLIDAY_FIRST_YEAR = ${firstYear}
export const HOLIDAY_LAST_YEAR = ${lastYear}
/** CSV を取った日（出典の表示用） */
export const HOLIDAY_FETCHED_ON = '${fetchedOn}'
/** 出典のページ */
export const HOLIDAY_SOURCE_URL = '${PAGE_URL}'

/** 年月日8桁 → 名前（振替休日などは「休日」） */
export const HOLIDAYS: Readonly<Record<string, string>> = {
${picked.map((r) => `  '${r.ymd}': '${r.name}',`).join('\n')}
}
`
await writeFile(OUT, out)
console.log(`[ok] ${OUT}（${picked.length}日）`)
