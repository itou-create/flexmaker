// 利用者が選んだ zip（GTFS-Flex）を、この端末の中だけで読む。ファイルは、どこにも送らない。保存もしない。
// 使うのは2か所：
//   - 作成画面の「既存の Flex を読み込む」（src/ui/importFlex.ts）：広げたファイルを、入力に戻す（src/gtfs/flexImport.ts）
//   - 住民ページの入口 check.html#open（src/check.ts）：表示用の形（FlexView）にして、見るだけ
// 読むのは、作成画面の出力を読むのと同じ zipReader と flexReader。
//
// ■ zip は誰が作ったものか分からないので、リンクのデータ（#d=。src/shareLink.ts）と同じく、中身を信用しない
//   - 大きさの上限：zip は 20MB まで。広げた中身は、読むファイル（NEEDED）の合計で 30MB まで。超えたら、そこでやめる
//   - 広げるのは、表示に使うファイル（NEEDED）だけ。ほかのファイルには触らない
//   - 読んだあとに、形を調べて写し取る（cleanView）：緯度経度は範囲の中の数か、時刻・日付は決まった形か、など。
//     合わないものは落とす。知らない項目は写さない。リンク先（URL）は http・https で始まるものだけを残す
//   - 名前・説明・電話番号などの文字は、長さを切るだけで、中身は変えない。**画面に出すところで必ずエスケープすること**（check.ts）
//   - 路線バスだけの GTFS（時間帯で乗り降りする便が1つも無い）は、「デマンド交通のデータが入っていません」にする
//
// import に .ts を付けているのは、Node からもそのまま読めるようにするため（flexReader.ts と同じ）。

import { readFlexFiles, type FlexView, type ViewArea, type ViewBooking, type ViewPlaces, type ViewStop, type ViewZone } from './gtfs/flexReader.ts'
import { inflateRawUpTo, zipEntries, zipEntryRaw, type ZipEntry } from './gtfs/zipReader.ts'

/** 入口（check.html#open） */
export const OPEN_HASH = '#open'

/** zip の大きさの上限（バイト） */
export const MAX_ZIP_BYTES = 20 * 1024 * 1024
/** 広げた中身の上限（読むファイルの合計。バイト） */
export const MAX_EXPANDED_BYTES = 30 * 1024 * 1024

/** 広げて読むファイル（flexReader が使うもの）。ほかは読まない */
const NEEDED = [
  'agency.txt',
  'feed_info.txt',
  'stops.txt',
  'location_groups.txt',
  'location_group_stops.txt',
  'locations.geojson',
  'booking_rules.txt',
  'calendar.txt',
  'calendar_dates.txt',
  'routes.txt',
  'trips.txt',
  'stop_times.txt',
]

/** 数の上限（超えたら「大きすぎます」）。地図に描けなくなるのを防ぐ */
const MAX_AREAS = 200
const MAX_STOPS = 50_000
const MAX_ZONE_POINTS = 300_000

/** 読めなかった理由 */
export type OpenZipError = 'not-zip' | 'no-flex' | 'too-big' | 'broken'

/** 読めなかった理由を、画面に出す言葉で */
export const OPEN_ZIP_ERROR_TEXT: Record<OpenZipError, string> = {
  'not-zip': 'zip ではありません',
  'no-flex': 'デマンド交通のデータ（GTFS-Flex）が入っていません',
  'too-big': 'ファイルが大きすぎます',
  broken: 'zip の中身を読めませんでした（こわれているか、このアプリでは開けない形です）',
}

export type OpenZipResult = { view: FlexView } | { error: OpenZipError }

/** 作成画面に読み込むときの結果：表示用の形のほかに、広げたファイルと、zip に入っていたファイルの名前の全部 */
export type OpenZipFiles = { view: FlexView; files: Record<string, string>; names: string[] } | { error: OpenZipError }

/** 理由つきで、読むのをやめる */
class Stop extends Error {
  why: OpenZipError
  constructor(why: OpenZipError) {
    super(why)
    this.why = why
  }
}

/**
 * 選ばれたファイルを読む。読めたら表示用の形、読めなければ理由。例外は出さない。
 */
export async function readFlexZip(file: Blob): Promise<OpenZipResult> {
  const r = await readFlexZipFiles(file)
  return 'error' in r ? r : { view: r.view }
}

/**
 * 選ばれたファイルを読む（作成画面に読み込むとき用）。読めたら、表示用の形と、広げたファイル（読む12ファイルだけ）と、
 * zip に入っていたファイルの名前の全部。読めなければ理由。例外は出さない。
 * 大きさの上限、デマンド交通のデータかどうかの見方は、readFlexZip と同じ（同じ道を通る）
 */
export async function readFlexZipFiles(file: Blob): Promise<OpenZipFiles> {
  try {
    if (file.size > MAX_ZIP_BYTES) return { error: 'too-big' }
    const buf = await file.arrayBuffer()
    let entries: ZipEntry[]
    try {
      entries = zipEntries(buf)
    } catch {
      return { error: 'not-zip' }
    }
    const files = await readNeeded(entries, buf)
    const view = cleanView(readFlexFiles(files))
    if (view.areas.length === 0) return { error: 'no-flex' }
    // 名前は、ほかのファイルが入っているかを知らせるためだけに使う（中身は広げない）。数と長さを切る
    const names = entries
      .filter((e) => !e.name.endsWith('/'))
      .slice(0, 2000)
      .map((e) => e.name.slice(0, 200))
    return { view, files, names }
  } catch (e) {
    return { error: e instanceof Stop ? e.why : 'broken' }
  }
}

// ── 作成画面で「住民ページで見るだけにする」を選んだとき：読んだ表示用の形を、住民ページ（check.html#open）に渡す ──
// このタブの sessionStorage に置き、住民ページが受け取ったらすぐ消す（どこにも送らない。タブを閉じても消える）。
// 受け取る側でも、もう一度 cleanView を通す（置いてあるものを信用しない）。

const HANDOVER_KEY = 'flexmaker:openView'

/** 表示用の形を、住民ページに渡すために置く。置けなかったら false（住民ページは、ファイルを選ぶ画面になる） */
export function handOverView(view: FlexView): boolean {
  try {
    sessionStorage.setItem(HANDOVER_KEY, JSON.stringify(view))
    return true
  } catch {
    return false
  }
}

/** 置いてある表示用の形を受け取って、消す。無い・読めない・エリアが無いときは null */
export function takeHandedView(): FlexView | null {
  try {
    const raw = sessionStorage.getItem(HANDOVER_KEY)
    if (raw === null) return null
    sessionStorage.removeItem(HANDOVER_KEY)
    const view = cleanView(JSON.parse(raw))
    return view.areas.length > 0 ? view : null
  } catch {
    return null
  }
}

/** 読むファイルだけを広げて、{ ファイル名: 中身 } にする。上限を超えたら、そこでやめる */
async function readNeeded(entries: ZipEntry[], buf: ArrayBuffer): Promise<Record<string, string>> {
  // フォルダに入っていてもよい（foo/stops.txt）。同じ名前がいくつもあるときは、いちばん浅い所の、先にあるものを読む
  const depth = (e: ZipEntry): number => e.name.split('/').length
  const pick = new Map<string, ZipEntry>()
  for (const e of entries) {
    if (e.name.endsWith('/')) continue
    const base = e.name.split('/').pop()!
    if (!NEEDED.includes(base)) continue
    const cur = pick.get(base)
    if (!cur || depth(e) < depth(cur)) pick.set(base, e)
  }

  // 時間帯で乗り降りする便（デマンド交通）があるかを、先に見る：stop_times.txt の見出しに、時間帯の列があるか。
  // 無ければ、路線バスだけの GTFS か、GTFS でない zip。大きな時刻表を全部広げる前に、ここでやめる
  const st = pick.get('stop_times.txt')
  if (!st) throw new Stop('no-flex')
  const head = decode((await expand(st, buf, 64 * 1024)).bytes).split(/\r?\n/)[0]
  const cols = head.split(',').map((c) => c.trim().replace(/^"|"$/g, ''))
  if (!cols.includes('start_pickup_drop_off_window') || !cols.includes('end_pickup_drop_off_window')) throw new Stop('no-flex')

  // zip に書いてある大きさの合計で、先に見る（書いてある大きさは当てにならないので、広げながらも数える）
  let declared = 0
  for (const e of pick.values()) declared += e.uncompressedSize
  if (declared > MAX_EXPANDED_BYTES) throw new Stop('too-big')

  const out: Record<string, string> = {}
  let left = MAX_EXPANDED_BYTES
  for (const [base, e] of pick) {
    const { bytes, more } = await expand(e, buf, left)
    if (more) throw new Stop('too-big')
    left -= bytes.byteLength
    out[base] = decode(bytes)
  }
  return out
}

/** 1つのファイルを、limit バイトまで広げる。more は、limit を超えたか */
async function expand(e: ZipEntry, buf: ArrayBuffer, limit: number): Promise<{ bytes: Uint8Array; more: boolean }> {
  const raw = zipEntryRaw(e, buf)
  if (e.method === 8) return inflateRawUpTo(raw, limit)
  if (e.method !== 0) throw new Stop('broken')
  return raw.byteLength > limit ? { bytes: raw.subarray(0, limit), more: true } : { bytes: raw, more: false }
}

/** UTF-8 の文字にする。先頭の BOM は落とす */
function decode(bytes: Uint8Array): string {
  return new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '')
}

// ── 形を調べて、写し取る ──

function text(v: unknown, max = 200): string {
  return typeof v === 'string' ? v.slice(0, max) : ''
}
function optText(v: unknown, max: number): string | undefined {
  return typeof v === 'string' && v !== '' ? v.slice(0, max) : undefined
}
function inRange(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max
}
/** 「何日前まで」「何分前まで」の数（0 以上。小数は切り捨てる） */
function count(v: unknown, max: number): number | undefined {
  return inRange(v, 0, max) ? Math.floor(v) : undefined
}
/** 時刻（H:MM・HH:MM。24時を過ぎる書き方もある） */
function hm(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  const m = /^(\d{1,2}):(\d{2})$/.exec(v)
  return m && Number(m[1]) <= 47 && Number(m[2]) <= 59 ? v : undefined
}
/** 日付（年月日8桁） */
function ymd(v: unknown): string | undefined {
  return typeof v === 'string' && /^\d{8}$/.test(v) ? v : undefined
}
/** リンク先。http・https で始まるものだけを残す */
function httpUrl(v: unknown): string | undefined {
  if (typeof v !== 'string' || v.length > 2000 || !/^https?:\/\//i.test(v)) return undefined
  try {
    const p = new URL(v).protocol
    return p === 'http:' || p === 'https:' ? v : undefined
  } catch {
    return undefined
  }
}
function list(v: unknown): unknown[] {
  return Array.isArray(v) ? v : []
}
type Obj = Record<string, unknown>
function obj(v: unknown): Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : {}
}

function cleanBooking(v: unknown): ViewBooking | undefined {
  const o = obj(v)
  if (o.type !== 0 && o.type !== 1 && o.type !== 2) return undefined
  return {
    type: o.type,
    durationMin: count(o.durationMin, 1_000_000),
    startDay: count(o.startDay, 1000),
    lastDay: count(o.lastDay, 1000),
    lastTime: hm(o.lastTime),
    message: optText(o.message, 2000),
    phone: optText(o.phone, 50),
    infoUrl: httpUrl(o.infoUrl),
    bookingUrl: httpUrl(o.bookingUrl),
  }
}

/** 数えながら写す（場所と、区域の頂点の数。上限を超えたら「大きすぎます」） */
interface Tally {
  stops: number
  points: number
}

function cleanPlaces(v: unknown, tally: Tally): ViewPlaces {
  const o = obj(v)
  const stops: ViewStop[] = []
  for (const x of list(o.stops)) {
    const s = obj(x)
    if (!inRange(s.lat, -90, 90) || !inRange(s.lon, -180, 180)) continue
    if (++tally.stops > MAX_STOPS) throw new Stop('too-big')
    stops.push({ id: text(s.id, 100), name: text(s.name), lat: s.lat, lon: s.lon })
  }
  const zones: ViewZone[] = []
  for (const x of list(o.zones)) {
    const z = obj(x)
    const rings: [number, number][][] = []
    for (const r of list(z.rings)) {
      // 環は [経度, 緯度] の列。1点でも形が違う環は、使わない
      const ring: [number, number][] = []
      let ok = true
      for (const p of list(r)) {
        const pair = list(p)
        if (!inRange(pair[0], -180, 180) || !inRange(pair[1], -90, 90)) {
          ok = false
          break
        }
        if (++tally.points > MAX_ZONE_POINTS) throw new Stop('too-big')
        ring.push([pair[0], pair[1]])
      }
      if (ok && ring.length >= 3) rings.push(ring)
    }
    if (rings.length > 0) zones.push({ id: text(z.id, 100), name: text(z.name), rings })
  }
  return { stops, zones }
}

function cleanArea(v: unknown, tally: Tally): ViewArea | null {
  const o = obj(v)
  const windows: ViewArea['windows'] = []
  for (const x of list(o.windows)) {
    const w = obj(x)
    const start = hm(w.start)
    const end = hm(w.end)
    if (start === undefined || end === undefined) continue
    windows.push({ start, end, booking: cleanBooking(w.booking) })
    if (windows.length >= 200) break
  }
  // 時間帯で乗り降りする便が無い路線（時刻表どおりに走る路線バスなど）は、デマンド交通のエリアにしない
  if (windows.length === 0) return null
  const board = cleanPlaces(o.board, tally)
  const alight = cleanPlaces(o.alight, tally)
  const flags = list(o.days)
  const range = obj(o.dateRange)
  const start = ymd(range.start)
  const end = ymd(range.end)
  const dates = (x: unknown): string[] =>
    list(x)
      .map(ymd)
      .filter((d): d is string => d !== undefined)
      .slice(0, 5000)
  return {
    routeId: text(o.routeId, 100),
    name: text(o.name),
    board,
    alight,
    windows,
    days: [0, 1, 2, 3, 4, 5, 6].map((i) => flags[i] === true) as ViewArea['days'],
    dateRange: start !== undefined && end !== undefined ? { start, end } : undefined,
    closedDates: dates(o.closedDates),
    extraDates: dates(o.extraDates),
    booking: cleanBooking(o.booking),
    otherBookings: list(o.otherBookings)
      .map(cleanBooking)
      .filter((b): b is ViewBooking => b !== undefined)
      .slice(0, 50),
  }
}

/** flexReader が読んだものを、形を調べて写し取る。乗り降りできる場所が1つも無いエリアは、入れない */
function cleanView(v: unknown): FlexView {
  const o = obj(v)
  const tally: Tally = { stops: 0, points: 0 }
  const areas: ViewArea[] = []
  for (const x of list(o.areas)) {
    const a = cleanArea(x, tally)
    if (!a) continue
    if ([a.board, a.alight].every((p) => p.stops.length === 0 && p.zones.length === 0)) continue
    areas.push(a)
    if (areas.length > MAX_AREAS) throw new Stop('too-big')
  }
  return {
    agencyName: text(o.agencyName),
    agencyUrl: httpUrl(o.agencyUrl),
    agencyPhone: optText(o.agencyPhone, 50),
    feedVersion: optText(o.feedVersion, 100),
    areas,
  }
}
