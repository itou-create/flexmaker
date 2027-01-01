// 作成画面の入力を、リンクの # の後ろに入れて持ち運ぶ（サーバを使わない共有）。
//   check.html#d=1.<文字>  … 住民ページで、その入力を表示する
//   index.html#d=1.<文字>  … 作成画面で、その入力を読み込んで、続きから直す
// <文字> は、入力（DemandService）の JSON を deflate-raw で圧縮し、base64url にしたもの。「1.」は形の版。
// # の後ろはサーバに送られない。短縮URLなど、外のサービスは使わない。
//
// ■ リンクは誰でも作れるので、中身を信用しない
//   - 読み込むときに、大きさ（圧縮前で 1MB まで）と形（下の read〜 が、項目を1つずつ調べて写し取る）を調べる。
//     知らない項目は写さない。1つでも形が違えば、全体を読まない（null を返す）
//   - リンク先（URL）は http・https で始まるものだけを残し、それ以外（javascript: など）は空にする
//   - 名前・説明・電話番号などの文字は、ここでは変えない。画面に出すところで必ずエスケープすること
//     （Leaflet の bindTooltip は、文字をそのまま HTML として扱うので、名前を渡すときはエスケープして渡す）
//   - 入力の項目を増やしたら（src/types.ts）、ここの read〜 にも足すこと（足さないと、その入力ではリンクを作れなくなる）
//
// ■ 作るときも、同じ調べ方を通す（開けないリンク・中身が変わるリンクを渡さない）
//   encodeShare は、リンクに入れる形を read〜 に通し、通らない入力（長すぎる名前、8桁でない日付、http で始まらないリンク先など）や、
//   読んだものが入れたものと違う入力では、リンクを作らず ShareError（理由つき）にする

import type { Agency, BookingRule, Calendar, DemandArea, DemandService, NoticeItem, OperationPattern, ServiceWindow, Stop, Zone } from './types.ts'

/** リンクの # の後ろの先頭 */
export const SHARE_PREFIX = '#d='
/** 形の版 */
const VERSION = '1'
/** 圧縮前の大きさの上限（バイト） */
const MAX_BYTES = 1024 * 1024
/** リンクの文字の上限（1MB を圧縮せずに base64 にしても、これより短い） */
const MAX_CHARS = 1_500_000

/** リンクが読めなかったときに出す文（住民ページ・作成画面で共通） */
export const SHARE_BROKEN_TEXT = 'リンクが途中で切れているか、読めない形です'

/** この場所（location.hash）が、データ入りのリンクか */
export function isShareHash(hash: string): boolean {
  return hash.startsWith(SHARE_PREFIX)
}

// ── 作る ──

/** 緯度経度を小数5桁（約1m）に丸める。リンクに入れるときだけ使う（zip の中身は変えない） */
function round5(n: number): number {
  return Math.round(n * 1e5) / 1e5
}

/** リンクに入れる形：入力の写しで、区域と場所の緯度経度だけ小数5桁に丸めたもの。元の入力は変えない */
function forLink(sv: DemandService): DemandService {
  const copy = JSON.parse(JSON.stringify(sv)) as DemandService
  for (const a of copy.areas) {
    if (a.zone) a.zone.polygon = a.zone.polygon.map(([lon, lat]) => [round5(lon), round5(lat)])
    for (const s of a.stops) {
      s.lat = round5(s.lat)
      s.lon = round5(s.lon)
    }
  }
  return copy
}

/** この入力ではリンクを作れない、というときの例外。message は、画面に出せる理由 */
export class ShareError extends Error {}

/**
 * 入力を、リンクの # の後ろに置く文字（「d=」の後ろ。例：1.xxxx）にする。
 * 読む側で通らない入力は ShareError。圧縮できないブラウザでは、ほかの例外
 */
export async function encodeShare(sv: DemandService): Promise<string> {
  // JSON にして戻したもの＝読む側が受け取るものと同じ形（undefined の項目は落ち、NaN は null になる）
  const data = JSON.parse(JSON.stringify(forLink(sv))) as DemandService
  for (const u of linkTargets(data)) if (u !== '' && url(u) === '') throw new ShareError('リンク先（URL）は、http:// か https:// で始めてください')
  if (!sameData(readService(data), data)) throw new ShareError('リンクに入れられない形の入力があります')
  const bytes = new TextEncoder().encode(JSON.stringify(data))
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new CompressionStream('deflate-raw'))
  const packed = new Uint8Array(await new Response(stream).arrayBuffer())
  return `${VERSION}.${toBase64Url(packed)}`
}

/** 入力の中のリンク先（URL の欄）を全部 */
function linkTargets(sv: DemandService): string[] {
  const out = [sv.agency.url, sv.feedPublisherUrl]
  for (const a of sv.areas) {
    for (const b of [a.bookingRule, ...a.windows.map((w) => w.booking)]) {
      if (b?.infoUrl !== undefined) out.push(b.infoUrl)
      if (b?.bookingUrl !== undefined) out.push(b.bookingUrl)
    }
  }
  return out
}

/** 2つが同じ中身か（項目の順は見ない） */
function sameData(a: unknown, b: unknown): boolean {
  const sorted = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(sorted)
      : typeof v === 'object' && v !== null
        ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted((v as Obj)[k])]))
        : v
  return JSON.stringify(sorted(a)) === JSON.stringify(sorted(b))
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

// ── 読む ──

/**
 * リンクの # の後ろ（location.hash）から、入力を取り出す。
 * 途中で切れている・形が違う・大きすぎる・このブラウザで展開できない、のどれでも null（例外は出さない）
 */
export async function decodeShare(hash: string): Promise<DemandService | null> {
  try {
    if (!isShareHash(hash) || hash.length > MAX_CHARS) return null
    const body = hash.slice(SHARE_PREFIX.length)
    const dot = body.indexOf('.')
    if (dot < 0 || body.slice(0, dot) !== VERSION) return null
    const packed = fromBase64Url(body.slice(dot + 1))
    if (!packed) return null
    const raw = await inflateLimited(packed, MAX_BYTES)
    if (!raw) return null
    const json: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw))
    return readService(json)
  } catch {
    return null
  }
}

function fromBase64Url(s: string): Uint8Array | null {
  if (s === '' || !/^[A-Za-z0-9_-]+$/.test(s) || s.length % 4 === 1) return null
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4))
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/** 展開する。展開したものが limit を超えたら、そこでやめて null（小さく圧縮した巨大なデータを開かない） */
async function inflateLimited(data: Uint8Array, limit: number): Promise<Uint8Array | null> {
  const reader = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > limit) {
      void reader.cancel().catch(() => {})
      return null
    }
    chunks.push(value)
  }
  const out = new Uint8Array(total)
  let at = 0
  for (const c of chunks) {
    out.set(c, at)
    at += c.byteLength
  }
  return out
}

// ── 形を調べて、写し取る（1つでも違えば bad() で全体をやめる）──

function bad(why = 'リンクに入れられない形の入力があります'): never {
  throw new ShareError(why)
}

type Obj = Record<string, unknown>

function obj(v: unknown): Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : bad()
}
function list(v: unknown, max: number): unknown[] {
  if (!Array.isArray(v)) bad()
  return v.length <= max ? v : bad('エリア・場所・時間帯などの数が多すぎます')
}
function text(v: unknown, max = 200): string {
  if (typeof v !== 'string') bad()
  return v.length <= max ? v : bad('名前や説明などの文字が長すぎるところがあります')
}
function num(v: unknown, min: number, max: number): number {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : bad()
}
/** 「何日前まで」「何分前まで」の数 */
function count(v: unknown, max: number): number {
  return Number.isInteger(v) && (v as number) >= 0 && (v as number) <= max ? (v as number) : bad('「何日前まで」「何分前まで」は、0 以上の整数で入れてください')
}
/** 時刻（H:MM・HH:MM・HH:MM:SS）。入力の途中では空のこともある */
function time(v: unknown): string {
  return typeof v === 'string' && (v === '' || /^\d{1,2}:\d{2}(:\d{2})?$/.test(v)) ? v : bad()
}
/** 日付（YYYYMMDD）。入力の途中では空のこともある */
function day(v: unknown): string {
  return typeof v === 'string' && (v === '' || /^\d{8}$/.test(v)) ? v : bad('日付は、年月日8桁の数字で入れてください')
}
/** リンク先。http・https で始まるものだけを残し、それ以外は空にする */
function url(v: unknown): string {
  const s = text(v, 2000)
  if (!/^https?:\/\//i.test(s)) return ''
  try {
    const p = new URL(s).protocol
    return p === 'http:' || p === 'https:' ? s : ''
  } catch {
    return ''
  }
}
/** 無くてもよい項目：あれば調べて入れる（無いものを「空」に変えない。zip の中身を変えないため） */
function opt<T extends object, K extends keyof T>(to: T, key: K, from: Obj, read: (v: unknown) => T[K]): void {
  const v = from[key as string]
  if (v !== undefined) to[key] = read(v)
}

const PATTERNS: OperationPattern[] = ['zone_to_point', 'point_to_zone', 'zone_only', 'checkpoint']

/**
 * 外から来た入力を、リンクを読むときと同じ調べ方で、項目を1つずつ調べて写し取る（知らない項目は写さない）。
 * 形や数が合わなければ ShareError。zip から入力に戻すとき（src/gtfs/flexImport.ts）の、最後の調べにも使う
 */
export function checkedService(v: unknown): DemandService {
  return readService(v)
}

function readService(v: unknown): DemandService {
  const o = obj(v)
  const areas = list(o.areas, 50).map(readArea)
  if (areas.length === 0) bad()
  const sv: DemandService = {
    agency: readAgency(o.agency),
    areas,
    feedPublisherName: text(o.feedPublisherName),
    feedPublisherUrl: url(o.feedPublisherUrl),
  }
  opt(sv, 'notices', o, (x) => list(x, 50).map(readNotice))
  return sv
}

function readAgency(v: unknown): Agency {
  const o = obj(v)
  const a: Agency = { id: text(o.id, 100), name: text(o.name), url: url(o.url) }
  opt(a, 'phone', o, (x) => text(x, 50))
  return a
}

function readNotice(v: unknown): NoticeItem {
  const o = obj(v)
  return { date: text(o.date, 20), text: text(o.text, 500) }
}

function readArea(v: unknown): DemandArea {
  const o = obj(v)
  const pattern = text(o.pattern, 20) as OperationPattern
  if (!PATTERNS.includes(pattern)) bad()
  const a: DemandArea = {
    routeId: text(o.routeId, 100),
    routeName: text(o.routeName),
    pattern,
    stops: list(o.stops, 2000).map(readStop),
    bookingRule: readBooking(o.bookingRule),
    calendar: readCalendar(o.calendar),
    windows: list(o.windows, 50).map(readWindow),
  }
  opt(a, 'zone', o, readZone)
  return a
}

function readZone(v: unknown): Zone {
  const o = obj(v)
  return {
    id: text(o.id, 100),
    name: text(o.name),
    polygon: list(o.polygon, 5000).map((p): [number, number] => {
      const pair = list(p, 2)
      if (pair.length !== 2) bad()
      return [num(pair[0], -180, 180), num(pair[1], -90, 90)]
    }),
  }
}

function readStop(v: unknown): Stop {
  const o = obj(v)
  return { id: text(o.id, 100), name: text(o.name), lat: num(o.lat, -90, 90), lon: num(o.lon, -180, 180) }
}

function readBooking(v: unknown): BookingRule {
  const o = obj(v)
  if (o.type !== 0 && o.type !== 1 && o.type !== 2) bad()
  const b: BookingRule = { id: text(o.id, 100), type: o.type }
  const minutes = (x: unknown): number => count(x, 1_000_000)
  const days = (x: unknown): number => count(x, 1000)
  opt(b, 'priorNoticeDurationMin', o, minutes)
  opt(b, 'priorNoticeDurationMax', o, minutes)
  opt(b, 'priorNoticeLastDay', o, days)
  opt(b, 'priorNoticeLastTime', o, time)
  opt(b, 'priorNoticeStartDay', o, days)
  opt(b, 'priorNoticeStartTime', o, time)
  opt(b, 'message', o, (x) => text(x, 2000))
  opt(b, 'phone', o, (x) => text(x, 50))
  opt(b, 'infoUrl', o, url)
  opt(b, 'bookingUrl', o, url)
  return b
}

function readWindow(v: unknown): ServiceWindow {
  const o = obj(v)
  const w: ServiceWindow = { start: time(o.start), end: time(o.end) }
  opt(w, 'booking', o, readBooking)
  return w
}

function readCalendar(v: unknown): Calendar {
  const o = obj(v)
  const flags = list(o.days, 7)
  if (flags.length !== 7 || flags.some((d) => typeof d !== 'boolean')) bad()
  const c: Calendar = {
    id: text(o.id, 100),
    days: flags as Calendar['days'],
    startDate: day(o.startDate),
    endDate: day(o.endDate),
  }
  const dates = (x: unknown): string[] => list(x, 1000).map(day)
  opt(c, 'closedDates', o, dates)
  opt(c, 'extraDates', o, dates)
  return c
}
