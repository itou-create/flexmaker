// 簡易チラシページ。エリアごとに A4 1枚の案内を作り、そのまま印刷できる。
// 回覧板・公民館や病院の掲示板向け。大きな文字・大きな電話番号で。
//
// データの入口は3通り：
//   - 同梱デモ（public/data/*.json）
//   - #preview：作成画面が localStorage に置いた作りかけデータ
//   - #shirataka：実例（白鷹町の見本データ。src/exampleEntry.ts）。見本であることを、紙のいちばん上に出す
// 地図はタイルを使わず、区域の形を SVG で描く（印刷時にタイルの読み込み待ちで欠けるのを避ける）。
// QR コードは外部サービス（api.qrserver.com）で画像化し、失敗したら URL の文字だけ残す。
// ※自前の QR 生成に置き換えるのは今後の課題（CLAUDE.md）

import './styles.css'
import { normalizeView, type FlexView, type ViewArea } from './gtfs/flexReader.ts'
import { loadPreview } from './preview'
import { areaColor } from './areaColors'
import { bookingText, contactLineHtml, daysText, windowsText } from './viewText'
import { EXAMPLE_HASH, EXAMPLE_INFO_LABEL, EXAMPLE_INFO_URL, EXAMPLE_NOTICE, EXAMPLE_SERVICE, exampleView, openedAsExample } from './exampleEntry'
import { getGoogleMapsKey } from './mapsKey'
import { staticMapUrl } from './googleStatic'

const PAGE_URL = 'https://itou-create.github.io/flexmaker/check.html'

interface DemoSource {
  municipality: string
  serviceName: string
  provider: string
  datasetUrl: string
  license: string
  fetchedOn: string
}
interface DemoData {
  source?: DemoSource
  /** #shirataka：実例（白鷹町の見本データ） */
  example?: boolean
  view: FlexView
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

// ── 地図（地理院タイルの淡色地図を下図に、区域と乗り場を重ねる）──
// Leaflet は印刷時の再描画が不安定なので、タイル画像を静的に並べる。
// Webメルカトルの画素座標（ズーム z で世界が 256×2^z px）で計算する。

const TILE = 256
const lonToX = (lon: number, z: number): number => ((lon + 180) / 360) * TILE * 2 ** z
const latToY = (lat: number, z: number): number => {
  const r = (lat * Math.PI) / 180
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * TILE * 2 ** z
}

/** 区域・乗り場に下図を敷いた印刷向きの地図 HTML */
function mapBlock(a: ViewArea, colorIndex: number): string {
  const pts: [number, number][] = []
  for (const z of [...a.board.zones, ...a.alight.zones]) for (const ring of z.rings) pts.push(...ring)
  for (const st of [...a.board.stops, ...a.alight.stops]) pts.push([st.lon, st.lat])
  if (pts.length < 2) return ''
  const minLon = Math.min(...pts.map((p) => p[0]))
  const maxLon = Math.max(...pts.map((p) => p[0]))
  const minLat = Math.min(...pts.map((p) => p[1]))
  const maxLat = Math.max(...pts.map((p) => p[1]))

  // 中身が約 340×380px に収まる最大ズームを選ぶ（A4 の半カラムに合う大きさ）
  let z = 17
  while (z > 5) {
    const w = lonToX(maxLon, z) - lonToX(minLon, z)
    const h = latToY(minLat, z) - latToY(maxLat, z)
    if (w <= 340 && h <= 380) break
    z--
  }
  const PAD = 18
  const x0 = lonToX(minLon, z) - PAD
  const y0 = latToY(maxLat, z) - PAD
  const W = Math.round(lonToX(maxLon, z) - lonToX(minLon, z) + PAD * 2)
  const H = Math.round(latToY(minLat, z) - latToY(maxLat, z) + PAD * 2)

  const tiles: string[] = []
  for (let tx = Math.floor(x0 / TILE); tx <= Math.floor((x0 + W) / TILE); tx++) {
    for (let ty = Math.floor(y0 / TILE); ty <= Math.floor((y0 + H) / TILE); ty++) {
      tiles.push(
        `<img src="https://cyberjapandata.gsi.go.jp/xyz/pale/${z}/${tx}/${ty}.png" alt="" loading="eager" style="left:${Math.round(tx * TILE - x0)}px;top:${Math.round(ty * TILE - y0)}px" onerror="this.remove()">`,
      )
    }
  }

  const color = areaColor(colorIndex)
  const sx = (lon: number): string => (lonToX(lon, z) - x0).toFixed(1)
  const sy = (lat: number): string => (latToY(lat, z) - y0).toFixed(1)
  const zonePaths = [...a.board.zones, ...a.alight.zones]
    .flatMap((zz) => zz.rings)
    .map((ring) => `M${ring.map(([lon, lat]) => `${sx(lon)} ${sy(lat)}`).join('L')}Z`)
    .map((d) => `<path d="${d}" fill="${color}" fill-opacity="0.16" stroke="${color}" stroke-width="3"/>`)
    .join('')
  const seen = new Set<string>()
  const stopDots = [...a.board.stops, ...a.alight.stops]
    .filter((st) => !seen.has(st.id) && seen.add(st.id))
    .map((st) => `<circle cx="${sx(st.lon)}" cy="${sy(st.lat)}" r="3.2" fill="#fff" stroke="${color}" stroke-width="1.8"/>`)
    .join('')

  // Google マップのキーがこの端末にあれば、Google の静的地図を上に重ねる
  // （読み込めなければ外れて、下の地理院タイルがそのまま見える）
  const gkey = getGoogleMapsKey()
  const gimg = gkey
    ? `<img class="flyer-gimg" src="${staticMapUrl(a, colorIndex, W, H, gkey)}" alt="" onerror="this.remove()">`
    : ''

  return `<div class="flyer-tilemap" style="width:${W}px;height:${H}px" role="img" aria-label="運行範囲の地図">
    ${tiles.join('')}
    <svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">${zonePaths}${stopDots}</svg>
    <span class="flyer-tilemap-credit">地図：国土地理院（地理院タイル）</span>
    ${gimg}
  </div>`
}

function flyerHtml(a: ViewArea, i: number, data: DemoData): string {
  const b = a.booking
  const phone = b?.phone ?? data.view.agencyPhone ?? ''
  const muni = data.source ? data.source.municipality : data.view.agencyName
  const closedNote = a.closedDates.length > 0 ? '（祝日・年末年始などお休みの日があります）' : ''
  const notes = a.otherBookings.map((x) => (x.message ? `<p class="flyer-note">※ ${esc(x.message)}</p>` : '')).join('')
  const stopCount = new Set([...a.board.stops, ...a.alight.stops].map((s) => s.id)).size
  const mapCaption =
    a.board.zones.length > 0
      ? '色のついた範囲の中から乗れます（自宅前など。予約制）'
      : `乗り降りできる場所は約${stopCount}か所あります`
  const src = data.source
    ? `データ出典：${esc(data.source.provider)}「${esc(data.source.serviceName)}」（公共交通オープンデータセンター、${esc(data.source.license)}）`
    : data.example
      ? '白鷹町「白鷹町デマンドタクシーについて」と町内便のチラシ（2026-12-31 閲覧）から、このツールで作った見本データです。区域の形：「歴史的行政区域データセットβ版」（人文学オープンデータ共同利用センター、CC BY-SA 4.0）を加工して作成'
      : 'このチラシは作成中のデータから作られています（試作・公式の案内ではありません）'
  // 見本（実例）のチラシは、紙のいちばん上に、見本であることと町のページを出す（刷った紙だけを見た人にも分かるように、URL は文字で見せる）
  const sampleBand = data.example
    ? `<div class="flyer-sample">${EXAMPLE_NOTICE}。${EXAMPLE_INFO_LABEL}：<a href="${EXAMPLE_INFO_URL}" target="_blank" rel="noopener">${EXAMPLE_INFO_URL.replace(/^https:\/\//, '')}</a></div>`
    : ''
  // スマホで確かめるページ。見本（実例）のチラシは、見本の住民ページを指す
  const pageUrl = data.example ? PAGE_URL + EXAMPLE_HASH : PAGE_URL

  return `<article class="flyer">
    ${sampleBand}
    <header class="flyer-head" style="border-color:${areaColor(i)}">
      <div class="flyer-kicker">予約して乗る、のりあい交通のご案内</div>
      <h1>${esc(a.name)}</h1>
      ${muni ? `<div class="flyer-muni">${esc(muni)}</div>` : ''}
    </header>
    <div class="flyer-cols">
      <div class="flyer-map">
        ${mapBlock(a, i)}
        <p class="flyer-caption">${esc(mapCaption)}</p>
      </div>
      <div class="flyer-info">
        <section><h2>走っている日</h2>
          <p class="flyer-big">${esc(daysText(a.days))}<br>${esc(windowsText(a))}</p>
          ${closedNote ? `<p class="flyer-note">${esc(closedNote)}</p>` : ''}
        </section>
        <section><h2>予約のしかた</h2>
          <p class="flyer-big">${esc(bookingText(a))}</p>
          ${b?.message ? `<p class="flyer-note">${esc(b.message)}</p>` : ''}
          ${notes}
        </section>
        <div class="flyer-phone">
          <span>予約のお電話</span>
          <strong>${esc(phone)}</strong>
        </div>
      </div>
    </div>
    <footer class="flyer-foot">
      <div class="flyer-qr">
        <img src="https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent(pageUrl)}" alt="確認ページのQRコード" onerror="this.remove()">
        <div class="flyer-qr-text"><b>スマホで「うちから乗れる？」を確認</b><br>${esc(pageUrl)}</div>
      </div>
      <div class="flyer-src">${src}${contactLineHtml({ showUrl: true })}</div>
    </footer>
  </article>`
}

async function main(): Promise<void> {
  const app = document.getElementById('app')!
  let data: DemoData
  if (location.hash === '#preview') {
    const p = loadPreview()
    if (!p || p.view.areas.length === 0) {
      app.innerHTML = `<div class="flyer-toolbar"><p>チラシにするデータが見つかりません。作成画面から開き直してください。</p></div>`
      return
    }
    data = { view: normalizeView(p.view) }
  } else if (openedAsExample()) {
    data = { view: exampleView(), example: true }
  } else {
    const res = await fetch('./data/mizuho_town_mizuho_area.json')
    if (!res.ok) {
      app.innerHTML = `<div class="flyer-toolbar"><p>データを読み込めませんでした。</p></div>`
      return
    }
    data = (await res.json()) as DemoData
    data.view = normalizeView(data.view)
  }

  document.title = `チラシ印刷 — ${data.source?.serviceName ?? (data.example ? `${EXAMPLE_SERVICE}（見本）` : data.view.areas[0]?.name) ?? 'デマンド交通'}`
  app.innerHTML = `
    <div class="flyer-toolbar no-print">
      <div>
        <strong>チラシ印刷</strong>
        <span>エリアごとに A4 1枚です。プリント画面で必要なページだけ選べます。</span>
      </div>
      <button type="button" id="print-btn" class="primary">印刷する</button>
    </div>
    ${data.view.areas.map((a, i) => flyerHtml(a, i, data)).join('')}
  `
  // 印刷は下図のタイル画像がそろってから（読み込み中に刷ると地図が欠ける）
  document.getElementById('print-btn')?.addEventListener('click', () => {
    void Promise.allSettled([...document.images].map((img) => img.decode().catch(() => undefined))).then(() =>
      window.print(),
    )
  })
}

void main()
