// 住民向け確認ページ「うちから乗れる？」。
// 地図で自宅などの地点を押すと、乗れる区域の中か／近くの乗り場／予約の締切と電話番号 が分かる。
//
// 作成画面（main.ts）とは入口を分け、GTFS の読み側（flexReader の FlexView）だけを共有する。
// 画面に GTFS の項目名は出さない（CLAUDE.md 設計原則1）。高齢の方が読める文字と言葉で。
// データの入口：
//   - デモ用に同梱した public/data/*.json（ODPT・CC BY 4.0。出典表示は必須）
//   - #preview で開かれたとき：作成画面が localStorage に置いた作りかけデータ（src/preview.ts）
//   - #shirataka で開かれたとき：実例（白鷹町の見本データ。src/gtfs/shirataka.ts）を flexWriter → flexReader に通したもの
//     （プレビューと同じ道筋。src/exampleEntry.ts）。見本であることを、読める大きさで出す
//   - #d=… で開かれたとき：リンクに入っている入力（src/shareLink.ts）を、同じ道筋で表示する。
//     リンクは誰でも作れるので、中身は shareLink.ts が形を調べたものだけを使い、名前などの文字は必ずエスケープして出す
//   - #open で開かれたとき：「データのファイル（zip）を選ぶ」ボタンだけの画面を出し、選ばれた zip（GTFS-Flex）を
//     この端末の中だけで読んで表示する（src/openZip.ts。どこにも送らない・保存しない）。
//     作成画面の「既存の Flex を読み込む」で「住民ページで見るだけにする」を選んだときは、そこで読んだものを、そのまま表示する。
//     zip も誰が作ったものか分からないので、#d= と同じ扱い（形を調べたものだけを使い、文字は必ずエスケープ。チラシへのリンクは出さない）

import './styles.css'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { normalizeView, readFlexFiles, type FlexView, type ViewArea, type ViewStop } from './gtfs/flexReader.ts'
import { buildFlexFiles } from './gtfs/flexWriter'
import { EXAMPLE_HASH, EXAMPLE_INFO_LABEL, EXAMPLE_INFO_URL, EXAMPLE_NOTICE, EXAMPLE_SERVICE, EXAMPLE_TOWN, exampleView, openedAsExample } from './exampleEntry'
import { loadPreview } from './preview'
import { SHARE_BROKEN_TEXT, decodeShare, isShareHash } from './shareLink'
import { OPEN_HASH, OPEN_ZIP_ERROR_TEXT, readFlexZip, takeHandedView } from './openZip.ts'
import { cameFromEditor } from './openFrom'
import { areaColor } from './areaColors'
import { CONTACT_URL, ENTRY_NOTICE_SHORT, bookingText, contactLineHtml, daysText, isSamplePhone, windowsText } from './viewText'
import { bookingNow, runsOn } from './bookingNow'
import { getGoogleMapsKey } from './mapsKey'
import { createGoogleMap, gapi } from './gmaps'
import { fetchRoadPath, roadPathKnown, type RoadMode, type RoadPt } from './roadPath'
import type { NoticeItem } from './types'
import {
  addFixedFeed,
  addFlexView,
  buildTransfers,
  createTimetable,
  legPath,
  type Timetable,
  type TStop,
} from './transit/timetable.ts'
import {
  NEXT_DAY_START_SEC,
  nearStationGuide,
  rideFromStation,
  searchNextDays,
  viaStationNextDays,
  type Journey,
  type Leg,
  type NearStationGuide,
  type Pt,
  type Station,
  type StationResult,
} from './transit/router.ts'
import { ACCESS_NEAR_M, ACCESS_WALK_MAX_M, buildRailNet, railLegShape, railStopsPath, type RailLegShape, type RailNet } from './transit/railPath.ts'
import {
  MAPS_COMPARE_NOTE,
  hasMapsLink,
  journeysHtml,
  mapsDepartSec,
  nearStationHtml,
  noResultHtml,
  stationJourneyHtml,
  transferPoints,
  type MapsLinkCtx,
  type StationArriveView,
  type TransferPoint,
} from './transit/journeyView.ts'
import { placeLabel, type Box, type Obstacle } from './labelPlace.ts'
import {
  ODPT_TOP_URL,
  REPO_TOP_URL,
  boxAround,
  feedKey,
  feedSiteUrl,
  isOdpt,
  loadFeedIndex,
  loadRepoFeed,
  pickNearbyFeeds,
  type IndexedFeed,
  type LoadedFeed,
  type RepoFeed,
} from './transit/sources.ts'
import { hasOdptToken } from './odptToken.ts'
import { matchLocalPlaces, type LocalPlace } from './localPlaces.ts'
import { placeSuggestDisabled, showSpotOnMap, type GoogleSpot, type SpotMark } from './placeSuggest.ts'
import { mountPlaceBar, type PickedPlace, type PlaceField } from './placeBar.ts'
import { placeView } from './placeView.ts'

interface DemoSource {
  municipality: string
  serviceName: string
  provider: string
  datasetUrl: string
  license: string
  licenseUrl: string
  fetchedOn: string
}
interface DemoData {
  /** 同梱データのときだけある。無ければプレビュー表示 */
  source?: DemoSource
  /** #shirataka：実例（白鷹町の見本データ）。このツールで作ったデータで、町の公式の案内ではない。電話番号も見本 */
  example?: boolean
  /** #d=…：リンクに入っているデータ。by は作成した人（入力された公開者名。無ければ事業者名） */
  shared?: { by: string }
  /** #open：利用者が選んだ zip のデータ。誰が作ったものか分からないので、#d= と同じ扱い */
  opened?: boolean
  view: FlexView
  notices?: NoticeItem[]
}

/** いちばん近い乗り場がこれより遠ければ「エリアの外」と伝える（徒歩約25分） */
const FAR_M = 2000

/** 地点間の距離（メートル）。近所の徒歩距離なので簡易式で足りる */
function distanceM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000
  const dLat = ((lat2 - lat1) * Math.PI) / 180
  const dLon = ((lon2 - lon1) * Math.PI) / 180
  const x = dLon * Math.cos(((lat1 + lat2) / 2) * (Math.PI / 180))
  return R * Math.sqrt(dLat * dLat + x * x)
}

/** [経度, 緯度] の環の集まりに対する内外判定（偶奇規則。穴にも対応） */
function insideZone(lat: number, lon: number, rings: [number, number][][]): boolean {
  let inside = false
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i]
      const [xj, yj] = ring[j]
      if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside
    }
  }
  return inside
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** データに入っているリンク先を、リンクにしてよいか（http・https で始まるものだけ。javascript: などはリンクにしない） */
function httpUrl(u: string | undefined): string {
  return u && /^https?:\/\//i.test(u) ? u : ''
}

// 「いま予約できる？」の判定は src/bookingNow.ts（サイネージと共用）

// ── 画面 ──────────────────────────────────────

/**
 * いちばん上の戻るリンク（「← 作成画面に戻る」「← 最初の画面に戻る」）。作る人が開く入口（#preview・#shirataka・#open）にだけ出す。
 * 住民に配るアドレス（check.html と check.html#d=…）には出さない（住民が作成画面に入ってしまうため）。
 *   #preview   … 作成画面の、入力の続き（./#back。最初の画面を出さない。src/main.ts）。プレビューのデータが見つからないときも出す
 *   #shirataka … 作成画面の、最初の画面（./）
 *   #open      … 来た画面に戻す（src/openFrom.ts の印）。作成画面のメニューから来た → 「← 作成画面に戻る」（./#back。入力の続き）。
 *                 最初の画面から来た・アドレスを直接開いた → 「← 最初の画面に戻る」（./）
 * どの入口かは、開いたときのアドレスで決まる（あとからアドレスの # の後ろだけが変わっても、表示しているデータは変わらないので、リンクも変えない）
 */
function backLinkHtml(): string {
  const link = (href: string, label: string): string => `<p class="check-back"><a href="${href}">← ${label}</a></p>`
  if (location.hash === '#preview') return link('./#back', '作成画面に戻る')
  if (openedAsExample()) return link('./', '作成画面に戻る')
  if (location.hash === OPEN_HASH) return cameFromEditor() ? link('./#back', '作成画面に戻る') : link('./', '最初の画面に戻る')
  return ''
}

const app = document.getElementById('app')!
app.innerHTML = `
  <div class="check-layout">
    <header class="check-head">
      ${backLinkHtml()}
      <div class="check-title">うちから乗れる？</div>
      <div class="check-sub" id="check-sub">読み込んでいます…</div>
    </header>
    <div class="check-map-wrap">
      <div id="map" class="map" role="application" aria-label="地図"></div>
      <div class="check-map-hint" id="map-hint">地図の、自宅など「乗りたい場所」を指で押してください</div>
      <div class="map-legend" id="map-legend" hidden>
        <span><i class="lg lg-bus"></i>バス</span>
        <span><i class="lg lg-flex"></i>デマンド</span>
        <span><i class="lg lg-walk"></i>歩く</span>
        <span><i class="lg lg-rail"></i>鉄道など</span>
      </div>
      <div class="map-road-note" id="map-road-note" hidden>デマンド交通の線は道順の目安です。実際に走る道とは違うことがあります。</div>
    </div>
    <div id="check-panel" class="check-panel">
      <div class="place-slot" id="place-slot" hidden></div>
      <div class="check-body" id="check-body"></div>
    </div>
  </div>
`

/** 地図の下（パソコンでは右）の、縦に送れる欄。いちばん上に検索バー（#place-slot）、その下に renderPanel が描く中身（#check-body） */
const panel = document.getElementById('check-panel')!
/** renderPanel が描き直す場所。検索バーはこの外にあるので、描き直しても入力欄は作り直されない */
const panelBody = document.getElementById('check-body')!
const placeSlot = document.getElementById('place-slot')!
const sub = document.getElementById('check-sub')!

let data: DemoData
let area: ViewArea
let picked: { lat: number; lon: number } | null = null
/** 検索バーの「出発地」の欄に出す名前（候補から選んだ名前、または「地図で選んだ場所」）。経路の文面には使わない */
let originLabel = ''

// ── 乗り継ぎ検索（どこへ行く？）の状態 ─────────
// 行き先は地図を押すか、乗り降りできる場所の一覧から選ぶ。時刻表は Flex（この画面のデータ）に
// 公表されている路線バス等（gtfs-data.jp）を足して組み、乗り継ぎを考慮して探す（src/transit/）。
let pickMode: 'origin' | 'dest' = 'origin'
let dest: Pt | null = null
/**
 * 検索バーで Google の候補を選んだあと、利用者が地図を押して場所を決めるのを待っているあいだの状態。
 * 持つのは、どの欄か・欄に出す候補の名前・地図の上の目印・待ち始める前の地図の案内だけ。
 * **Google から受け取った位置は持たない**（placeSuggest.ts の中にだけある。出発地・目的地は、利用者が地図を押した位置で決まる）
 */
let waiting: { field: PlaceField; name: string; mark: SpotMark | null; hintBefore: { text: string; hidden: boolean } } | null = null
let tt: Timetable | null = null
let ttBuilding: Promise<Timetable> | null = null
/** いまの時刻表に入れた固定路線の組（キーの並び）。場所が変わって組が変われば組み直す */
let ttFeedKeys = ''
/** 読み込んだ固定路線の状態（表示用）。'none' は時刻表の無いデータ（デマンド等）で読み飛ばしたもの */
let feedStatus: { feed: RepoFeed; state: 'loading' | 'ok' | 'fail' | 'none'; detail?: string; fetchedAt?: number }[] = []
const loadedFiles = new Map<string, LoadedFeed>()
/** 時刻表に残す便の範囲（検索地点を囲む箱）の余白。乗り換えが少し外の停留所でも起きるよう広めに */
const WITHIN_MARGIN_M = 5000
let journeys: Journey[] | null = null
/** 指定日に無く、別の日の結果を出しているとき、その日 */
let shiftedDate: Date | null = null
/** 見つからなかったときの理由（出発地・行き先が乗り場から遠いなど） */
let noResultHint = ''
/** 通常の検索で見つからなかったとき、範囲の中の駅から先（または駅まで）の途中までの案内 */
let stationResult: StationResult | null = null
/**
 * 通常の検索でも、途中までの案内（stationResult）でも見つからなかったときの、いちばん近い駅までの案内
 * （router.ts の nearStationGuide。行き先のエリアの区域の中に駅が無い、など）。出せないときは null（「見つかりませんでした」を出す）
 */
let nearGuide: NearStationGuide | null = null
/**
 * 「◯◯駅まで来れば、行けます」の案内に利用者が入れた、駅に着く時刻（"08:26"。空なら未入力）。
 * 利用者が Google マップなどで自分で調べた時刻で、このページでは調べない・取り込まない。
 * 出発地か行き先を変えたら空に戻す。端末にも保存しない
 */
let stationArrive = ''
/**
 * 日にち・時刻の入力欄（date / time）をキーボードで打っているあいだの扱い。
 * この種の入力欄は、打っている途中でも値がそろうたびに change が起きる（「0826」の3文字目で 08:02、年の1文字目で 0002年）。
 * そこで欄を作り直すと、入力中の状態が外れて残りの文字が入らない。キーを押してから「打ち終わる」まで
 * （欄を離れる・Enter を押す・TYPING_IDLE_MS のあいだ続きを打たない）は、調べ直しも、画面を送るのも待つ。
 * キーを押さずに値が変わったとき（スマホの時刻えらび、時計のボタンから選んだとき）は、待たずにすぐ反映する
 */
const TYPING_IDLE_MS = 1500
/** いまキーボードで打っている入力欄。changed は、打っているあいだに値が変わったか。打っていなければ null */
let typing: { el: HTMLInputElement; timer: number; changed: boolean } | null = null
/**
 * 駅の位置（同梱 public/data/stations.json。scripts/build-stations.mjs が国土数値情報の鉄道データから作る）。
 * 通常の検索で見つからなかったときにだけ読む
 */
let stationsCache: Promise<Station[]> | null = null
function loadStations(): Promise<Station[]> {
  if (!stationsCache) {
    stationsCache = fetch('./data/stations.json')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((j: { stations?: [string, number, number][] }) => (j.stations ?? []).map(([name, lat, lon]) => ({ name, lat, lon })))
      .catch(() => [])
  }
  return stationsCache
}
/**
 * 線路の形（同梱 public/data/rail-lines.json。scripts/build-rail-lines.mjs が国土数値情報の鉄道データから作る）。
 * 「途中までの案内」を出すときと、時刻表にある鉄道の便に走る道筋（shapes.txt）が無いときにだけ読む。
 * 読めなかったら null（鉄道の区間は、いままでどおり直線で描く）
 */
let railNetCache: Promise<RailNet | null> | null = null
function loadRailNet(): Promise<RailNet | null> {
  if (!railNetCache) {
    railNetCache = fetch('./data/rail-lines.json')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((j: { lines?: string[]; links?: string[] }) => buildRailNet(j.lines ?? [], j.links ?? []))
      .catch(() => null)
  }
  return railNetCache
}
/** 鉄道などの区間（kind:'rail'）を、線路の形に沿って描くときの線（出発地〜最寄り駅と、最寄り駅〜範囲の中の駅）と、最寄り駅までの距離。無ければ1本の直線（legPts） */
const railShapes = new WeakMap<Leg, RailLegShape>()
/**
 * 時刻表にある鉄道の便の区間（kind:'bus' で pattern.rail）を、線路の形に沿って描くときの線。
 * 走る道筋（shapes.txt）が無い便にだけ入れる（addRailTracks）。無ければ、いままでどおり駅を結ぶ（legPath）
 */
const railTracks = new WeakMap<Leg, [number, number][]>()
/** 駅と線路のデータの出典（stations.json・rail-lines.json の source と同じ内容。出典欄はデータを読む前から出すのでここにも持つ） */
const STATIONS_SOURCE = {
  name: '国土数値情報（鉄道データ）2025年度版',
  provider: '国土交通省',
  url: 'https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N02-2025.html',
  license: 'CC BY 4.0',
  licenseUrl: 'https://creativecommons.org/licenses/by/4.0/deed.ja',
}
/** 歩ける距離の目安（m）。出発地→乗り場、停留所→行き先 */
const ACCESS_M = 1500
let searching = false
/** 検索の通し番号。調べているあいだに出発地・行き先が変わったり消されたりしたら、古い検索の結果は捨てる */
let searchSeq = 0
let selectedJourney = 0
const nowRounded = ((): { date: string; time: string } => {
  const d = new Date(Date.now() + 5 * 60000)
  d.setMinutes(Math.ceil(d.getMinutes() / 5) * 5, 0, 0)
  const p2 = (n: number): string => String(n).padStart(2, '0')
  return { date: `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`, time: `${p2(d.getHours())}:${p2(d.getMinutes())}` }
})()
const when = { ...nowRounded }
const p2 = (n: number): string => String(n).padStart(2, '0')
const ymdDash = (d: Date): string => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`
const DOW = '日月火水木金土'
const dateLabel = (d: Date): string => `${d.getMonth() + 1}月${d.getDate()}日（${DOW[d.getDay()]}）`

/**
 * 検索の初期日時：いま走っていればいま、きょうの運行が終わっていたり運休なら「次に走る日の始発」。
 * 夜や運休日に開いても、最初の検索で何か出るようにする。
 */
function pickDefaultWhen(): void {
  const now = new Date()
  const lastEnd = Math.max(0, ...area.windows.map((w) => parseHm(w.end)))
  const nowMin = now.getHours() * 60 + now.getMinutes()
  if (runsOn(area, now) && nowMin + 30 < lastEnd) {
    when.date = nowRounded.date
    when.time = nowRounded.time
    return
  }
  for (let i = 1; i <= 14; i++) {
    const d = new Date(now)
    d.setDate(d.getDate() + i)
    if (runsOn(area, d)) {
      when.date = ymdDash(d)
      const first = Math.min(...area.windows.map((w) => parseHm(w.start)))
      when.time = Number.isFinite(first) ? `${p2(Math.floor(first / 60))}:${p2(first % 60)}` : '08:00'
      return
    }
  }
}
function parseHm(t: string): number {
  const m = /^(\d{1,2}):(\d{2})/.exec(t)
  return m ? Number(m[1]) * 60 + Number(m[2]) : 0
}

// ── 地図エンジン ─────────────────────────────
// Google マップ（運営側キーがあり Maps JavaScript API が使えるとき）を優先し、
// 使えなければ Leaflet ＋ 地理院タイルに自動で切り替える（キー無し・API未有効・
// 社内ネットワークで Google がブロック、どの場合でもページは動く）。

let lmap: L.Map | null = null
let lHome: L.CircleMarker | null = null
let lLines: L.Polyline[] = []
/** 乗りつぎ地点の名前の札（地理院地図）。置く向きは placeXferLabels が決める */
let lXfer: { marker: L.Marker; tp: TransferPoint }[] = []
const lStopLayer = L.layerGroup()

// Google 側。型パッケージを増やさないため any で扱う
/* eslint-disable @typescript-eslint/no-explicit-any */
let gmap: any = null
let gShapes: any[] = []
let gHome: any = null
let gLines: any[] = []
/** 乗りつぎ地点の名前の札（Google マップ）。size は札の大きさ（px。文字の幅から見積もる） */
let gXfer: { marker: any; tp: TransferPoint; size: { w: number; h: number } }[] = []

/** 地図のタップ（両エンジン共通の処理） */
function handleTap(lat: number, lon: number): void {
  // Google の候補を選んで待っているあいだは、その欄の場所を、押した位置で決める（候補の位置に合わせたり、置きかえたりしない）
  const field = waiting ? waiting.field : pickMode
  if (field === 'dest') setDest(lat, lon, '地図で選んだ場所')
  else setOrigin(lat, lon, '地図で選んだ場所')
}

/** 地図の上の案内を出す */
function showMapHint(text: string): void {
  const hint = document.getElementById('map-hint')
  if (!hint) return
  hint.textContent = text
  hint.removeAttribute('hidden')
}

/**
 * 検索バーで Google の候補を選んだ：場所は決めない。地図をその場所の周囲まで寄せて目印（オレンジの輪）を置き、利用者が地図を押すのを待つ。
 * その欄にすでに決まっていた場所は消す（欄には候補の名前が出るので、前の場所の「この場所から乗れる？」や検索結果が残ると、
 * 候補の場所についての表示に見えてしまう）。
 */
function waitForTap(field: PlaceField, spot: GoogleSpot): void {
  const hint = document.getElementById('map-hint')
  const hintBefore = waiting ? waiting.hintBefore : { text: hint?.textContent ?? '', hidden: hint?.hasAttribute('hidden') ?? true }
  waiting?.mark?.remove()
  waiting = null
  searchSeq++
  searching = false
  journeys = null
  stationResult = null
  nearGuide = null
  stationArrive = ''
  if (field === 'origin') {
    picked = null
    originLabel = ''
  } else dest = null
  waiting = { field, name: spot.name, mark: null, hintBefore }
  pickMode = field
  renderPanel()
  renderMap()
  waiting.mark = showSpot(spot)
  showMapHint(field === 'origin' ? '地図の、乗りたい場所を押してください' : '地図の、行き先を押してください')
  // スマホでは、地図のすぐ下に検索バー（候補の名前と「地図を押すと決まります」）が見えるところまで戻す
  if (window.matchMedia('(max-width: 899px)').matches) panel.scrollTo({ top: 0 })
  placeBar.sync()
}

/**
 * 地図を押すのを待つのを終える：目印を消す。案内は、restoreHint なら待ち始める前の状態に戻し、そうでなければ消す。
 * 画面（パネル・検索バー）の描き直しは、呼んだ側で行う
 */
function endWaiting(restoreHint: boolean): void {
  if (!waiting) return
  const { mark, hintBefore } = waiting
  mark?.remove()
  waiting = null
  pickMode = 'origin'
  const hint = document.getElementById('map-hint')
  if (!hint) return
  if (restoreHint && !hintBefore.hidden) showMapHint(hintBefore.text)
  else hint.setAttribute('hidden', '')
}

/** 地図を押さずに、待つのをやめる（別の欄に移った・「やめる」を押した）：目印と案内を消し、欄の候補の名前も消す */
function cancelWaiting(): void {
  if (!waiting) return
  endWaiting(false)
  renderPanel()
  placeBar.sync()
}

/** 出発地（乗りたい場所）を決める。地図を押したときも、検索バーの手元のデータの候補から選んだときも、ここを通る */
function setOrigin(lat: number, lon: number, label: string): void {
  if (waiting?.field === 'origin') endWaiting(false)
  stationArrive = ''
  picked = { lat, lon }
  originLabel = label
  if (dest) void runSearch()
  // 押した場所が別のエリアの区域の中なら、そのエリアに切り替える
  // （住民はエリアの境目を知らないので、地図に任せる）
  const hit = data.view.areas.find((x) =>
    [...x.board.zones, ...x.alight.zones].some((z) => insideZone(lat, lon, z.rings)),
  )
  if (hit && hit !== area) area = hit
  renderMap()
  renderPanel()
  // 目的地が地図を押すのを待っているあいだは、その案内を残す
  if (!waiting) document.getElementById('map-hint')?.setAttribute('hidden', '')
  placeBar.sync()
}

/** 行き先を決める。地図を押したときも、検索バーの手元のデータの候補から選んだときも、ここを通る */
function setDest(lat: number, lon: number, name: string): void {
  // 待っていたのが目的地なら、案内は待ち始める前の状態に戻す（出発地がまだなら「乗りたい場所を押してください」が残る）
  if (waiting?.field === 'dest') endWaiting(true)
  stationArrive = ''
  dest = { lat, lon, name }
  if (!waiting) pickMode = 'origin'
  // 出発地がまだのとき（検索バーで目的地を先に入れたとき）は、「乗りたい場所を押してください」の案内を残す
  if (picked && !waiting) document.getElementById('map-hint')?.setAttribute('hidden', '')
  void runSearch()
  renderMap()
  renderPanel()
  placeBar.sync()
}

/** Google の地図を試す。キー無し・読み込み失敗・認証エラー（API未有効等）なら false */
async function tryGoogleMap(el: HTMLElement): Promise<boolean> {
  const key = getGoogleMapsKey()
  if (!key) return false
  gmap = await createGoogleMap(el, key)
  if (!gmap) return false
  gmap.addListener('click', (e: any) => handleTap(e.latLng.lat(), e.latLng.lng()))
  // 地図を動かす・拡大縮小するたびに、乗りつぎ地点の札を、ほかの印に重ならない向きに置き直す
  gmap.addListener('idle', () => placeXferLabels())
  return true
}

function mountLeaflet(el: HTMLElement): void {
  // ビューを決める前にマーカーを足すと全部同じ点に描かれるので、仮のビューを先に設定しておく
  lmap = L.map(el, { zoomControl: true }).setView([36.2, 138.3], 5)
  L.tileLayer('https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png', {
    attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener">地理院タイル</a>',
    maxZoom: 18,
  }).addTo(lmap)
  lStopLayer.addTo(lmap)
  lmap.on('click', (e: L.LeafletMouseEvent) => handleTap(e.latlng.lat, e.latlng.lng))
  // 地図を動かす・拡大縮小するたびに、乗りつぎ地点の札を、ほかの印に重ならない向きに置き直す
  lmap.on('zoomend moveend', () => placeXferLabels())
}

async function mountMap(): Promise<void> {
  const el = document.getElementById('map')!
  if (await tryGoogleMap(el)) return
  mountLeaflet(el)
}

function nearestStops(lat: number, lon: number, stops: ViewStop[], n: number): { stop: ViewStop; m: number }[] {
  return stops
    .map((stop) => ({ stop, m: distanceM(lat, lon, stop.lat, stop.lon) }))
    .sort((a, b) => a.m - b.m)
    .slice(0, n)
}

/** いま見ているエリアの乗降場所（乗る側＋降りる側、重複なし） */
function mapStopsOf(a: ViewArea): ViewStop[] {
  const out = [...a.board.stops]
  for (const st of a.alight.stops) if (!out.some((x) => x.id === st.id)) out.push(st)
  return out
}

function renderMap(): void {
  if (gmap) renderGoogleMap()
  else renderLeafletMap()
}

function renderGoogleMap(): void {
  const g = gapi()
  for (const s of gShapes) s.setMap(null)
  gShapes = []
  // 区域は全エリア分を色分けで描く。見ているエリアだけ濃く
  data.view.areas.forEach((x, i) => {
    const active = x === area
    for (const z of [...x.board.zones, ...x.alight.zones]) {
      gShapes.push(
        new g.maps.Polygon({
          map: gmap,
          paths: z.rings.map((ring) => ring.map(([lng, lat]) => ({ lat, lng }))),
          strokeColor: areaColor(i),
          strokeWeight: active ? 3 : 1.5,
          strokeOpacity: active ? 1 : 0.55,
          fillColor: areaColor(i),
          fillOpacity: active ? 0.14 : 0.05,
          clickable: false,
        }),
      )
    }
  })
  for (const st of mapStopsOf(area)) {
    gShapes.push(
      new g.maps.Marker({
        map: gmap,
        position: { lat: st.lat, lng: st.lon },
        title: st.name,
        clickable: false,
        icon: { path: g.maps.SymbolPath.CIRCLE, scale: 6, fillColor: '#ffffff', fillOpacity: 1, strokeColor: '#4a80e0', strokeWeight: 2 },
      }),
    )
  }

  if (gHome) gHome.setMap(null)
  gHome = null
  for (const l of gLines) l.setMap(null)
  gLines = []
  if (picked) {
    gHome = new g.maps.Marker({
      map: gmap,
      position: { lat: picked.lat, lng: picked.lon },
      title: '乗りたい場所',
      clickable: false,
      zIndex: 10,
      icon: { path: g.maps.SymbolPath.CIRCLE, scale: 10, fillColor: '#f3a4c0', fillOpacity: 0.9, strokeColor: '#b0416f', strokeWeight: 4 },
    })
    for (const { stop } of nearestStops(picked.lat, picked.lon, area.board.stops, 3).filter(({ m }) => m <= FAR_M)) {
      gLines.push(
        new g.maps.Polyline({
          map: gmap,
          path: [
            { lat: picked.lat, lng: picked.lon },
            { lat: stop.lat, lng: stop.lon },
          ],
          clickable: false,
          strokeOpacity: 0,
          icons: [{ icon: { path: 'M 0,-1 0,1', strokeOpacity: 0.8, strokeColor: '#b0416f', strokeWeight: 3, scale: 3 }, offset: '0', repeat: '14px' }],
        }),
      )
    }
  }
  if (dest) {
    gLines.push(
      new g.maps.Marker({
        map: gmap,
        position: { lat: dest.lat, lng: dest.lon },
        title: '行き先',
        clickable: false,
        zIndex: 10,
        icon: { path: g.maps.SymbolPath.CIRCLE, scale: 10, fillColor: '#cfeedb', fillOpacity: 0.95, strokeColor: '#227a4d', strokeWeight: 4 },
      }),
    )
  }
  const j = shownRoute()
  // デマンド交通の線を道路に沿わせて描いたか（地図のそばの注意書きを出すかどうか）
  let roadDrawn = false
  if (j) {
    for (const part of mapParts(j)) {
      let path = part.pts.map(([lat, lng]) => ({ lat, lng }))
      // デマンド交通と歩く線（100m 以上）は、まず直線で描き、道順の形が届いたら道路に沿った線に差し替える
      if (part.road) {
        const road = roadPathFor(path[0], path[path.length - 1], part.road)
        if (road) {
          path = road
          if (part.road === 'DRIVING') roadDrawn = true
        }
      }
      if (part.kind === 'rail') {
        // 鉄道など（途中までの案内の、時刻を調べていない区間と、時刻表にある鉄道の便）は、濃い灰色の実線に白い破線を重ねた、しま模様
        gLines.push(new g.maps.Polyline({ map: gmap, path, clickable: false, strokeColor: RAIL_LINE.color, strokeWeight: RAIL_LINE.weight, strokeOpacity: 1, zIndex: 6 }))
        gLines.push(
          new g.maps.Polyline({
            map: gmap,
            path,
            clickable: false,
            strokeOpacity: 0,
            zIndex: 7,
            icons: [
              {
                // 白い破線：長さ RAIL_LINE.dash（端の丸みを含む）・太さ RAIL_LINE.white を、RAIL_LINE.dash + RAIL_LINE.gap おきに
                icon: { path: 'M 0,-1 0,1', strokeOpacity: 1, strokeColor: '#ffffff', strokeWeight: RAIL_LINE.white, scale: (RAIL_LINE.dash - RAIL_LINE.white) / 2 },
                offset: '0',
                repeat: `${RAIL_LINE.dash + RAIL_LINE.gap}px`,
              },
            ],
          }),
        )
        continue
      }
      if (part.kind === 'far') {
        // 最寄り駅まで歩く距離ではない区間：細い灰色の直線
        gLines.push(new g.maps.Polyline({ map: gmap, path, clickable: false, strokeColor: FAR_LINE.color, strokeWeight: FAR_LINE.weight, strokeOpacity: FAR_LINE.opacity, zIndex: 3 }))
        continue
      }
      if (part.kind === 'walk') {
        // 歩く線は、丸い点を並べる（鉄道などの線より細く見える大きさ）
        gLines.push(
          new g.maps.Polyline({
            map: gmap,
            path,
            clickable: false,
            strokeOpacity: 0,
            zIndex: 6,
            icons: [
              {
                icon: { path: g.maps.SymbolPath.CIRCLE, scale: WALK_LINE.dot / 2, fillColor: WALK_LINE.color, fillOpacity: 1, strokeColor: '#fff', strokeWeight: 1 },
                offset: '0',
                repeat: `${WALK_LINE.step}px`,
              },
            ],
          }),
        )
        continue
      }
      const st = lineStyle(part)
      // 縁取り（白）→ 本体（路線色）の2本重ね。薄い路線色でも地図から浮く
      gLines.push(new g.maps.Polyline({ map: gmap, path, clickable: false, strokeColor: '#ffffff', strokeWeight: st.weight + 6, strokeOpacity: 0.9, zIndex: 4 }))
      gLines.push(new g.maps.Polyline({ map: gmap, path, clickable: false, strokeColor: '#1f2a24', strokeWeight: st.weight + 3, strokeOpacity: 0.55, zIndex: 5 }))
      gLines.push(
        new g.maps.Polyline({
          map: gmap,
          path,
          clickable: false,
          strokeColor: st.color,
          strokeWeight: st.weight,
          strokeOpacity: st.dash ? 0 : 1,
          zIndex: 6,
          icons: st.dash
            ? [{ icon: { path: 'M 0,-2 0,2', strokeOpacity: 1, strokeColor: st.color, strokeWeight: st.weight, scale: 3 }, offset: '0', repeat: '18px' }]
            : undefined,
        }),
      )
    }
    // 乗る・降りる場所に番号の印
    for (const m of journeyMarks(j)) {
      gLines.push(
        new g.maps.Marker({
          map: gmap,
          position: { lat: m.lat, lng: m.lon },
          title: m.title,
          clickable: false,
          zIndex: 20,
          label: { text: String(m.n), color: '#fff', fontWeight: '700', fontSize: '13px' },
          icon: { path: g.maps.SymbolPath.CIRCLE, scale: 12, fillColor: m.color, fillOpacity: 1, strokeColor: '#fff', strokeWeight: 2.5 },
        }),
      )
    }
  }
  // 乗りつぎ地点の名前の札（「乗りつぎ：荒砥駅」）。文字だけの印（絵は出さない）を、番号の印のそばに置く
  gXfer = (j ? transferPoints(j.legs) : []).map((tp) => {
    const text = xferText(tp)
    const size = xferLabelSize(text)
    const marker = new g.maps.Marker({
      map: gmap,
      position: { lat: tp.lat, lng: tp.lon },
      clickable: false,
      zIndex: 30,
      label: { text, className: 'xfer-glabel', color: XFER_LABEL.ink, fontSize: `${XFER_LABEL.font}px`, fontWeight: '700' },
      icon: xferIcon(g, 0, XFER_CLEAR + size.h / 2),
    })
    gLines.push(marker)
    return { marker, tp, size }
  })
  document.getElementById('map-legend')?.toggleAttribute('hidden', !j)
  document.getElementById('map-road-note')?.toggleAttribute('hidden', !roadDrawn)
  placeXferLabels()
}

// ── 乗りつぎ地点の名前の札（地図）─────────────
// デマンド交通に乗りかえる駅・停留所（journeyView.ts の transferPoints）に、「乗りつぎ：荒砥駅」と名前を出す。
// 札は画面の上でいつも同じ大きさ（拡大・縮小しても読める）。ほかの印・札・凡例に重ならない向きに置き（labelPlace.ts）、
// 地図を動かす・拡大縮小するたびに置き直す。

/** 札の見た目（styles.css の .xfer-tag・.xfer-glabel とそろえる）。spread は、Google マップの札で、文字のまわりに影で付ける余白 */
// line・spread は、Google が描いた札を測った値（文字の行の高さ 19px、styles.css の .xfer-glabel のふち 7px）
const XFER_LABEL = { font: 13, ink: '#7a4300', line: 19, spread: 7 }
/** 印（番号つきの丸。半径 13px）の中心から、札までに空ける距離 */
const XFER_CLEAR = 18
/** 乗り場の丸（半径 6px＋線）を、よける相手に入れるときの大きさ。数が多くてよけきれないことがあるので、印・札・凡例をよけたうえで数える */
const STOP_DOT_R = 8

function xferText(tp: TransferPoint): string {
  return `乗りつぎ：${tp.name}`
}

/** Google マップの札の大きさ（px）。文字の幅を測って見積もる（札そのものは Google が描くので、あとからは測れない） */
function xferLabelSize(text: string): { w: number; h: number } {
  const ctx = document.createElement('canvas').getContext('2d')
  let w = text.length * XFER_LABEL.font
  if (ctx) {
    ctx.font = `700 ${XFER_LABEL.font}px Roboto, Arial, sans-serif`
    w = ctx.measureText(text).width
  }
  return { w: Math.ceil(w) + XFER_LABEL.spread * 2, h: XFER_LABEL.line + XFER_LABEL.spread * 2 }
}

/** Google マップの、文字だけの印（絵は見えない点）。dx・dy は、場所から札の中心までのずれ（px） */
function xferIcon(g: any, dx: number, dy: number): any {
  return { path: 'M 0,0', scale: 1, strokeOpacity: 0, fillOpacity: 0, labelOrigin: new g.maps.Point(dx, dy) }
}

/** Google マップで、緯度経度 → 地図の左上からの px。地図の準備ができていないときは null */
function gPixelOf(): ((lat: number, lon: number) => { x: number; y: number }) | null {
  const g = gapi()
  const el = document.getElementById('map')
  const proj = gmap?.getProjection?.()
  const zoom = gmap?.getZoom?.()
  const c = gmap?.getCenter?.()
  if (!el || !proj || typeof zoom !== 'number' || !c) return null
  const k = 2 ** zoom
  const c0 = proj.fromLatLngToPoint(c)
  return (lat, lon) => {
    const p = proj.fromLatLngToPoint(new g.maps.LatLng(lat, lon))
    return { x: (p.x - c0.x) * k + el.clientWidth / 2, y: (p.y - c0.y) * k + el.clientHeight / 2 }
  }
}

/**
 * 乗りつぎ地点の札を、ほかの印（乗りたい場所・行き先・番号の印と、その札）と、地図の上に重なっている凡例などに
 * 重ならない向きに置く。乗り場の丸は、なるべく隠さない向きにする（数が多いので、よけきれないことがある）。
 * 地図を描いたとき、動かしたとき、拡大縮小したときに呼ぶ
 */
function placeXferLabels(): void {
  const mapEl = document.getElementById('map')
  if (!mapEl || (lXfer.length === 0 && gXfer.length === 0)) return
  const frame = mapEl.getBoundingClientRect()
  if (frame.width === 0 || frame.height === 0) return
  const rel = (r: DOMRect): Box => ({ x: r.left - frame.left, y: r.top - frame.top, w: r.width, h: r.height })
  const around = (p: { x: number; y: number }, r: number): Box => ({ x: p.x - r, y: p.y - r, w: r * 2, h: r * 2 })
  const size = { w: frame.width, h: frame.height }
  // 地図の上に重なっているもの：線の凡例、その下の注意書き、案内、拡大縮小のボタン、出典
  const obstacles: Obstacle[] = []
  for (const el of document.querySelectorAll<HTMLElement>('#map-legend, #map-road-note, #map-hint, #map .leaflet-control-zoom, #map .leaflet-control-attribution')) {
    const r = el.getBoundingClientRect()
    if (r.width > 0 && r.height > 0) obstacles.push(rel(r))
  }
  const j = shownRoute()
  const marks = j ? journeyMarks(j) : []
  if (gmap) {
    const px = gPixelOf()
    // 地図の準備ができていないときは、はじめの向き（印の下）のまま
    if (!px) return
    const g = gapi()
    for (const p of [picked, dest]) if (p) obstacles.push(around(px(p.lat, p.lon), 15))
    for (const m of marks) obstacles.push(around(px(m.lat, m.lon), 14))
    for (const st of mapStopsOf(area)) obstacles.push({ ...around(px(st.lat, st.lon), STOP_DOT_R), light: true })
    for (const x of gXfer) {
      const pos = placeLabel(px(x.tp.lat, x.tp.lon), x.size, XFER_CLEAR, obstacles, size)
      x.marker.setIcon(xferIcon(g, pos.dx, pos.dy))
      obstacles.push(pos.box)
    }
    return
  }
  if (!lmap) return
  // 地理院地図：乗りたい場所・行き先の札と、番号の印は、画面にある要素の場所をそのまま使う
  for (const el of mapEl.querySelectorAll<HTMLElement>('.leaflet-tooltip, .jr-pin')) obstacles.push(rel(el.getBoundingClientRect()))
  for (const p of [picked, dest]) if (p) obstacles.push(around(lmap.latLngToContainerPoint([p.lat, p.lon]), 15))
  for (const st of mapStopsOf(area)) obstacles.push({ ...around(lmap.latLngToContainerPoint([st.lat, st.lon]), STOP_DOT_R), light: true })
  for (const x of lXfer) {
    const tag = x.marker.getElement()?.querySelector<HTMLElement>('.xfer-tag')
    if (!tag) continue
    const r = tag.getBoundingClientRect()
    const pos = placeLabel(lmap.latLngToContainerPoint([x.tp.lat, x.tp.lon]), { w: r.width, h: r.height }, XFER_CLEAR, obstacles, size)
    tag.style.transform = `translate(calc(-50% + ${pos.dx}px), calc(-50% + ${pos.dy}px))`
    obstacles.push(pos.box)
  }
}

/** これより短い徒歩は、道順を問い合わせず直線のまま */
const ROAD_MIN_WALK_M = 100

/** 道路に沿わせる区間か。デマンド交通＝車の道順、100m 以上の徒歩＝歩く道順。路線バス・鉄道などは対象外（null） */
function roadModeOf(leg: Leg): RoadMode | null {
  if (leg.kind === 'flex' || leg.kind === 'flexOpen') return 'DRIVING'
  if (leg.kind === 'walk' && leg.m >= ROAD_MIN_WALK_M) return 'WALKING'
  return null
}

/** 道順の形を待っている問い合わせ（届いたときの描き直しを、問い合わせ1つにつき1回だけ仕掛けるため） */
const roadWatched = new WeakSet<Promise<RoadPt[] | null>>()

/**
 * Google マップ用：2点のあいだの道路に沿った線。分かっていればそれを返す。
 * まだなら問い合わせて null を返し（呼び出し側は直線で描く）、届いたら地図を描き直して差し替える。
 * 待っている間に別の検索・別の経路に変わっていたら、届いた結果では描き直さない（古い結果は捨てる）。
 * 失敗・道が見つからないときは null のまま（直線）。経路の探し方・時刻・所要時間には使わない。
 */
function roadPathFor(a: RoadPt, b: RoadPt, mode: RoadMode): RoadPt[] | null {
  const known = roadPathKnown(a, b, mode)
  if (known !== undefined) return known
  const p = fetchRoadPath(a, b, mode)
  if (!roadWatched.has(p)) {
    roadWatched.add(p)
    void p.then((road) => {
      if (!road || !gmap) return
      // いま描いている線（出発地〜最寄り駅の線も含む）に、この2点の線がまだあるときだけ描き直す
      const cur = shownRoute()
      const still =
        !!cur &&
        mapParts(cur).some((part) => {
          if (part.road !== mode) return false
          const [from, to] = [part.pts[0], part.pts[part.pts.length - 1]]
          return from[0] === a.lat && from[1] === a.lng && to[0] === b.lat && to[1] === b.lng
        })
      if (still) renderMap()
    })
  }
  return null
}

/**
 * いま地図に描く経路：選んでいる経路、無ければ途中までの案内、それも無ければ、いちばん近い駅までの案内
 * （どれも legs を持つ。いちばん近い駅までの案内は、鉄道などの区間と、駅から歩ける距離のときの徒歩だけ）
 */
function shownRoute(): { legs: Leg[] } | undefined {
  return journeys?.[selectedJourney] ?? stationResult?.journey ?? nearGuide ?? undefined
}

/** 経路の乗る場所・降りる場所（番号つきの印）。徒歩区間の端は乗り物の端と重なるので乗り物側だけ */
function journeyMarks(j: { legs: Leg[] }): { lat: number; lon: number; n: number; title: string; color: string }[] {
  const out: { lat: number; lon: number; n: number; title: string; color: string }[] = []
  let n = 1
  j.legs.forEach((leg, i) => {
    if (leg.kind === 'walk') return
    if (leg.kind === 'rail') {
      // 範囲の外の区間は駅の側にだけ印。隣がデマンド交通なら、その乗る／降りる印と重なるので付けない
      const neighbor = leg.stationEnd === 'to' ? j.legs[i + 1] : j.legs[i - 1]
      if (neighbor && neighbor.kind !== 'walk') return
      const st = leg.stationEnd === 'to' ? leg.to : leg.from
      out.push({ lat: st.lat, lon: st.lon, n: n++, title: st.name ?? '駅', color: '#5b6b8c' })
      return
    }
    const pts = legPts(leg)
    // 路線バス＝青、時刻表にある鉄道の便＝鉄道などの線と同じ灰色がかった青、デマンド交通＝桃色
    const color = leg.kind === 'bus' ? (leg.pattern.rail ? '#5b6b8c' : '#4a80e0') : '#b0416f'
    const [fromName, toName] =
      leg.kind === 'bus'
        ? [tt!.stops[leg.pattern.stops[leg.fromIdx]].name, tt!.stops[leg.pattern.stops[leg.toIdx]].name]
        : [leg.from.name ?? '乗る場所', leg.to.name ?? '降りる場所']
    out.push({ lat: pts[0][0], lon: pts[0][1], n: n++, title: `${fromName}で乗る`, color })
    const last = pts[pts.length - 1]
    out.push({ lat: last[0], lon: last[1], n: n++, title: `${toName}で降りる`, color })
  })
  return out
}

/**
 * 地図に描く線1本。区間（Leg）1つが1本になる。鉄道などの区間だけは、線路の形があるとき
 * 「出発地〜最寄り駅」（歩く線。駅まで 2km を超えるときは、細い灰色の直線）と「最寄り駅〜範囲の中の駅」（鉄道などの線）の2本になる。
 */
interface MapPart {
  /**
   * 線の見た目。walk＝歩く（徒歩の区間と、出発地〜最寄り駅。駅への行き方は調べていない）／rail＝鉄道など（時刻表にある鉄道の便も、この線）／
   * flex＝デマンド交通／bus＝路線バス／far＝出発地〜最寄り駅が歩く距離ではないとき（車やバスなどで行く区間。行き方は調べていない）
   */
  kind: 'walk' | 'rail' | 'flex' | 'bus' | 'far'
  pts: [number, number][]
  /** 道路に沿わせるときの道順の種類（Google マップのときだけ使う）。沿わせない線（路線バス・鉄道など・100m 未満の歩く線・far）は null */
  road: RoadMode | null
  /** 路線バスの路線色 */
  color?: string
}

function mapParts(j: { legs: Leg[] }): MapPart[] {
  const out: MapPart[] = []
  for (const leg of j.legs) {
    if (leg.kind === 'bus') {
      // 時刻表にある鉄道の便（routes.txt の route_type が鉄道）は、凡例の「鉄道など」と同じ、しま模様の線で描く
      if (leg.pattern.rail) out.push({ kind: 'rail', pts: legPts(leg), road: null })
      else out.push({ kind: 'bus', pts: legPts(leg), road: null, color: readableRouteColor(leg.pattern.color) })
      continue
    }
    if (leg.kind === 'rail') {
      const shape = railShapes.get(leg)
      if (!shape) {
        // 線路の形が無い（150km を超えるなど）：いままでどおり1本の直線
        out.push({ kind: 'rail', pts: legPts(leg), road: null })
        continue
      }
      const rail: MapPart = { kind: 'rail', pts: shape.rail, road: null }
      // 出発地（逆向きなら行き先）が駅そのもの（最寄り駅まで 100m 以内）のときは、短い「歩く」の線を出さない（もう駅にいる）
      if (shape.accessM <= ACCESS_NEAR_M) {
        out.push(rail)
        continue
      }
      const [a, b] = [shape.access[0], shape.access[shape.access.length - 1]]
      // 出発地（逆向きなら行き先）から最寄り駅までが 2km を超えるときは、歩く線にしない（川内村の役場から神俣駅までは約13km）。
      // 細い灰色の直線で描き、歩く道順の問い合わせもしない（road: null）
      const access: MapPart =
        shape.accessM > ACCESS_WALK_MAX_M
          ? { kind: 'far', pts: shape.access, road: null }
          : { kind: 'walk', pts: shape.access, road: distanceM(a[0], a[1], b[0], b[1]) >= ROAD_MIN_WALK_M ? 'WALKING' : null }
      out.push(...(leg.stationEnd === 'to' ? [access, rail] : [rail, access]))
      continue
    }
    out.push({ kind: leg.kind === 'walk' ? 'walk' : 'flex', pts: legPts(leg), road: roadModeOf(leg) })
  }
  return out
}

// 線の見た目（Google マップ・地理院地図・凡例でそろえる。凡例は styles.css の .map-legend .lg-*）。
// 歩く＝丸い点を並べた線／鉄道など＝濃い灰色の実線に白い破線を重ねた、しま模様／デマンド＝桃色の破線／路線バス＝路線色の実線
// （このほか、途中までの案内で、出発地から最寄り駅までが歩く距離ではないときの、細い灰色の直線 FAR_LINE がある）
/** 歩く線：直径 dot の丸い点を、step おきに */
const WALK_LINE = { color: '#4f6656', dot: 5, step: 11 }
/** 鉄道などの線：太さ weight の実線の上に、太さ white・長さ dash の白い破線を、gap あけて重ねる */
const RAIL_LINE = { color: '#3a4353', weight: 7, white: 3, dash: 9, gap: 7 }
/** 出発地〜最寄り駅が歩く距離ではないときの線（far）：目立たない細い灰色の直線。凡例には出さない（案内の文で説明する） */
const FAR_LINE = { color: '#8a9199', weight: 2, opacity: 0.9 }

/** デマンド交通と路線バスの線の見た目（両エンジン共通） */
function lineStyle(part: MapPart): { color: string; weight: number; dash: boolean } {
  if (part.kind === 'flex') return { color: '#d2437f', weight: 6, dash: true }
  return { color: part.color ?? '#4a80e0', weight: 7, dash: false }
}

/** 路線色が薄すぎる（白地図で読めない）ときは少し濃くする */
function readableRouteColor(hex: string | undefined): string {
  if (!hex) return '#4a80e0'
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex)
  if (!m) return '#4a80e0'
  let [r, g, b] = [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)]
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
  if (lum > 180) {
    const k = 170 / lum
    r = Math.round(r * k)
    g = Math.round(g * k)
    b = Math.round(b * k)
  }
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`
}

/**
 * 区間を地図に描くための [緯度, 経度] の列。路線バス・鉄道の便は、走る道筋（shapes）があればそれに沿う。
 * 走る道筋の無い鉄道の便は、線路の形をたどれていれば（railTracks）線路に沿い、無ければ駅を結ぶ。
 * 鉄道など（時刻表に無い区間）は、線路の形があれば線路に沿う
 */
function legPts(leg: Leg): [number, number][] {
  if (leg.kind === 'bus') return railTracks.get(leg) ?? legPath(tt!, leg.pattern, leg.trip, leg.fromIdx, leg.toIdx)
  // 鉄道などは、線路の形があれば「出発地〜最寄り駅」と「最寄り駅〜範囲の中の駅（線路に沿う）」をつないだ列
  // （地図に寄せる範囲に使う。描くときは mapParts で2本に分ける）
  if (leg.kind === 'rail') {
    const shape = railShapes.get(leg)
    if (shape) return leg.stationEnd === 'to' ? [...shape.access, ...shape.rail.slice(1)] : [...shape.rail, ...shape.access.slice(1)]
  }
  return [
    [leg.from.lat, leg.from.lon],
    [leg.to.lat, leg.to.lon],
  ]
}

function renderLeafletMap(): void {
  if (!lmap) return
  lStopLayer.clearLayers()
  // 区域は全エリア分を色分けで描く（全体が見える）。見ているエリアだけ濃く、他は薄く点線で
  data.view.areas.forEach((x, i) => {
    const active = x === area
    for (const z of [...x.board.zones, ...x.alight.zones]) {
      L.polygon(
        z.rings.map((ring) => ring.map(([lng, lat]) => [lat, lng] as L.LatLngExpression)),
        active
          ? { color: areaColor(i), weight: 3, fillOpacity: 0.14 }
          : { color: areaColor(i), weight: 1.5, dashArray: '4 5', fillOpacity: 0.05 },
      )
        .bindTooltip(esc(x.name || z.name))
        .addTo(lStopLayer)
    }
  })
  for (const st of mapStopsOf(area)) {
    L.circleMarker([st.lat, st.lon], { radius: 6, color: '#4a80e0', weight: 2, fillColor: '#fff', fillOpacity: 1 })
      .bindTooltip(esc(st.name), { direction: 'top', offset: [0, -6] })
      .addTo(lStopLayer)
  }

  if (lHome) lHome.remove()
  lHome = null
  for (const l of lLines) l.remove()
  lLines = []
  if (picked) {
    lHome = L.circleMarker([picked.lat, picked.lon], {
      radius: 11,
      color: '#b0416f',
      weight: 4,
      fillColor: '#f3a4c0',
      fillOpacity: 0.9,
    })
      .bindTooltip('乗りたい場所', { permanent: true, direction: 'top', offset: [0, -10], className: 'stop-label' })
      .addTo(lmap)
    for (const { stop } of nearestStops(picked.lat, picked.lon, area.board.stops, 3).filter(({ m }) => m <= FAR_M)) {
      lLines.push(
        L.polyline(
          [
            [picked.lat, picked.lon],
            [stop.lat, stop.lon],
          ],
          { color: '#b0416f', weight: 3, dashArray: '4 7', opacity: 0.8 },
        ).addTo(lmap),
      )
    }
  }
  if (dest) {
    const d = L.circleMarker([dest.lat, dest.lon], { radius: 11, color: '#227a4d', weight: 4, fillColor: '#cfeedb', fillOpacity: 0.95 })
      .bindTooltip('行き先', { permanent: true, direction: 'top', offset: [0, -10], className: 'stop-label' })
      .addTo(lmap)
    lLines.push(d as unknown as L.Polyline)
  }
  const j = shownRoute()
  if (j) {
    for (const part of mapParts(j)) {
      const path = part.pts as L.LatLngExpression[]
      if (part.kind === 'rail') {
        // 鉄道など（途中までの案内の、時刻を調べていない区間と、時刻表にある鉄道の便）は、濃い灰色の実線に白い破線を重ねた、しま模様
        lLines.push(L.polyline(path, { color: RAIL_LINE.color, weight: RAIL_LINE.weight, opacity: 1, lineCap: 'round', lineJoin: 'round' }).addTo(lmap))
        lLines.push(
          L.polyline(path, {
            color: '#fff',
            weight: RAIL_LINE.white,
            opacity: 1,
            // 端を丸くするぶん（太さと同じ長さ）を引いておく
            dashArray: `${RAIL_LINE.dash - RAIL_LINE.white} ${RAIL_LINE.gap + RAIL_LINE.white}`,
            lineCap: 'round',
            lineJoin: 'round',
          }).addTo(lmap),
        )
        continue
      }
      if (part.kind === 'far') {
        // 最寄り駅まで歩く距離ではない区間：細い灰色の直線
        lLines.push(L.polyline(path, { color: FAR_LINE.color, weight: FAR_LINE.weight, opacity: FAR_LINE.opacity, lineCap: 'round' }).addTo(lmap))
        continue
      }
      if (part.kind === 'walk') {
        // 歩く線は、丸い点を並べる（長さ 0.1 の破線の端を丸くして点にする）。白いふちを下に重ねる
        const dots = `0.1 ${WALK_LINE.step - 0.1}`
        lLines.push(L.polyline(path, { color: '#fff', weight: WALK_LINE.dot + 2, opacity: 1, dashArray: dots, lineCap: 'round' }).addTo(lmap))
        lLines.push(L.polyline(path, { color: WALK_LINE.color, weight: WALK_LINE.dot, opacity: 1, dashArray: dots, lineCap: 'round' }).addTo(lmap))
        continue
      }
      const st = lineStyle(part)
      // 縁取り（白）→ 影（濃灰）→ 本体（路線色）
      lLines.push(L.polyline(path, { color: '#fff', weight: st.weight + 6, opacity: 0.9, lineCap: 'round', lineJoin: 'round' }).addTo(lmap))
      lLines.push(L.polyline(path, { color: '#1f2a24', weight: st.weight + 3, opacity: 0.55, lineCap: 'round', lineJoin: 'round' }).addTo(lmap))
      lLines.push(
        L.polyline(path, {
          color: st.color,
          weight: st.weight,
          opacity: 1,
          dashArray: st.dash ? '10 12' : undefined,
          lineCap: 'round',
          lineJoin: 'round',
        }).addTo(lmap),
      )
    }
    for (const m of journeyMarks(j)) {
      const icon = L.divIcon({ className: 'jr-pin', html: `<span style="background:${m.color}">${m.n}</span>`, iconSize: [26, 26], iconAnchor: [13, 13] })
      lLines.push(
        L.marker([m.lat, m.lon], { icon, interactive: false, zIndexOffset: 1000 })
          .bindTooltip(esc(m.title), { direction: 'top', offset: [0, -12] })
          .addTo(lmap) as unknown as L.Polyline,
      )
    }
  }
  // 乗りつぎ地点の名前の札（「乗りつぎ：荒砥駅」）。大きさの無い印の中に札を置き、向きは placeXferLabels が決める
  lXfer = (j ? transferPoints(j.legs) : []).map((tp) => {
    const icon = L.divIcon({ className: 'xfer-label', html: `<span class="xfer-tag">${esc(xferText(tp))}</span>`, iconSize: [0, 0] })
    const marker = L.marker([tp.lat, tp.lon], { icon, interactive: false, keyboard: false, zIndexOffset: 2000 }).addTo(lmap!)
    lLines.push(marker as unknown as L.Polyline)
    return { marker, tp }
  })
  document.getElementById('map-legend')?.toggleAttribute('hidden', !j)
  placeXferLabels()
}

function pickedCard(): string {
  if (!picked) {
    return `<section class="check-card">
      <h2>つかいかた</h2>
      <p class="check-big">上の地図で、自宅など<b>「乗りたい場所」を指で押して</b>ください。近くの乗り場をお知らせします。</p>
    </section>`
  }
  const zones = area.board.zones
  let zoneLine = ''
  if (zones.length > 0) {
    const inside = zones.some((z) => insideZone(picked!.lat, picked!.lon, z.rings))
    // 乗り場の無い形態（区域内どこでも乗車）では「下の乗り場まで」とは言わない
    const toStops = area.board.stops.length > 0 ? '下の乗り場までお越しください。' : ''
    zoneLine = inside
      ? `<p class="check-yes">この場所は、乗れる範囲の<b>中</b>です 🙆</p>`
      : `<p class="check-no">この場所は、乗れる範囲の<b>外</b>のようです。${toStops}</p>`
  }
  // 決まった乗り場が無い形態（区域内どこでも乗車）は、区域の中か外かだけを伝える
  if (area.board.stops.length === 0 && zones.length > 0) {
    // 範囲の外の場所（となり町の駅など）：「外のようです」で終わらせず、目的地を入れれば電車などを使った行き方を調べることを伝える。
    // 続きの文は、押すと目的地の欄に移る（data-act="to-dest"）。目的地がもう入っているときは出さない（結果が下に出ている）
    if (!zones.some((z) => insideZone(picked!.lat, picked!.lon, z.rings))) {
      const next = dest
        ? ''
        : `<p><button type="button" class="check-next" data-act="to-dest">目的地を入れると、電車などを使った行き方を調べます。</button></p>`
      return `<section class="check-card">
      <h2>この場所から乗れる？</h2>
      <p class="check-no">ここは、乗れる範囲の<b>外</b>です。</p>
      ${next}
      <p class="check-small">この乗りものは決まった乗り場がなく、色のついた範囲の中から乗れます（予約制）。</p>
    </section>`
    }
    return `<section class="check-card">
      <h2>この場所から乗れる？</h2>
      ${zoneLine}
      <p class="check-small">この乗りものは決まった乗り場がなく、色のついた範囲の中から乗れます（予約制）。</p>
    </section>`
  }

  const near = nearestStops(picked.lat, picked.lon, area.board.stops, 3)

  // いちばん近い乗り場まで歩けない距離なら、徒歩何分とは言わずに「エリアの外」と伝える
  if (near.length > 0 && near[0].m > FAR_M) {
    const km = near[0].m >= 9500 ? String(Math.round(near[0].m / 1000)) : (near[0].m / 1000).toFixed(1)
    return `<section class="check-card">
      <h2>近くの乗り場</h2>
      <p class="check-no check-big">この場所は、このサービスが走っている<b>エリアの外</b>のようです。</p>
      <p>いちばん近い乗り場は <b>${esc(near[0].stop.name)}</b>（約${km}km 先）です。</p>
      <p class="check-small">別の場所を調べるときは、もう一度地図を押してください。</p>
    </section>`
  }

  const items = near
    .map(({ stop, m }) => {
      const min = Math.max(1, Math.ceil(m / 80))
      const walk =
        m < 30
          ? 'すぐそば'
          : `歩いて約${min}分（${m >= 950 ? `${(m / 1000).toFixed(1)}km` : `${Math.max(10, Math.round(m / 10) * 10)}m`}）`
      return `<li><b>${esc(stop.name)}</b><span class="check-walk">${walk}</span></li>`
    })
    .join('')
  return `<section class="check-card">
    <h2>近くの乗り場</h2>
    ${zoneLine}
    <ol class="check-near">${items}</ol>
    <p class="check-small">歩く時間はまっすぐ測った目安です。道のりではもう少しかかることがあります。</p>
  </section>`
}

// ── 乗り継ぎ検索 ──────────────────────────────

/** 近くのフィードを探す範囲：いま見ているエリアの乗り場・区域に、出発地と行き先を足した地点の集まり */
function searchPts(): { lat: number; lon: number }[] {
  const pts: { lat: number; lon: number }[] = []
  for (const st of [...area.board.stops, ...area.alight.stops]) pts.push({ lat: st.lat, lon: st.lon })
  for (const z of [...area.board.zones, ...area.alight.zones]) for (const ring of z.rings) for (const [lon, lat] of ring) pts.push({ lat, lon })
  if (picked) pts.push(picked)
  if (dest) pts.push(dest)
  return pts
}

/**
 * この場所で使う固定路線を索引から自動で選ぶ（利用者は選ばない）。
 * デマンド（Flex）のフィードは時刻表にならないので除く。
 */
async function fixedFeeds(): Promise<IndexedFeed[]> {
  const index = (await loadFeedIndex()).filter((f) => !f.flex)
  // 出発地と行き先が両方あるときは、その両方に届きうる時刻表を先に取る（sources.ts の ends）
  return pickNearbyFeeds(index, searchPts(), { allowToken: hasOdptToken(), ends: picked && dest ? [picked, dest] : undefined })
}

/** 便を残す範囲の箱。桁を丸めて、少し動いただけでは組み直さないようにする */
function withinBox(): [number, number, number, number] {
  const r = (v: number): number => Math.round(v * 50) / 50 // 0.02 度（約 2km）刻み
  return boxAround(searchPts(), WITHIN_MARGIN_M).map(r) as [number, number, number, number]
}

async function buildTimetable(feeds: IndexedFeed[], within: [number, number, number, number]): Promise<Timetable> {
  const t = createTimetable()
  const s = data.source
  addFlexView(t, data.view, {
    label: s?.serviceName ?? (area.name || '作成中のデマンド交通'),
    provider: s?.provider ?? data.view.agencyName,
    url: s?.datasetUrl,
    license: s?.license,
    licenseUrl: s?.licenseUrl,
  })
  feedStatus = feeds.map((feed) => ({ feed, state: 'loading' as const }))
  renderPanel()
  // 近い順に並んでいるので順に読む。読めたものから時刻表に入る
  for (const st of feedStatus) {
    const key = feedKey(st.feed)
    try {
      let loaded = loadedFiles.get(key)
      if (!loaded) {
        loaded = await loadRepoFeed(st.feed)
        loadedFiles.set(key, loaded)
      }
      const n = addFixedFeed(
        t,
        loaded.files,
        {
          label: st.feed.label,
          provider: st.feed.provider,
          url: feedSiteUrl(st.feed),
          license: st.feed.license,
          licenseUrl: st.feed.licenseUrl,
        },
        { within },
      )
      st.state = n > 0 ? 'ok' : 'none'
      st.detail = n > 0 ? `${n}便` : '時刻表なし'
      st.fetchedAt = loaded.fetchedAt
    } catch (e) {
      st.state = 'fail'
      st.detail = e instanceof Error ? e.message : String(e)
    }
    renderPanel()
  }
  buildTransfers(t)
  return t
}

/** いまの場所に合う時刻表を返す。必要なフィードの組が変わっていれば組み直す */
function ensureTimetable(): Promise<Timetable> {
  if (ttBuilding) return ttBuilding
  ttBuilding = (async () => {
    const feeds = await fixedFeeds()
    const within = withinBox()
    const keys = `${feeds.map(feedKey).join('|')}@${within.join(',')}`
    if (tt && keys === ttFeedKeys) return tt
    const t = await buildTimetable(feeds, within)
    tt = t
    ttFeedKeys = keys
    return t
  })().finally(() => {
    ttBuilding = null
  })
  return ttBuilding
}

async function runSearch(): Promise<void> {
  if (!picked || !dest) return
  const seq = ++searchSeq
  searching = true
  journeys = null
  renderPanel()
  const t = await ensureTimetable()
  // 待っているあいだに、出発地・行き先が変わった（消された）ら、この検索は捨てる
  if (seq !== searchSeq || !picked || !dest) return
  const [y, mo, d] = when.date.split('-').map(Number)
  const [h, mi] = when.time.split(':').map(Number)
  const date = new Date(y, mo - 1, d)
  const res = searchNextDays(t, { ...picked, name: '乗りたい場所' }, dest, { date, depSec: h * 3600 + mi * 60, accessM: ACCESS_M })
  journeys = res.journeys
  shiftedDate = res.shifted ? res.date : null
  noResultHint = journeys.length === 0 ? whyNoResult(t) : ''
  // 1件も無いときだけ、範囲の中の駅から先（駅まで）の途中までの案内を試す
  stationResult = null
  nearGuide = null
  if (journeys.length === 0) {
    const stations = await loadStations()
    if (seq !== searchSeq || !picked || !dest) return
    stationResult = viaStationNextDays(t, { ...picked, name: '乗りたい場所' }, dest, stations, { date, depSec: h * 3600 + mi * 60, accessM: ACCESS_M })
    // 鉄道などの区間の線を、線路の形に沿わせる（出発地にいちばん近い駅から、範囲の中の駅まで）。
    // 線路の形は、途中までの案内を出すときにだけ読む。読めない・つながらない・150km を超えるときは直線のまま
    // それも無いとき（行き先のエリアの区域の中に駅が無い、など）は、いちばん近い駅までの案内（時刻は作らない）
    if (!stationResult) nearGuide = nearStationGuide(t, { ...picked, name: '乗りたい場所' }, dest, stations, ACCESS_M)
    const rail = (stationResult?.journey ?? nearGuide)?.legs.find((l) => l.kind === 'rail')
    if (rail && rail.kind === 'rail') {
      const net = await loadRailNet()
      if (seq !== searchSeq) return
      const shape = net ? railLegShape(net, stations, rail) : null
      if (shape) railShapes.set(rail, shape)
    }
  }
  selectedJourney = 0
  searching = false
  renderPanel()
  renderMap()
  const j: { legs: Leg[] } | undefined = journeys[0] ?? stationResult?.journey ?? nearGuide ?? undefined
  // いちばん近い駅までの案内は、駅から先（駅まで）の区間を描かないので、出発地と行き先も入る大きさに寄せる
  if (j) fitRoute(j, nearGuide ? [picked, dest] : [])
  void addRailTracks(t, journeys, seq)
  // 結果が欄の先頭に来るまで送る（スマホ＝地図のすぐ下、パソコン＝右の欄の先頭。幅に関係なく行う。
  // パソコンの大きい画面でも、結果は欄の下のほうに出て、送らないと見えない）。
  // 見つかったときは結果の一覧（.jr-list）の先頭、見つからなかったときは乗りつぎ検索のカード（.jr-card）の先頭
  // （送らないと画面がいちばん上のままで、「見つかりませんでした」や電話の案内が下に隠れて気づけない）。
  // offsetTop はページ上端からの距離になるので、panel との位置の差で計算する
  const target = panel.querySelector<HTMLElement>(j ? '.jr-list' : '.jr-card')
  if (target) {
    const top = target.getBoundingClientRect().top - panel.getBoundingClientRect().top + panel.scrollTop - 8
    panel.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
  }
}

/**
 * 時刻表にある鉄道の便で、走る道筋（shapes.txt）が無いものを、線路の形（rail-lines.json）をたどった線にする。
 * 結果は先に出しておき（駅を結んだ線）、線路の形が読めたら地図だけ描き直す。読めない・たどれない区間は、駅を結んだまま。
 * 待っているあいだに別の検索に変わっていたら、何もしない。経路の探し方・時刻・所要時間には使わない
 */
async function addRailTracks(t: Timetable, js: Journey[], seq: number): Promise<void> {
  const legs = js.flatMap((j) => j.legs).filter((l): l is Extract<Leg, { kind: 'bus' }> => l.kind === 'bus' && !!l.pattern.rail && !l.trip.shapeId)
  if (legs.length === 0) return
  const net = await loadRailNet()
  if (!net || seq !== searchSeq) return
  for (const leg of legs) {
    const stops = leg.pattern.stops.slice(leg.fromIdx, leg.toIdx + 1).map((s): [number, number] => [t.stops[s].lat, t.stops[s].lon])
    const r = railStopsPath(net, stops)
    if (r.traced > 0) railTracks.set(leg, r.path)
  }
  renderMap()
}

/**
 * 「この画面で調べたのは ◯◯ の時刻表です」に出す、このデマンド交通の名前。
 * 検索は全部のエリアを調べるので、エリアが2つ以上あるときは、いま見ているエリアの名前ではなく
 * 「田村らくらくタクシーなど5エリア」のように書く（エリアの名前に共通する頭の部分＋など＋エリアの数）。
 * 共通する部分が無い（1文字以下）ときは、1つめのエリアの名前を使う（「東地区など2エリア」）
 */
function searchedFlexName(): string {
  const areas = data.view.areas
  const own = data.source?.serviceName
  if (areas.length < 2) return own ?? area.name ?? 'このデマンド交通'
  let head = own ?? ''
  if (!head) {
    const names = areas.map((a) => [...a.name])
    const common: string[] = []
    for (let i = 0; i < names[0].length && names.every((n) => n[i] === names[0][i]); i++) common.push(names[0][i])
    // 「田村らくらくタクシー（」の終わりの、かっこ・空白・区切りの記号は落とす
    head = common.join('').replace(/[\s（(［\[「『・／\/:：\-－‐_]+$/u, '')
    if ([...head].length < 2) head = areas[0].name
  }
  return `${head || 'このデマンド交通'}など${areas.length}エリア`
}

/**
 * 見つからなかった理由（HTML）。乗り場までの距離が原因ならそれを先に、
 * そのうえで必ず「何の時刻表で調べたか」を添える（文面は journeyView.ts の noResultHtml）。
 */
function whyNoResult(t: Timetable): string {
  if (!picked || !dest) return ''
  const nearest = (p: { lat: number; lon: number }): { m: number; name: string } => {
    let best = { m: Infinity, name: '' }
    for (const st of t.stops) {
      const m = distanceM(p.lat, p.lon, st.lat, st.lon)
      if (m < best.m) best = { m, name: st.name }
    }
    return best
  }
  const o = nearest(picked)
  const d = nearest(dest)
  const inZone = data.view.areas.some((a) => a.board.zones.some((z) => insideZone(picked!.lat, picked!.lon, z.rings)))
  const destInZone = data.view.areas.some((a) => a.alight.zones.some((z) => insideZone(dest!.lat, dest!.lon, z.rings)))
  // 出発地と行き先がどちらも区域の中なのに見つからない＝別々のエリア（エリアをまたぐ移動）。同じエリアなら通常の検索で見つかる
  const sameArea = data.view.areas.some(
    (a) => a.board.zones.some((z) => insideZone(picked!.lat, picked!.lon, z.rings)) && a.alight.zones.some((z) => insideZone(dest!.lat, dest!.lon, z.rings)),
  )
  const crossArea = inZone && destInZone && !sameArea
  // 調べられる停留所が1つも無いとき（距離が Infinity）は距離の文を出さない
  const far =
    Number.isFinite(o.m) && o.m > ACCESS_M && !inZone
      ? { side: 'origin' as const, ...o }
      : Number.isFinite(d.m) && d.m > ACCESS_M && !destInZone
        ? { side: 'dest' as const, ...d }
        : undefined
  return noResultHtml({
    used: [searchedFlexName(), ...feedStatus.filter((st) => st.state === 'ok').map((st) => st.feed.label)],
    limitM: ACCESS_M,
    far,
    failed: feedStatus.filter((st) => st.state === 'fail').map((st) => st.feed.label),
    crossArea,
  })
}

/** 路線バスの停留所のうち、検索の箱（within）に入るものだけ。全都の時刻表を読んでも、一覧に遠くの停留所を出さない */
function fixedStopsNearby(): TStop[] {
  if (!tt) return []
  const [w, s, e, n] = withinBox()
  return tt.stops.filter((st) => st.feed > 0 && st.lat >= s && st.lat <= n && st.lon >= w && st.lon <= e)
}

/** よく行く場所：病院・駅・役場などを名前から拾う（デマンドの降り場を優先、足りなければ近くのバス停） */
function quickDestinations(): { name: string; lat: number; lon: number }[] {
  const KEYS = ['病院', '駅', '役場', '庁舎', '市役所', '町役場', '医院', 'クリニック', 'センター', 'スーパー', '郵便局', '図書館']
  const out: { name: string; lat: number; lon: number }[] = []
  const seen = new Set<string>()
  const consider = (name: string, lat: number, lon: number): void => {
    if (out.length >= 6 || seen.has(name) || !KEYS.some((k) => name.includes(k))) return
    if (picked && distanceM(picked.lat, picked.lon, lat, lon) < 150) return // 目の前の場所は候補にしない
    seen.add(name)
    out.push({ name, lat, lon })
  }
  const nearby = fixedStopsNearby()
  // 乗り場の無い形態（区域だけ。白鷹町の実例など）：降車区域の中に入る停留所だけ。区域の外の停留所は押しても行けない。
  // 1つも無ければ空（「よく行く場所」の行ごと出ない）
  if (area.board.stops.length === 0) {
    const zones = area.alight.zones
    if (zones.length === 0) return []
    for (const k of KEYS) {
      for (const st of nearby) if (st.name.includes(k) && zones.some((z) => insideZone(st.lat, st.lon, z.rings))) consider(st.name, st.lat, st.lon)
    }
    return out
  }
  for (const k of KEYS) {
    for (const st of data.view.areas.flatMap((a) => a.alight.stops)) if (st.name.includes(k)) consider(st.name, st.lat, st.lon)
  }
  for (const k of KEYS) for (const st of nearby) if (st.name.includes(k)) consider(st.name, st.lat, st.lon)
  return out
}

/** 乗りつぎに使っている時刻表（自動で選んだもの）を小さく示す。時刻表の無いデータは出さない */
function feedStatusHtml(): string {
  const shown = feedStatus.filter((st) => st.state !== 'none')
  if (shown.length === 0) {
    return feedStatus.length === 0 && tt
      ? `<p class="check-small">この近くに公表されている路線バスの時刻表は見つからなかったので、デマンド交通だけで調べています。</p>`
      : ''
  }
  const lines = shown.map((st) => {
    const mark = st.state === 'ok' ? '✓' : st.state === 'fail' ? '✕' : '…'
    const got = st.fetchedAt ? `、${new Date(st.fetchedAt).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} 取得` : ''
    const txt = st.state === 'loading' ? '読み込んでいます' : st.state === 'ok' ? `（${st.detail}${got}）` : '読み込めませんでした'
    const name = st.feed.label.includes(st.feed.provider) ? st.feed.label : `${st.feed.provider} ${st.feed.label}`
    return `<li class="${st.state}"><b>${mark}</b> ${esc(name)}${txt}</li>`
  })
  return `<details class="jr-add"><summary>乗りつぎに使っている時刻表（近くのものを自動で選んでいます）</summary><ul class="jr-feeds">${lines.join('')}</ul>
    <p class="check-small">載っているのは、国のリポジトリと公共交通オープンデータセンターで公開されている時刻表です。公開されていないバス会社の路線は調べられません。</p></details>`
}

/** 「◯◯駅に着く時刻」の欄の中身と、その時刻から先のデマンド交通（計算は router.ts の rideFromStation）。欄を置かない案内なら undefined */
function stationArriveView(sr: StationResult): StationArriveView | undefined {
  const open = sr.journey.dir === 'in' ? sr.journey.legs.find((l) => l.kind === 'flexOpen') : undefined
  if (!open || open.kind !== 'flexOpen') return undefined
  const sec = stationArrive ? parseHm(stationArrive) * 60 : undefined
  return { value: stationArrive, sec, onward: sec === undefined ? undefined : rideFromStation(open, sec, sr.date) }
}

/**
 * 駅に着く時刻が変わったとき：駅から先（デマンド交通）の行だけを書き替える。
 * 入力欄は作り直さない（作り直すと、キーボードで打っている途中の状態が外れて、続きの文字が入らない）
 */
function refreshStationRow(): void {
  const old = panel.querySelector('.jr-station .jr-flex')
  if (!stationResult || !old) return
  const tpl = document.createElement('template')
  tpl.innerHTML = stationJourneyHtml(stationResult.journey, { arrive: stationArriveView(stationResult) })
  const row = tpl.content.querySelector('.jr-flex')
  if (row) old.replaceWith(row)
}

/**
 * 駅から先の行が欄の下にはみ出すときだけ、入力欄の見出しが欄の上に隠れない範囲で、はみ出した分を送る
 * （スマホは欄が低く、時刻を入れた直後に「着く時刻」が下に隠れるため）
 */
function showStationRow(): void {
  const row = panel.querySelector<HTMLElement>('.jr-station .jr-flex')
  const label = panel.querySelector<HTMLElement>('.jr-arrive')
  if (!row || !label) return
  const pr = panel.getBoundingClientRect()
  const over = row.getBoundingClientRect().bottom - pr.bottom + 8
  const room = label.getBoundingClientRect().top - pr.top - 8
  if (over > 0) panel.scrollTo({ top: panel.scrollTop + Math.max(0, Math.min(over, room)), behavior: 'instant' })
}

/** 日にち・出発したい時刻の入力欄の値で調べ直す（キーボードで打っている途中には呼ばない） */
function applyWhen(el: HTMLInputElement): void {
  const key = el.dataset.act === 'when-date' ? 'date' : 'time'
  const v = el.value || nowRounded[key]
  // 打ち直して元と同じ値になったときは、調べ直さない
  if (el.value !== '' && v === when[key]) return
  when[key] = v
  void runSearch()
}

/** キーボードで打ち終わった：待っていた反映（調べ直し、または画面を送る）を1回だけ行う */
function finishTyping(): void {
  if (!typing) return
  const { el, timer, changed } = typing
  window.clearTimeout(timer)
  typing = null
  if (!el.isConnected) return
  if (el.dataset.act === 'station-arrive') {
    if (changed) showStationRow()
  } else applyWhen(el)
}

/**
 * Google マップの乗換案内を、日にちと時刻が入った形で開くか。パソコン（幅 900px 以上で、指で操作する端末ではない）のときだけ。
 * 日にちと時刻が入る形は Google の説明書に無く、スマホの Google マップのアプリで正しく開くかを確かめていないので、
 * スマホ・タブレット（指で操作する端末）と、せまい幅では、いままでの形（?api=1…。日にちは入らない）で開く
 */
function mapsDated(): boolean {
  return window.matchMedia('(min-width: 900px)').matches && !window.matchMedia('(pointer: coarse)').matches
}

/**
 * Google マップに渡す出発の時刻（journeyView.ts の mapsDepartSec）。ymd は "2027-01-04"、secOfDay は 0時からの秒。
 * 日にちと時刻が入った形で開かないとき（mapsDated でない）と、日にち・時刻が読めないときは undefined（いままでの形のリンクになる）
 */
function mapsSecAt(ymd: string, secOfDay: number): number | undefined {
  if (!mapsDated()) return undefined
  const [y, m, d] = ymd.split('-').map(Number)
  const v = mapsDepartSec(y, m, d, secOfDay)
  return Number.isFinite(v) ? v : undefined
}

function searchCard(): string {
  if (!picked) return ''
  let destLine: string
  if (dest) {
    destLine = `<p class="jr-dest">行き先：<b>${esc(dest.name ?? '地図で選んだ場所')}</b>
      <button type="button" class="jr-mini" data-act="pick-dest">地図で選び直す</button>
      <button type="button" class="jr-mini" data-act="clear-dest">消す</button></p>`
  } else if (pickMode === 'dest') {
    destLine = `<p class="check-big jr-picking">上の地図で<b>「行き先」を指で押して</b>ください。<button type="button" class="jr-mini" data-act="cancel-dest">やめる</button></p>`
  } else {
    const quick = quickDestinations()
    destLine = `<div class="jr-dest-pick">
      ${
        quick.length
          ? `<div class="jr-quick"><span class="jr-quick-label">よく行く場所：</span>${quick
              .map((q) => `<button type="button" class="jr-chip-btn" data-act="quick-dest" data-lat="${q.lat}" data-lon="${q.lon}" data-name="${esc(q.name)}">${esc(q.name)}</button>`)
              .join('')}</div>`
          : ''
      }
      <button type="button" class="jr-btn" data-act="pick-dest">🗺 行き先を地図で押す</button>
    </div>`
  }
  const whenLine = `<div class="jr-when">
    <label>日にち <input type="date" data-act="when-date" value="${esc(when.date)}"></label>
    <label>出発したい時刻 <input type="time" data-act="when-time" value="${esc(when.time)}" step="300"></label>
  </div>`
  // Google マップのリンクは、案内の中の、電車やバスの行のすぐ下に出す（journeyView.ts の legNotes。出発地 → 乗りつぎ地点 など）。
  // 渡す位置は picked・dest と、案内の中の駅・乗り場・停留所＝利用者が地図で押した場所か、手元のデータ（Google の候補の位置は、ここには来ない）
  const askSec = parseHm(when.time) * 60
  // リンクを出したとき、案内のいちばん下に1回だけ添える文
  const mapsNote = `<p class="check-small">${esc(MAPS_COMPARE_NOTE)}</p>`
  // きょうの過ぎた時刻を調べているときは、その旨を添える（過ぎた便も表に出るため）
  const pastToday = when.date === nowRounded.date && when.time < nowRounded.time
  const pastNote = pastToday ? `<p class="check-small">※ もう過ぎた時刻です。きょうこれから乗るなら、時刻を今より後にしてください。</p>` : ''
  const tomorrowBtn = `<button type="button" class="jr-mini" data-act="when-tomorrow">あすの朝 8:00 で調べる</button>`
  let result = ''
  if (dest) {
    const [sy, sm, sd] = when.date.split('-').map(Number)
    const asked = new Date(sy, sm - 1, sd)
    if (searching) result = `<p class="check-big">調べています…</p>`
    else if (journeys && journeys.length === 0 && stationResult) {
      // 途中までの案内（範囲の外から／外へ）。全体の所要と到着時刻は出さない
      const sr = stationResult
      // 「駅まで来れば」の向きは出発したい時刻では絞っていないので、日をずらしたときの文に時刻を入れない
      const askedText = sr.journey.dir === 'in' ? dateLabel(asked) : `${dateLabel(asked)} ${when.time}`
      const dateText = sr.shifted ? `${askedText} には行き方がありません。${dateLabel(sr.date)} の行き方です。` : `${dateLabel(asked)} の行き方です。`
      // 途中までの案内を出すときは、見つからない理由（乗り場まで遠い、など）は出さない（話が食い違うため）
      // 駅に着く時刻が入っていれば、駅から先のデマンド交通の時刻を出す（計算は router.ts の rideFromStation）
      const arrive = stationArriveView(sr)
      // 鉄道などの行の Google マップのリンク（出発地 → その駅。逆向きは、その駅 → 目的地）：パソコンでは、案内の日と時刻が入った形で開く（mapsSecAt）。
      // 時刻は、駅まで来る向きは出発したい時刻、駅から先へ行く向きは、デマンド交通が駅に着く時刻（デマンド交通に乗らないときは、出発したい時刻）
      const beforeRail = sr.journey.legs[sr.journey.legs.findIndex((l) => l.kind === 'rail') - 1]
      const railSec = sr.journey.dir === 'out' && beforeRail?.kind === 'flex' ? beforeRail.arr : askSec
      const mapsSec = mapsSecAt(ymdDash(sr.date), railSec)
      // 日にちが入らない形（スマホなど）のときは、案内の日が今日でなければ、日にちを変えるよう文で伝える
      const mapDate = mapsSec !== undefined || ymdDash(sr.date) === ymdDash(new Date()) ? undefined : dateLabel(sr.date)
      // 鉄道などの線を線路の形に沿って描いたときは、鉄道の行に「線は線路の目安です」と書く
      const railLeg = sr.journey.legs.find((l) => l.kind === 'rail')
      const railShape = railLeg ? railShapes.get(railLeg) : undefined
      const railNear = railShape?.station
      // 出発地（逆向きなら行き先）から、その駅までが歩く距離ではないとき（2km を超える）は、「歩く道」と書かない
      const railNearFar = !!railShape && railShape.accessM > ACCESS_WALK_MAX_M
      // 出発地（逆向きなら行き先）が、その駅そのもの（100m 以内）のときは、「◯◯駅までは歩く道」と書かない
      const railNearClose = !!railShape && railShape.accessM <= ACCESS_NEAR_M
      result = `<div class="jr-list">${stationJourneyHtml(sr.journey, { dateText, arrive, mapDate, railNear, railNearFar, railNearClose, mapsSec })}</div>
        ${pastNote}
        <p class="check-small">範囲の外の区間の時刻は、鉄道会社などの案内でご確認ください。デマンド交通の所要時間は目安です（迎えの時間を約5分、走る速さを約25km/hとして見積もり）。</p>
        ${mapsNote}`
    } else if (journeys && journeys.length > 0) {
      const shiftNote = shiftedDate
        ? `<p class="check-no"><b>${esc(dateLabel(asked))} ${esc(when.time)}</b> には行き方がありません。次に行けるのは <b>${esc(dateLabel(shiftedDate))}</b> です。</p>`
        : `<p class="check-small">${esc(dateLabel(asked))} の行き方です。</p>`
      // Google マップのリンク：日にちは、案内に出ている日（その日の便が無くて、別の日の案内になったときは、その日）。
      // 出発地から始まる部分の時刻は、出発したい時刻（別の日の案内のときは、その日を探し始めた朝の時刻＝この案内を探した時刻）
      const day = shiftedDate ?? asked
      const maps: MapsLinkCtx = {
        origin: picked,
        dest,
        askSec: shiftedDate ? NEXT_DAY_START_SEC : askSec,
        departAt: (sec) => mapsSecAt(ymdDash(day), sec),
      }
      result = `${shiftNote}${pastNote}<div class="jr-list">${journeysHtml(journeys, (i) => tt?.stops[i]?.name ?? '', maps, selectedJourney)}</div>
        <p class="check-small">所要時間や歩く時間は目安です。デマンド交通は呼んでから迎えが来るまでを約5分、走る速さを約25km/hとして見積もっています。乗りかえには2分の余裕を見ています。</p>
        ${hasMapsLink(journeys) ? mapsNote : ''}`
    } else if (journeys && journeys.length === 0 && nearGuide) {
      // いちばん近い駅までの案内（「見つかりませんでした」の文と、その理由は出さない。時刻・所要時間・到着時刻は出さない）
      const g = nearGuide
      const railLeg = g.legs.find((l) => l.kind === 'rail')
      const railShape = railLeg ? railShapes.get(railLeg) : undefined
      // Google マップに渡す時刻は、出発したい時刻（この案内には、デマンド交通の着く時刻が無い）
      const mapsSec = mapsSecAt(when.date, askSec)
      const mapDate = mapsSec !== undefined || when.date === ymdDash(new Date()) ? undefined : dateLabel(asked)
      result = `<div class="jr-list">${nearStationHtml(g, {
        mapDate,
        railNear: railShape?.station,
        railNearFar: !!railShape && railShape.accessM > ACCESS_WALK_MAX_M,
        railNearClose: !!railShape && railShape.accessM <= ACCESS_NEAR_M,
        mapsSec,
      })}</div>
        ${mapsNote}`
    } else if (journeys) {
      result = `<p class="check-no check-big">この日時では、行き方が見つかりませんでした。</p>
        ${noResultHint}
        ${pastNote}
        <p class="check-small">日にちや時刻を変えるか、別の行き先でお試しください。走っていない曜日や、予約の締切を過ぎている便は使えません。デマンド交通で行ける範囲の外かもしれません。</p>
        <p>${tomorrowBtn}</p>`
    }
  }
  return `<section class="check-card jr-card">
    <h2>どこへ行く？（乗りつぎ検索）</h2>
    <p class="check-small">デマンド交通と、近くの路線バスなど（公表されている時刻表）を乗り継いで行けるかを調べます。</p>
    ${destLine}
    ${dest || pickMode === 'dest' ? whenLine : ''}
    ${result}
    ${feedStatusHtml()}
  </section>`
}

// ── 検索バー（出発地・目的地を文字で探す）────────────
// 入力欄と候補の一覧は src/placeBar.ts。ここでは、候補の出どころ（手元のデータ）と、選んだあとの処理をつなぐ。
// 出発地を選んだときは、地図を押したときと同じ処理（setOrigin）を通す。

/** 駅（stations.json）を、検索バーの候補の形にしたもの。検索バーの欄に初めて入ったときに読む */
let stationPlaces: LocalPlace[] = []
let stationPlacesAsked = false
function loadStationPlaces(): void {
  if (stationPlacesAsked) return
  stationPlacesAsked = true
  void loadStations().then((stations) => {
    stationPlaces = stations.map((st) => ({ name: `${st.name}駅`, note: '駅', lat: st.lat, lon: st.lon, kind: 2 as const }))
    // 打っている途中に読み終わったら、出している候補に駅を足す
    placeBar.refresh()
  })
}

/** 検索バーの候補にする、手元のデータの場所：デマンド交通の乗り場・降り場、近くのバス停（時刻表が読めていれば）、駅 */
function localPlaces(): LocalPlace[] {
  const out: LocalPlace[] = []
  const demand = new Map<string, { st: ViewStop; board: boolean; alight: boolean }>()
  for (const a of data.view.areas) {
    for (const [stops, side] of [
      [a.board.stops, 'board'],
      [a.alight.stops, 'alight'],
    ] as const) {
      for (const st of stops) {
        const key = `${st.name}@${st.lat},${st.lon}`
        const cur = demand.get(key) ?? { st, board: false, alight: false }
        cur[side] = true
        demand.set(key, cur)
      }
    }
  }
  for (const { st, board, alight } of demand.values()) {
    const note = board && alight ? 'デマンド交通の乗り場・降り場' : board ? 'デマンド交通の乗り場' : 'デマンド交通の降り場'
    out.push({ name: st.name, note, lat: st.lat, lon: st.lon, kind: 0 })
  }
  for (const st of fixedStopsNearby()) out.push({ name: st.name, note: `${tt!.sources[st.feed]?.label ?? '路線バス'}の停留所`, lat: st.lat, lon: st.lon, kind: 1 })
  for (const p of stationPlaces) out.push(p)
  return out
}

/** いま見ているエリアの中心（乗り場と区域を囲む箱のまん中）。候補を近い順に並べるときと、Google の候補を優先して探す中心に使う */
function areaCenter(): { lat: number; lon: number } {
  const pts = ptsOf(area)
  if (pts.length === 0) return { lat: 36.2, lon: 138.3 }
  let [s, w, n, e] = [Infinity, Infinity, -Infinity, -Infinity]
  for (const [lat, lon] of pts) {
    s = Math.min(s, lat)
    n = Math.max(n, lat)
    w = Math.min(w, lon)
    e = Math.max(e, lon)
  }
  return { lat: (s + n) / 2, lon: (w + e) / 2 }
}

/** 検索バーの「消す」と、行き先の「消す」：その欄の場所を消す。調べている途中の検索と、出ていた結果も捨てる */
function clearPlace(field: 'origin' | 'dest'): void {
  // その欄が地図を押すのを待っていたら、やめる（目印と案内を消す）
  if (waiting?.field === field) endWaiting(false)
  searchSeq++
  searching = false
  journeys = null
  stationResult = null
  nearGuide = null
  stationArrive = ''
  if (field === 'origin') {
    picked = null
    originLabel = ''
  } else dest = null
  renderPanel()
  renderMap()
  placeBar.sync()
}

const placeBar = mountPlaceBar(placeSlot, panel, {
  local: (query) => matchLocalPlaces(query, localPlaces(), areaCenter(), 3),
  // Google の候補は、Google の地図と一緒にだけ使う（地理院地図のときは呼ばない）
  useGoogle: () => !!gmap && !placeSuggestDisabled(),
  center: () => {
    const c = areaCenter()
    return { lat: c.lat, lng: c.lon }
  },
  label: (field) => (waiting?.field === field ? waiting.name : field === 'origin' ? (picked ? originLabel : '') : (dest?.name ?? '')),
  waiting: () => waiting?.field ?? null,
  onFocus: (field) => {
    loadStationPlaces()
    // 別の欄に移った：前の欄の目印と案内を残さない
    if (waiting && waiting.field !== field) cancelWaiting()
  },
  // 手元のデータの候補（乗り場・降り場、バス停、駅）：選んだらすぐ決まる
  onSelect: (field, place) => {
    if (field === 'origin') setOrigin(place.lat, place.lon, place.name)
    else setDest(place.lat, place.lon, place.name)
    // 選んだ場所の周囲まで寄せる。出発地と目的地がそろって経路が出たら、検索のあとで経路全体に寄せ直す（runSearch）
    focusPlace(place)
  },
  // Google の候補：場所は決めない（spot は位置を持たない）。地図を寄せて、地図を押すのを待つ
  onGoogleSpot: waitForTap,
  onClear: clearPlace,
})

/** 乗り継ぎに使った路線バス等の出典（CC BY の表示義務） */
/**
 * 乗りつぎ検索に使った時刻表の出典。CC BY の表示に加え、ODPT のデータを使ったときは
 * 開発者ガイドライン 3.1 の3点（センター提供のデータであること・正確性の保証が無いこと・
 * 事業者に直接問い合わせないこと）を書く。
 */
function fixedSourcesHtml(): string {
  const ok = feedStatus.filter((st) => st.state === 'ok')
  if (ok.length === 0) return ''
  const sites = [
    ok.some((st) => !isOdpt(st.feed)) ? `<a href="${REPO_TOP_URL}" target="_blank" rel="noopener">GTFS データリポジトリ</a>` : '',
    ok.some((st) => isOdpt(st.feed)) ? `<a href="${ODPT_TOP_URL}" target="_blank" rel="noopener">公共交通オープンデータセンター</a>` : '',
  ].filter(Boolean)
  const odptNote = ok.some((st) => isOdpt(st.feed))
    ? `<p>公共交通オープンデータセンターのデータは、交通事業者が提供したものを元にしていますが、正確・完全とは限りません。このページの表示内容について、交通事業者へ直接のお問い合わせはしないでください（お問い合わせは<a href="${CONTACT_URL}" target="_blank" rel="noopener">このページの作成元</a>へ）。</p>`
    : ''
  return `<p>乗りつぎ検索の時刻表：${ok
    .map(
      (st) =>
        `${esc(st.feed.provider)}「${esc(st.feed.label)}」${st.feed.license ? `（<a href="${esc(st.feed.licenseUrl ?? '#')}" target="_blank" rel="noopener">${esc(st.feed.license)}</a>）` : ''}`,
    )
    .join('、')}／ ${sites.join('・')}から取得。時刻は変わることがあります。</p>${odptNote}`
}

/** 駅の位置と線路の形の出典（国土数値情報の利用規約：出典と、加工したことを記載する） */
function stationSourceHtml(): string {
  const s = STATIONS_SOURCE
  return `<p>駅の位置と線路の形：「${esc(s.name)}」（<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.provider)} 国土数値情報ダウンロードサイト</a>、<a href="${esc(s.licenseUrl)}" target="_blank" rel="noopener">${esc(s.license)}</a>）を加工して作成（駅名と位置、新幹線を除く線路の形を粗くしたものだけを抜き出したもの）。</p>`
}

function renderPanel(): void {
  // 描き直すと入力欄ごと作り直す。キーボードで打っている途中だったら、ここで打ち切る（待っていた調べ直しはしない）。
  // 作り直しで欄が消えるときにも focusout が起きるので、先に打ち切っておかないと、描き直しの最中に調べ直しが始まる
  if (typing) {
    window.clearTimeout(typing.timer)
    typing = null
  }
  const s = data.source
  const b = area.booking
  const windows = windowsText(area)
  const closedNote = area.closedDates.length > 0 ? '（年末年始などお休みの日があります）' : ''

  const phone = b?.phone ?? data.view.agencyPhone
  // 一部の便だけ違う締切（朝の便は前日まで等）は、代表ルールの下に補足として出す
  const extraNotes = area.otherBookings
    .map((x) => (x.message ? `<p class="check-small">※ ${esc(x.message)}</p>` : ''))
    .join('')
  const bookingLines = [
    b?.message ? `<p>${esc(b.message)}</p>` : '',
    `<p class="check-big">${esc(bookingText(area))}</p>`,
    extraNotes,
    // 見本の番号（0000-00-0000）は、押しても電話がかからないよう、リンクにせず文字だけ
    phone
      ? isSamplePhone(phone)
        ? `<p class="check-big">予約のお電話：<b>${esc(phone)}</b></p>`
        : `<a class="check-call" href="tel:${esc(phone.replace(/[^\d+-]/g, ''))}">📞 電話で予約する<span>${esc(phone)}</span></a>`
      : '',
    httpUrl(b?.bookingUrl) ? `<p><a href="${esc(httpUrl(b?.bookingUrl))}" target="_blank" rel="noopener">インターネットで予約する</a></p>` : '',
    httpUrl(b?.infoUrl) ? `<p><a href="${esc(httpUrl(b?.infoUrl))}" target="_blank" rel="noopener">くわしい案内を見る</a></p>` : '',
  ].join('')

  // チラシは同梱データ（瑞穂町）・#preview・実例（#shirataka）の3通り。リンクのデータ（#d=）と、選んだ zip（#open）では出さない
  const flyerLink = data.shared || data.opened
    ? ''
    : `<p class="check-small"><a href="flyer.html${data.example ? EXAMPLE_HASH : location.hash === '#preview' ? '#preview' : ''}" target="_blank" rel="noopener">🖨 このご案内をチラシ（A4）にして印刷する</a></p>`
  const footer = data.example
    ? `<footer class="check-foot">
      <p>${EXAMPLE_TOWN}「白鷹町デマンドタクシーについて」と町内便のチラシ（2026-12-31 閲覧）から、このツールで作った見本データです。町の公式の案内ではありません。電話番号も見本です。最新の運行・予約方法は <a href="${EXAMPLE_INFO_URL}" target="_blank" rel="noopener">${EXAMPLE_INFO_LABEL}</a> でご確認ください。</p>
      <p>区域の形：「歴史的行政区域データセットβ版」（<a href="https://geoshape.ex.nii.ac.jp/city/" target="_blank" rel="noopener">人文学オープンデータ共同利用センター</a>、<a href="https://creativecommons.org/licenses/by-sa/4.0/deed.ja" target="_blank" rel="noopener">CC BY-SA 4.0</a>）を加工して作成（頂点を間引いたもの）。</p>
      ${fixedSourcesHtml()}
      ${stationSourceHtml()}
      ${contactLineHtml()}
      <p>${ENTRY_NOTICE_SHORT}</p>
    </footer>`
    : data.opened
    ? `<footer class="check-foot">
      <p>選んだファイルのデータを表示しています。公式の案内ではありません。ファイルは、この端末の中だけで読んでいます（どこにも送っていません。保存もしていません）。</p>
      ${fixedSourcesHtml()}
      ${stationSourceHtml()}
      ${contactLineHtml()}
      <p>${ENTRY_NOTICE_SHORT}</p>
    </footer>`
    : data.shared
    ? `<footer class="check-foot">
      ${fixedSourcesHtml()}
      ${stationSourceHtml()}
      ${contactLineHtml()}
      <p>${ENTRY_NOTICE_SHORT}</p>
    </footer>`
    : s
    ? `<footer class="check-foot">
      <p>このページは公式の案内ではありません。最新の運行・予約方法は ${esc(s.provider)} の案内でご確認ください。</p>
      <p>データ出典：${esc(s.provider)}「${esc(s.serviceName)}」（<a href="${esc(s.datasetUrl)}" target="_blank" rel="noopener">公共交通オープンデータセンター</a>、<a href="${esc(s.licenseUrl)}" target="_blank" rel="noopener">${esc(s.license)}</a>）／ ${esc(s.fetchedOn)} 取得</p>
      ${fixedSourcesHtml()}
      ${stationSourceHtml()}
      ${contactLineHtml()}
      <p>${ENTRY_NOTICE_SHORT}</p>
    </footer>`
    : `<footer class="check-foot">
      <p>これは作成画面で入力中のデータのプレビューです。保存も公開もされていません。内容を直すときは、上の「作成画面に戻る」を押してください。</p>
      ${fixedSourcesHtml()}
      ${stationSourceHtml()}
      ${contactLineHtml()}
      <p>${ENTRY_NOTICE_SHORT}</p>
    </footer>`

  // エリア（路線）が複数あるときは、色分けの凡例を兼ねたチップで切り替えられるようにする
  const areaChips =
    data.view.areas.length > 1
      ? `<div class="check-areas">${data.view.areas
          .map(
            (x, i) =>
              `<button type="button" class="check-area-chip ${x === area ? 'active' : ''}" data-area="${i}" ${x === area ? `style="border-color:${areaColor(i)}"` : ''}><span class="area-dot" style="background:${areaColor(i)}"></span>${esc(x.name || `エリア${i + 1}`)}</button>`,
          )
          .join('')}<button type="button" class="check-area-chip" data-area-fit-all>全体を見る</button></div>`
      : ''

  // いま予約できるかの目安（この端末の時計で判定）
  const now = new Date()
  const ns = bookingNow(area, now)
  const nowCard = `<section class="check-card">
    <h2>いま予約できる？</h2>
    <p class="check-big ${ns.cls === 'ok' ? 'check-yes' : ns.cls === 'warn' ? 'check-no' : ''}"><b>${esc(ns.title)}</b></p>
    ${ns.detail ? `<p>${esc(ns.detail)}</p>` : ''}
    <p class="check-small">${now.getHours()}:${String(now.getMinutes()).padStart(2, '0')} 時点の目安です。確かなことは電話でご確認ください。</p>
  </section>`

  // お知らせ（広報）。新しいものから最大2件
  const noticeBands = (data.notices ?? [])
    .slice(0, 2)
    .map(
      (n) =>
        `<div class="check-notice">🔔 <b>${esc(n.date.slice(5).replace('-', '/'))}</b> ${esc(n.text)}</div>`,
    )
    .join('')

  panelBody.innerHTML = `
    ${
      data.shared
        ? `<div class="check-preview-band">このページは、リンクに入っているデータを表示しています${data.shared.by ? `（作成：${esc(data.shared.by)}）` : ''}。くわしくは作成元にお問い合わせください</div>`
        : data.opened
          ? `<div class="check-preview-band check-opened-band"><span>選んだファイルのデータを表示しています${data.view.agencyName ? `（${esc(data.view.agencyName)}）` : ''}。公式の案内ではありません</span><button type="button" class="band-btn" data-act="open-again">別のファイルを選ぶ</button></div>`
          : data.example
          ? `<div class="check-preview-band check-sample-band">${EXAMPLE_NOTICE}。<a href="${EXAMPLE_INFO_URL}" target="_blank" rel="noopener">${EXAMPLE_INFO_LABEL}を見る</a></div>`
          : s
            ? ''
            : '<div class="check-preview-band">プレビュー — 作成中のデータを表示しています</div>'
    }
    ${noticeBands}
    ${areaChips}
    ${nowCard}
    ${pickedCard()}
    ${searchCard()}
    <section class="check-card">
      <h2>いつ走っている？</h2>
      <p class="check-big"><b>${esc(daysText(area.days))}</b>の <b>${esc(windows)}</b> ${closedNote}</p>
    </section>
    <section class="check-card">
      <h2>予約のしかた</h2>
      ${bookingLines}
    </section>
    ${flyerLink}
    ${footer}
  `
}

function onSearchAction(btn: HTMLElement): void {
  switch (btn.dataset.act) {
    case 'open-again':
      // 「別のファイルを選ぶ」：読み込み直して、ファイルを選ぶ画面に戻る（選んだファイルは保存していないので、何も残らない）
      location.reload()
      break
    case 'pick-dest': {
      pickMode = 'dest'
      renderPanel()
      const hint = document.getElementById('map-hint')
      if (hint) {
        hint.textContent = '地図の「行き先」を指で押してください'
        hint.removeAttribute('hidden')
      }
      if (window.matchMedia('(max-width: 899px)').matches) panel.scrollTo({ top: 0 })
      break
    }
    case 'to-dest': {
      // 「目的地を入れると、電車などを使った行き方を調べます。」：検索バーの目的地の欄に移る。
      // 検索バーはパネルのいちばん上にあるので、欄が見える位置まで送ってから入る
      // （スマホでは、欄に入ると検索バーが画面のいちばん上に重なる＝placeBar.ts）
      const field = document.getElementById('place-dest')
      if (!field) break
      panel.scrollTo({ top: 0 })
      field.focus({ preventScroll: true })
      break
    }
    case 'cancel-dest':
      // 検索バーで Google の候補を選んで待っていたら、その目印も消す
      if (waiting?.field === 'dest') endWaiting(false)
      pickMode = 'origin'
      document.getElementById('map-hint')?.setAttribute('hidden', '')
      renderPanel()
      placeBar.sync()
      break
    case 'quick-dest':
      // 検索バーで Google の候補を選んで目的地を待っていたら、やめる（目印と案内を残さない）
      if (waiting?.field === 'dest') endWaiting(false)
      dest = { lat: Number(btn.dataset.lat), lon: Number(btn.dataset.lon), name: btn.dataset.name ?? '行き先' }
      stationArrive = ''
      pickMode = 'origin'
      void runSearch()
      renderMap()
      // 検索バーの「目的地」の欄に、その名前を入れる
      placeBar.sync()
      break
    case 'clear-dest':
      clearPlace('dest')
      break
    case 'when-tomorrow': {
      const d = new Date()
      d.setDate(d.getDate() + 1)
      const p2 = (n: number): string => String(n).padStart(2, '0')
      when.date = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`
      when.time = '08:00'
      void runSearch()
      break
    }
  }
}

/** プレビュー（#preview）の、上の見出しとタブの名前。選んでいるエリアの名前で書く */
function setPreviewHeading(): void {
  if (data.shared || data.opened) return setSharedHeading()
  const name = area.name || '作成中のサービス'
  sub.textContent = `${data.view.agencyName ? data.view.agencyName + ' ' : ''}「${name}」のプレビュー`
  document.title = `うちから乗れる？ — ${name}（プレビュー）`
}

/** リンクのデータ（#d=）と、選んだ zip（#open）の、上の見出しとタブの名前。選んでいるエリアの名前で書く（textContent と title なので、HTML にはならない） */
function setSharedHeading(): void {
  const name = area.name || 'デマンド交通'
  sub.textContent = `${data.view.agencyName ? data.view.agencyName + ' ' : ''}「${name}」`
  document.title = `うちから乗れる？ — ${name}`
}

const OPEN_PICK_LABEL = 'データのファイル（zip）を選ぶ'
/** 読めなかったときに、理由に続けて出す文（どの zip を選べばよいか） */
const OPEN_PICK_HINT = 'このツールの「zip を出す」で保存したファイルを選んでください。'

/**
 * 入口 check.html#open：ファイルを選ぶ画面（ボタンだけ。地図は出さない）を出し、読める zip が選ばれるまで待つ。
 * 画面にファイルを落としても（ドラッグ）読む。読めないときは理由を出し、選び直せる。
 * ファイルは、この端末の中だけで読む（src/openZip.ts）。どこにも送らず、保存もしない
 */
function pickOpenedView(): Promise<FlexView> {
  const layout = document.querySelector<HTMLElement>('.check-layout')!
  layout.classList.add('check-open')
  sub.textContent = '作ってあるデータ（zip）を、住民ページで見る'
  document.title = 'うちから乗れる？ — データのファイル（zip）を選ぶ'
  panelBody.innerHTML = `<section class="check-card open-card">
      <button type="button" class="open-pick" id="open-pick">${OPEN_PICK_LABEL}</button>
      <input type="file" id="open-file" accept=".zip,application/zip,application/x-zip-compressed" hidden>
      <p class="open-error" id="open-error" role="alert" hidden></p>
      <p class="check-small">ファイルは、この端末の中だけで読みます。どこにも送りません。保存もしないので、読み込み直したら、もう一度選んでください。</p>
      <p class="check-small">この画面にファイルを落としても、読めます。</p>
    </section>`
  const btn = document.getElementById('open-pick') as HTMLButtonElement
  const input = document.getElementById('open-file') as HTMLInputElement
  const errorEl = document.getElementById('open-error')!
  return new Promise((resolve) => {
    let busy = false
    const take = async (file: File | null | undefined): Promise<void> => {
      if (!file || busy) return
      busy = true
      errorEl.hidden = true
      btn.disabled = true
      btn.textContent = '読み込んでいます…'
      const r = await readFlexZip(file)
      busy = false
      if ('view' in r) {
        window.removeEventListener('dragover', onDragOver)
        window.removeEventListener('drop', onDrop)
        layout.classList.remove('check-open')
        resolve(r.view)
        return
      }
      // 読めなかった：理由と、どのファイルを選べばよいかを出して、そのまま選び直せるようにする
      // （ファイルの名前は textContent で出すので、HTML にはならない）
      btn.disabled = false
      btn.textContent = OPEN_PICK_LABEL
      const name = file.name.length > 60 ? `${file.name.slice(0, 60)}…` : file.name
      errorEl.textContent = `「${name}」は読めませんでした。${OPEN_ZIP_ERROR_TEXT[r.error]}。${OPEN_PICK_HINT}`
      errorEl.hidden = false
      input.value = ''
    }
    // 落とされたファイルを、ブラウザが開いてしまわないように止めてから読む
    const onDragOver = (e: DragEvent): void => e.preventDefault()
    const onDrop = (e: DragEvent): void => {
      e.preventDefault()
      void take(e.dataTransfer?.files?.[0])
    }
    btn.addEventListener('click', () => input.click())
    input.addEventListener('change', () => void take(input.files?.[0]))
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('drop', onDrop)
  })
}

async function main(): Promise<void> {
  if (location.hash === OPEN_HASH) {
    // 利用者が選んだ zip（GTFS-Flex）。作成画面の「既存の Flex を読み込む」で「住民ページで見るだけにする」を選んだときは、
    // そこで読んだものが渡されている（src/openZip.ts の takeHandedView。1回だけ。読み込み直したら、ファイルを選ぶ画面になる）。
    // 渡されていなければ、読めるファイルが選ばれるまで、ここで待つ
    data = { view: normalizeView(takeHandedView() ?? (await pickOpenedView())), opened: true }
    area = data.view.areas[0]
    setSharedHeading()
  } else if (location.hash === '#preview') {
    // 作成画面からのプレビュー（src/preview.ts が localStorage に置いたデータ）
    const p = loadPreview()
    if (!p || p.view.areas.length === 0) {
      sub.textContent = 'プレビューのデータが見つかりません'
      panelBody.innerHTML = `<section class="check-card">
        <h2>プレビューのデータがありません</h2>
        <p class="check-big">作成画面の「住民ページで見る」ボタンから開いてください。</p>
      </section>`
      return
    }
    data = { view: normalizeView(p.view), notices: p.notices }
    area = data.view.areas[0]
    setPreviewHeading()
  } else if (isShareHash(location.hash)) {
    // リンクに入っているデータ。読めなければ（途中で切れている・形が違う・大きすぎる）、何も表示せず、その旨だけを出す
    const sv = await decodeShare(location.hash)
    let view: FlexView | null = null
    try {
      if (sv) view = normalizeView(readFlexFiles(buildFlexFiles(sv)))
    } catch {
      view = null
    }
    if (!sv || !view || view.areas.length === 0) {
      sub.textContent = SHARE_BROKEN_TEXT
      // 地図は出さないので、地図の上の案内（「乗りたい場所を押してください」）も消す
      document.getElementById('map-hint')?.setAttribute('hidden', '')
      panelBody.innerHTML = `<section class="check-card">
        <p class="check-big">${SHARE_BROKEN_TEXT}。</p>
      </section>`
      return
    }
    data = { view, notices: sv.notices, shared: { by: sv.feedPublisherName.trim() || sv.agency.name.trim() } }
    area = data.view.areas[0]
    setSharedHeading()
  } else if (openedAsExample()) {
    // 実例（白鷹町の見本データ）。作成画面の「使い方」の「実例：山形県白鷹町」と同じデータを、プレビューと同じ道筋（書き出し → 読み込み）で表示する
    data = { view: exampleView(), example: true }
    area = data.view.areas[0]
    sub.textContent = `${EXAMPLE_TOWN}「${EXAMPLE_SERVICE}」（見本です。町の公式の案内ではありません）`
    document.title = `うちから乗れる？ — ${EXAMPLE_SERVICE}（見本）`
  } else {
    const res = await fetch('./data/mizuho_town_mizuho_area.json')
    if (!res.ok) {
      sub.textContent = 'データを読み込めませんでした'
      return
    }
    data = (await res.json()) as DemoData
    data.view = normalizeView(data.view)
    area = data.view.areas[0]
    sub.textContent = `${data.source!.municipality}「${data.source!.serviceName}」`
    document.title = `うちから乗れる？ — ${data.source!.serviceName}`
  }
  pickDefaultWhen()
  // 文面を先に出してから地図を起こす（Google の判定に1〜2秒かかるため）
  placeSlot.hidden = false
  renderPanel()
  await mountMap()
  // 名前だけでなく住所でも探せるのは、Google の候補を使えるとき（Google マップで表示しているとき）だけ
  placeBar.setPlaceholder(gmap ? '名前や住所で探す' : '駅や停留所の名前')
  renderMap()

  // 時刻表は先に組み始めておく（路線バスの読み込みに数秒かかるため）
  void ensureTimetable()

  // Google マップを開くリンクは、パソコンの幅とそれより狭い幅で形が違う（mapsDated）。幅の境目をまたいだら、リンクを作り直す
  window.matchMedia('(min-width: 900px)').addEventListener('change', () => renderPanel())

  // エリア切り替え・全体表示（エリアが複数あるときだけチップが出る）・乗り継ぎ検索の操作
  panel.addEventListener('click', (ev) => {
    const t = ev.target as HTMLElement
    if (t.closest('[data-area-fit-all]')) {
      fitAll()
      return
    }
    const act = t.closest<HTMLElement>('button[data-act]')
    if (act) {
      onSearchAction(act)
      return
    }
    const jr = t.closest<HTMLElement>('[data-jr-pick]')
    if (jr) {
      selectedJourney = Number(jr.dataset.jrPick)
      // 選んだ候補の中身を開いて描く（地図に描く候補と同じ）。上の候補が閉じると位置がずれるので、選んだ候補の頭が欄の外に出たら、見える所まで送る
      renderPanel()
      document.querySelector<HTMLElement>(`#check-body [data-jr-pick="${selectedJourney}"]`)?.scrollIntoView({ block: 'nearest' })
      renderMap()
      const j = journeys?.[selectedJourney]
      if (j) fitRoute(j)
      return
    }
    const btn = t.closest<HTMLElement>('[data-area]')
    if (!btn) return
    area = data.view.areas[Number(btn.dataset.area)]
    // プレビューの見出しとタブ名は、選んでいるエリアの名前に合わせる（同梱データと実例の見出しは変えない）
    if (!data.source && !data.example) setPreviewHeading()
    renderMap()
    renderPanel()
    fitArea()
    void ensureTimetable().then(() => (dest ? runSearch() : renderPanel()))
  })
  panel.addEventListener('change', (ev) => {
    const el = ev.target as HTMLInputElement | HTMLSelectElement
    switch (el.dataset.act) {
      case 'when-date':
      case 'when-time':
        // キーボードで打っている途中は調べ直さない（打ち終わってから finishTyping が1回だけ調べる）
        if (typing?.el === el) typing.changed = true
        else applyWhen(el as HTMLInputElement)
        break
      case 'station-arrive':
        // 駅に着く時刻（利用者が入れたもの）。調べ直しはせず、入力欄も作り直さず、駅から先の行だけ書き替える。
        // 画面を送るのは、キーボードで打っているあいだは待ち、打ち終わってから（選んで入れたときは、すぐ）
        stationArrive = el.value
        refreshStationRow()
        if (typing?.el === el) typing.changed = true
        else showStationRow()
        break
    }
  })

  // 日にち・時刻をキーボードで打っているあいだ（TYPING_IDLE_MS の説明を参照）
  panel.addEventListener('keydown', (ev) => {
    const el = ev.target as HTMLInputElement
    const act = el.dataset?.act
    if (act !== 'when-date' && act !== 'when-time' && act !== 'station-arrive') return
    if (ev.key === 'Enter') {
      finishTyping()
      return
    }
    if (typing && typing.el !== el) finishTyping()
    if (typing) window.clearTimeout(typing.timer)
    const timer = window.setTimeout(() => {
      // 日にち・出発したい時刻の欄が空（消して打ち直している途中）なら、まだ確定しない。
      // 続きを打つか、欄を離れるか、Enter を押したときに確定する
      if (typing?.el === el && el.value === '' && act !== 'station-arrive') return
      finishTyping()
    }, TYPING_IDLE_MS)
    typing = { el, timer, changed: typing?.changed ?? false }
  })
  panel.addEventListener('focusout', (ev) => {
    if (typing && ev.target === typing.el) finishTyping()
  })

  // CSS の適用が一瞬遅れて、この時点でも地図のコンテナが 0px のことがある
  // （そのまま fitBounds すると最大ズームに飛ぶ）。サイズが付いてから一度だけ全体に寄せる
  const mapEl = document.getElementById('map')!
  let fitted = false
  const tryFit = (): void => {
    if (lmap) lmap.invalidateSize()
    if (!fitted && mapEl.clientHeight > 0) {
      fitted = true
      // エリアが複数あれば、まず全体（色分け）を見せる
      if (data.view.areas.length > 1) fitAll()
      else fitArea()
    }
  }
  new ResizeObserver(tryFit).observe(mapEl)
  tryFit()
}

function ptsOf(a: ViewArea): [number, number][] {
  const pts: [number, number][] = [...a.board.stops, ...a.alight.stops].map((st) => [st.lat, st.lon])
  for (const z of [...a.board.zones, ...a.alight.zones])
    for (const ring of z.rings) for (const [lng, lat] of ring) pts.push([lat, lng])
  return pts
}

/** [緯度, 経度] の列が全部入るように寄せる（両エンジン対応） */
function fitPts(pts: [number, number][], topPad?: number): void {
  if (pts.length === 0) return
  if (gmap) {
    const g = gapi()
    if (pts.length === 1) {
      gmap.setCenter({ lat: pts[0][0], lng: pts[0][1] })
      gmap.setZoom(14)
      return
    }
    const b = new g.maps.LatLngBounds()
    for (const [lat, lng] of pts) b.extend({ lat, lng })
    gmap.fitBounds(b, topPad === undefined ? FIT_PAD : { top: topPad, right: FIT_PAD, bottom: FIT_PAD, left: FIT_PAD })
  } else if (lmap) {
    if (pts.length < 2) lmap.setView(pts[0] as L.LatLngExpression, 14, { animate: false })
    else if (topPad === undefined) lmap.fitBounds(L.latLngBounds(pts as L.LatLngExpression[]), { padding: [FIT_PAD, FIT_PAD], animate: false })
    else
      lmap.fitBounds(L.latLngBounds(pts as L.LatLngExpression[]), {
        paddingTopLeft: [FIT_PAD, topPad],
        paddingBottomRight: [FIT_PAD, FIT_PAD],
        animate: false,
      })
  }
}

/** 地図を寄せるときの余白（px）。エリア全体に寄せるとき（fitArea・fitAll）は上下左右ともこの大きさ */
const FIT_PAD = 20
/** Google マップの印（番号つきの丸・行き先の丸）が、点から上に出る大きさ（半径 12〜13.25px）＋すき間 */
const MARK_UP_GOOGLE = 20
/** 地理院地図の印が、点から上に出る大きさ。丸の上に「乗りたい場所」「行き先」の札が付く（札の上端まで 47px）＋すき間 */
const MARK_UP_LEAFLET = 53

/**
 * 経路に寄せる。上の余白だけ、地図の上に重なっている凡例と注意書きの下に、いちばん上の印がまるごと収まる大きさにする
 * （上下左右とも 20px だと、行き先の印が注意書きの下に隠れた）。
 * 注意書きは道路の形が届いたあとに出るので、寄せる時点で出ていなくても、出る前提で場所を取る
 * （＝ Google マップで表示していて、デマンド交通の区間があるとき。地理院地図では注意書きは出ない）。
 * 道路の形が届いたときは寄せ直さない（見ている人が動かした地図を動かさないため）
 */
function fitRoute(j: { legs: Leg[] }, also: { lat: number; lon: number }[] = []): void {
  const withNote = !!gmap && j.legs.some((leg) => roadModeOf(leg) === 'DRIVING')
  const pts = [...j.legs.flatMap(legPts), ...also.map((p): [number, number] => [p.lat, p.lon])]
  fitPts(pts, mapOverlayBottom(withNote) + (gmap ? MARK_UP_GOOGLE : MARK_UP_LEAFLET))
}

/**
 * 地図の上に重なっている凡例（と注意書き）の下端が、地図の上端から何 px か。
 * 幅で行数が変わる（注意書きはスマホで2行、パソコンで1行）ので、その場で測る。隠れている要素は、測るあいだだけ出す
 */
function mapOverlayBottom(withNote: boolean): number {
  const wrap = document.querySelector<HTMLElement>('.check-map-wrap')
  if (!wrap) return 0
  const top = wrap.getBoundingClientRect().top
  let bottom = 0
  for (const id of withNote ? ['map-legend', 'map-road-note'] : ['map-legend']) {
    const el = document.getElementById(id)
    if (!el) continue
    const hidden = el.hasAttribute('hidden')
    if (hidden) el.removeAttribute('hidden')
    bottom = Math.max(bottom, el.getBoundingClientRect().bottom - top)
    if (hidden) el.setAttribute('hidden', '')
  }
  return bottom
}

/**
 * 検索バーの候補から選んだ場所の、周囲が分かる大きさまで地図を寄せる（地図を押して選んだときは寄せない）。
 * 上の余白は、経路に寄せるとき（fitRoute）と同じ考え方：凡例（と、出ていれば注意書き）の下に、場所の印がまるごと収まる大きさ
 */
function focusPlace(p: PickedPlace): void {
  const frame = placeFrame()
  if (!frame) return
  const v = placeView(p, frame.width, frame.height, frame.pad)
  if (gmap) {
    gmap.setZoom(v.zoom)
    gmap.setCenter({ lat: v.lat, lng: v.lon })
  } else if (lmap) lmap.setView([v.lat, v.lon], v.zoom, { animate: false })
}

/** 候補の場所に寄せるときの、地図の大きさと余白。地図がまだ無い・大きさが無いときは null */
function placeFrame(): { width: number; height: number; pad: { top: number; right: number; bottom: number; left: number } } | null {
  const el = document.getElementById('map')!
  if ((!gmap && !lmap) || el.clientWidth === 0 || el.clientHeight === 0) return null
  const noteShown = !(document.getElementById('map-road-note')?.hasAttribute('hidden') ?? true)
  const top = mapOverlayBottom(noteShown) + (gmap ? MARK_UP_GOOGLE : MARK_UP_LEAFLET)
  return { width: el.clientWidth, height: el.clientHeight, pad: { top, right: FIT_PAD, bottom: FIT_PAD, left: FIT_PAD } }
}

/**
 * 検索バーで選んだ Google の候補の場所まで、Google の地図を寄せ、目印を置く（寄せ方は focusPlace と同じ）。
 * 位置は placeSuggest.ts の中にだけあり、ここでは読めない。Google の候補は Google の地図のときだけ出るので、地理院地図の分は無い
 */
function showSpot(spot: GoogleSpot): SpotMark | null {
  const frame = placeFrame()
  if (!gmap || !frame) return null
  return showSpotOnMap(gmap, spot, frame)
}

/** 見ているエリアの乗り場と区域の全体が入るように寄せる */
function fitArea(): void {
  fitPts(ptsOf(area))
}

/** 全エリアが入るように寄せる（「全体を見る」） */
function fitAll(): void {
  const pts = data.view.areas.flatMap(ptsOf)
  if (pts.length >= 2) fitPts(pts)
  else fitArea()
}

void main()

// 開いたまま、# の後ろだけが別のリンク（#d=…）に変わったとき（アドレスの欄に貼ったときなど）は、読み込み直して、そのデータを表示する。
// ファイルを選ぶ入口（#open）に変わったときも同じ
window.addEventListener('hashchange', () => {
  if (isShareHash(location.hash) || location.hash === OPEN_HASH) location.reload()
})
