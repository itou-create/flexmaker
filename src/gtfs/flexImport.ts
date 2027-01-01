// GTFS-Flex のファイル群 → 作成画面の入力（DemandService）。flexWriter.ts の逆向き。
// 「既存の Flex を読み込む」で選んだ zip を、作成画面に入れて、続きから直せるようにする（画面は src/ui/importFlex.ts）。
//
// ■ 戻し方（flexWriter.ts の出し方と対にしてある。**flexWriter.ts の ID の付け方・出し方を変えたら、ここも合わせること**）
//   - 路線（route）1つ → エリア1つ。並びは routes.txt の順、時間帯（便）は trips.txt の順
//   - 運行形態は、便の stop_times の1行目（乗る側）と2行目（降りる側）が、区域（location_id）か
//     場所（location_group_id・stop_id）かで決める
//   - ID は、できるだけ元のまま残す（agency_id・route_id・stop_id）。区域の ID は、このツールが付けた「路線ID_」を外して戻す
//     （付けたままだと、出し直すたびに長くなる）。便・運行日・予約の決まり・場所の集まりの ID は、出すときに付け直される
//   - 予約の決まりは、「路線ID_b1」があればそれをエリア共通にして、ほかの ID の便を「この便だけ別の締切」にする。
//     無ければ、いちばん多くの便で使われているもの（同じ数なら、時間帯の長いほう）を共通にして、中身の違う便だけを別の締切にする
//   - このツールで出した zip は、読み込んで、何も直さずに出し直すと、全部のファイルの中身が元と同じになる（feed_version の日付のほかは）
//
// ■ 作成画面で扱えないものは、黙って捨てない（notes に、画面に出せる短い文で並べる）
//   - 1つの路線の中で、便によって運行日（曜日・期間）や乗り降りの場所が違うものは、1つにまとめると間違った案内になるので、
//     まとめずに、その路線ごと入れない（理由を notes に書く）
//   - 入れられる路線が1つも無ければ、service は null
//
// ■ zip は誰が作ったものか分からないので、中身を信用しない（src/openZip.ts・src/shareLink.ts と同じ方針）
//   - 大きさの上限と、読むファイルは、src/openZip.ts が決める（ここには、広げたあとの文字が渡ってくる）
//   - 数・長さの上限は、リンク（src/shareLink.ts）と同じ。超えるものは入れずに、notes に書く
//   - リンク先（URL）は http・https で始まるものだけを残す
//   - 最後に、リンクを読むときと同じ調べ方（shareLink.ts の checkedService）を通す。通らなければ、入れない
//   - 名前・説明などの文字は、長さを切るだけで、中身は変えない。**画面に出すところで必ずエスケープすること**
//
// import に .ts を付けているのは、Node からもそのまま読めるようにするため（flexReader.ts と同じ）。

import type { Agency, BookingRule, Calendar, DemandArea, DemandService, OperationPattern, ServiceWindow, Stop, Zone } from '../types.ts'
import { parseCsv } from './csv.ts'
import { checkedService } from '../shareLink.ts'

/** 作成画面に入りきらないもの1件 */
export interface ImportNote {
  /** 画面に出す短い文 */
  text: string
  /** 「くわしく」の中に出す行（ファイル名・項目名など）。無ければ出さない */
  details?: string[]
}

export interface FlexImport {
  /** 作成画面に入れる入力。入れられる路線が1つも無ければ null */
  service: DemandService | null
  /** 作成画面に入りきらないもの。無ければ空（そのまま全部入る） */
  notes: ImportNote[]
  /** zip の中の、デマンド交通の路線の数 */
  routes: number
  /** そのうち、作成画面に入る数 */
  loaded: number
}

// ── 上限（src/shareLink.ts の read〜 と同じ数）──
const MAX_AREAS = 50
const MAX_STOPS = 2000
const MAX_ZONE_POINTS = 5000
const MAX_WINDOWS = 50
const MAX_DATES = 1000
const MAX_NAME = 200
const MAX_ID = 100
const MAX_MESSAGE = 2000
const MAX_PHONE = 50
const MAX_URL = 2000
const MAX_DAYS = 1000
const MAX_MINUTES = 1_000_000

/** このツールが出すファイル。ほかのファイルは、出し直すと無くなる */
const OUR_FILES = [
  'agency.txt',
  'routes.txt',
  'calendar.txt',
  'calendar_dates.txt',
  'stops.txt',
  'location_groups.txt',
  'location_group_stops.txt',
  'locations.geojson',
  'booking_rules.txt',
  'trips.txt',
  'stop_times.txt',
  'feed_info.txt',
]

/** このツールが出す項目（列）。ほかの項目は、出し直すと無くなる */
const OUR_COLUMNS: Record<string, string[]> = {
  'agency.txt': ['agency_id', 'agency_name', 'agency_url', 'agency_timezone', 'agency_lang', 'agency_phone'],
  'routes.txt': ['route_id', 'agency_id', 'route_short_name', 'route_long_name', 'route_type'],
  'calendar.txt': ['service_id', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'start_date', 'end_date'],
  'calendar_dates.txt': ['service_id', 'date', 'exception_type'],
  'stops.txt': ['stop_id', 'stop_name', 'stop_lat', 'stop_lon', 'location_type'],
  'location_groups.txt': ['location_group_id', 'location_group_name'],
  'location_group_stops.txt': ['location_group_id', 'stop_id'],
  'booking_rules.txt': [
    'booking_rule_id',
    'booking_type',
    'prior_notice_duration_min',
    'prior_notice_duration_max',
    'prior_notice_last_day',
    'prior_notice_last_time',
    'prior_notice_start_day',
    'prior_notice_start_time',
    'message',
    'phone_number',
    'info_url',
    'booking_url',
  ],
  'trips.txt': ['route_id', 'service_id', 'trip_id', 'trip_headsign'],
  'stop_times.txt': [
    'trip_id',
    'stop_sequence',
    'stop_id',
    'location_group_id',
    'location_id',
    'start_pickup_drop_off_window',
    'end_pickup_drop_off_window',
    'pickup_type',
    'drop_off_type',
    'pickup_booking_rule_id',
    'drop_off_booking_rule_id',
  ],
  'feed_info.txt': ['feed_publisher_name', 'feed_publisher_url', 'feed_lang', 'feed_start_date', 'feed_end_date', 'feed_version', 'feed_contact_url'],
}

/** よくあるファイルの、画面での呼び方（無いものは、ファイル名のまま出す） */
function fileLabel(name: string): string {
  if (/^fare_|^rider_categories|^timeframes|^networks|^route_networks|^areas|^stop_areas/.test(name)) return '運賃'
  if (name === 'translations.txt') return '翻訳'
  if (name === 'shapes.txt') return '走る道筋'
  if (name === 'frequencies.txt') return '運行間隔'
  if (name === 'transfers.txt') return '乗りかえ'
  if (name === 'pathways.txt' || name === 'levels.txt') return '駅の中の通路'
  if (name === 'attributions.txt') return '出典'
  return name
}

type Row = Record<string, string>
type Ring = [number, number][]

function cut(s: string | undefined, max: number, onCut: () => void): string {
  const v = s ?? ''
  if (v.length <= max) return v
  onCut()
  return v.slice(0, max)
}

/** リンク先。http・https で始まるものだけを残す（src/shareLink.ts の url と同じ見方） */
function httpUrl(v: string | undefined): string {
  const s = v ?? ''
  if (s.length > MAX_URL || !/^https?:\/\//i.test(s)) return ''
  try {
    const p = new URL(s).protocol
    return p === 'http:' || p === 'https:' ? s : ''
  } catch {
    return ''
  }
}

/** "8:30:00"・"08:30" → 作成画面の時刻の形（"08:30"。秒が 00 でなければ "08:30:15"）。読めなければ null */
function inputTime(v: string | undefined): string | null {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec((v ?? '').trim())
  if (!m || Number(m[2]) > 59 || Number(m[3] ?? '0') > 59) return null
  const hm = `${m[1].padStart(2, '0')}:${m[2]}`
  return m[3] !== undefined && m[3] !== '00' ? `${hm}:${m[3]}` : hm
}

function minutesOf(t: string): number {
  const m = /^(\d{1,2}):(\d{2})/.exec(t)
  return m ? Number(m[1]) * 60 + Number(m[2]) : 0
}

/** 環の面積（向きは見ない。いちばん大きい形をえらぶのに使う） */
function ringArea(r: Ring): number {
  let s = 0
  for (let i = 0; i < r.length; i++) {
    const [x1, y1] = r[i]
    const [x2, y2] = r[(i + 1) % r.length]
    s += x1 * y2 - x2 * y1
  }
  return Math.abs(s) / 2
}

interface ZoneShape {
  name: string
  /** 形のあつまり。1つの形は、外側の環と、穴の環 */
  polygons: Ring[][]
  /** 読めなかった環があったか */
  broken: boolean
  /** stop_name のほかに入っていた項目（出し直すと無くなる） */
  otherProps: string[]
}

function readZones(text: string | undefined): Map<string, ZoneShape> | null {
  const zones = new Map<string, ZoneShape>()
  if (!text) return zones
  let parsed: unknown
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    return null
  }
  const features = (parsed as { features?: unknown })?.features
  if (!Array.isArray(features)) return zones
  const ringOf = (v: unknown): Ring | null => {
    if (!Array.isArray(v)) return null
    const ring: Ring = []
    for (const p of v) {
      if (!Array.isArray(p)) return null
      const [x, y] = p as unknown[]
      if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return null
      if (x < -180 || x > 180 || y < -90 || y > 90) return null
      ring.push([x, y])
    }
    // 閉じの重複点を外す（作成画面の区域は、閉じていない形で持つ。出すときに閉じる）
    if (ring.length >= 2) {
      const [fx, fy] = ring[0]
      const [lx, ly] = ring[ring.length - 1]
      if (fx === lx && fy === ly) ring.pop()
    }
    return ring.length >= 3 ? ring : null
  }
  for (const f of features) {
    const o = (typeof f === 'object' && f !== null ? f : {}) as { id?: unknown; properties?: unknown; geometry?: unknown }
    if (typeof o.id !== 'string' && typeof o.id !== 'number') continue
    const id = String(o.id)
    const g = (typeof o.geometry === 'object' && o.geometry !== null ? o.geometry : {}) as { type?: unknown; coordinates?: unknown }
    const polys: unknown[] = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' && Array.isArray(g.coordinates) ? g.coordinates : []
    const shape: ZoneShape = { name: '', polygons: [], broken: false, otherProps: [] }
    for (const poly of polys) {
      if (!Array.isArray(poly)) {
        shape.broken = true
        continue
      }
      const rings: Ring[] = []
      let ok = true
      for (const r of poly) {
        const ring = ringOf(r)
        if (ring) rings.push(ring)
        else ok = false
      }
      // 外側の環（1つめ）が読めない形は、使わない
      if (rings.length > 0 && ringOf(poly[0])) shape.polygons.push(rings)
      if (!ok) shape.broken = true
    }
    const props = (typeof o.properties === 'object' && o.properties !== null ? o.properties : {}) as Record<string, unknown>
    if (typeof props.stop_name === 'string') shape.name = props.stop_name
    for (const [k, v] of Object.entries(props)) {
      if (k !== 'stop_name' && v !== '' && v !== null && v !== undefined) shape.otherProps.push(k)
    }
    if (!zones.has(id)) zones.set(id, shape)
  }
  return zones
}

/** 路線を入れられない理由（画面に出す言葉） */
class Skip extends Error {}

/** 便の片側（乗る側・降りる側） */
type End = { kind: 'zone'; id: string } | { kind: 'stops'; ids: string[]; key: string }

interface TripInfo {
  from: End
  to: End
  start: string
  end: string
  serviceId: string
  bookingId: string
  headsign: string
}

/**
 * 広げた zip のファイル（ファイル名 → 中身）から、作成画面の入力を作る。
 * names は、zip に入っていたファイルの名前の全部（このツールが出さないファイルを見つけるため）。
 * 例外は出さない（読めないところは、入れずに notes に書く）
 */
export function importFlexFiles(files: Record<string, string>, names: string[] = Object.keys(files)): FlexImport {
  const table = (name: string): Row[] => {
    try {
      return files[name] ? parseCsv(files[name]) : []
    } catch {
      return []
    }
  }

  // ── 画面に出すもの（あとで、決まった順に並べる）──
  const skipped: string[] = [] // 入れられない路線（理由つき）
  const lossy: string[] = [] // 入るが、一部が落ちる路線
  const general: ImportNote[] = []
  const droppedCols = new Set<string>() // 出し直すと無くなる項目
  const changed = new Set<string>() // 出し直すと、決まった値に変わる項目
  const broken = new Map<string, number>() // 読めなかった行
  const badUrls = new Set<string>()
  const badNumbers = new Set<string>()
  let tooLong = false
  const bump = (what: string, n = 1): void => void broken.set(what, (broken.get(what) ?? 0) + n)
  const longText = (): void => void (tooLong = true)
  const url = (v: string | undefined, where: string): string => {
    const u = httpUrl(v)
    if ((v ?? '') !== '' && u === '') badUrls.add(where)
    return u
  }

  // ── ファイルを読む ──
  const agencyRows = table('agency.txt')
  const feedInfo = table('feed_info.txt')[0] ?? {}
  const routeRows = table('routes.txt')
  const tripRows = table('trips.txt')

  const stops = new Map<string, Stop>()
  const stopType = new Map<string, string>()
  for (const r of table('stops.txt')) {
    const lat = r.stop_lat === undefined || r.stop_lat === '' ? NaN : Number(r.stop_lat)
    const lon = r.stop_lon === undefined || r.stop_lon === '' ? NaN : Number(r.stop_lon)
    if (!r.stop_id || !Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
      bump('stops.txt：ID か緯度経度が読めない場所')
      continue
    }
    if (stops.has(r.stop_id)) continue
    stops.set(r.stop_id, { id: cut(r.stop_id, MAX_ID, longText), name: cut(r.stop_name, MAX_NAME, longText), lat, lon })
    stopType.set(r.stop_id, r.location_type ?? '')
  }

  const groupName = new Map<string, string>()
  for (const r of table('location_groups.txt')) if (r.location_group_id) groupName.set(r.location_group_id, r.location_group_name ?? '')
  const groupStops = new Map<string, string[]>()
  for (const r of table('location_group_stops.txt')) {
    if (!r.location_group_id) continue
    if (!stops.has(r.stop_id)) {
      bump('location_group_stops.txt：場所が見つからない行')
      continue
    }
    const list = groupStops.get(r.location_group_id) ?? []
    if (!list.includes(r.stop_id)) list.push(r.stop_id)
    groupStops.set(r.location_group_id, list)
  }

  const zones = readZones(files['locations.geojson'])
  if (zones === null) bump('locations.geojson：読めない')
  const zoneMap = zones ?? new Map<string, ZoneShape>()

  const bookingRows = new Map<string, Row>()
  for (const r of table('booking_rules.txt')) if (r.booking_rule_id && !bookingRows.has(r.booking_rule_id)) bookingRows.set(r.booking_rule_id, r)

  const calendars = new Map<string, Row>()
  for (const r of table('calendar.txt')) if (r.service_id && !calendars.has(r.service_id)) calendars.set(r.service_id, r)
  const extraDates = new Map<string, string[]>()
  const closedDates = new Map<string, string[]>()
  for (const r of table('calendar_dates.txt')) {
    const into = r.exception_type === '1' ? extraDates : r.exception_type === '2' ? closedDates : null
    if (!into || !r.service_id || !/^\d{8}$/.test(r.date ?? '')) {
      bump('calendar_dates.txt：読めない行')
      continue
    }
    const list = into.get(r.service_id) ?? []
    if (!list.includes(r.date)) list.push(r.date)
    into.set(r.service_id, list)
  }

  const stopTimes = new Map<string, Row[]>()
  for (const r of table('stop_times.txt')) {
    if (!r.trip_id) continue
    const list = stopTimes.get(r.trip_id) ?? []
    list.push(r)
    stopTimes.set(r.trip_id, list)
  }
  for (const list of stopTimes.values()) {
    // stop_sequence の順に並べる（同じ数・読めない数は、ファイルの順のまま）
    const seq = (r: Row): number => (r.stop_sequence !== undefined && r.stop_sequence !== '' && Number.isFinite(Number(r.stop_sequence)) ? Number(r.stop_sequence) : NaN)
    if (list.every((r) => !Number.isNaN(seq(r)))) {
      const order = list.map((r, i) => ({ r, i }))
      order.sort((a, b) => seq(a.r) - seq(b.r) || a.i - b.i)
      list.splice(0, list.length, ...order.map((x) => x.r))
    }
  }

  // ── 予約の決まり ──
  const usedBookingCols = new Set<string>()
  const bookingFrom = (row: Row): BookingRule | null => {
    const type = row.booking_type === '0' ? 0 : row.booking_type === '1' ? 1 : row.booking_type === '2' ? 2 : null
    if (type === null) return null
    const b: BookingRule = { id: cut(row.booking_rule_id, MAX_ID, longText), type }
    const int = (col: string, max: number): number | undefined => {
      const v = row[col]
      if (v === undefined || v === '') return undefined
      usedBookingCols.add(col)
      const n = Number(v)
      if (!/^\d+$/.test(v) || !Number.isInteger(n) || n > max) {
        badNumbers.add(`booking_rules.txt：${col}（${v.slice(0, 20)}）`)
        return undefined
      }
      return n
    }
    const time = (col: string): string | undefined => {
      const v = row[col]
      if (v === undefined || v === '') return undefined
      usedBookingCols.add(col)
      const t = inputTime(v)
      if (t === null) {
        badNumbers.add(`booking_rules.txt：${col}（${v.slice(0, 20)}）`)
        return undefined
      }
      return t
    }
    // 種類に合わない項目は、このツールは出さない（flexWriter.ts の bookingRow）。入っていたら、無くなる項目として知らせる
    const forbidden = (col: string): void => {
      if ((row[col] ?? '') !== '') droppedCols.add(`booking_rules.txt：${col}（予約の種類に合わない値）`)
    }
    if (type === 1) {
      const min = int('prior_notice_duration_min', MAX_MINUTES)
      const max = int('prior_notice_duration_max', MAX_MINUTES)
      if (min !== undefined) b.priorNoticeDurationMin = min
      if (max !== undefined) b.priorNoticeDurationMax = max
    } else {
      forbidden('prior_notice_duration_min')
      forbidden('prior_notice_duration_max')
    }
    if (type === 2) {
      const day = int('prior_notice_last_day', MAX_DAYS)
      const t = time('prior_notice_last_time')
      if (day !== undefined) b.priorNoticeLastDay = day
      if (t !== undefined) b.priorNoticeLastTime = t
    } else {
      forbidden('prior_notice_last_day')
      forbidden('prior_notice_last_time')
    }
    if (type !== 0) {
      const day = int('prior_notice_start_day', MAX_DAYS)
      const t = time('prior_notice_start_time')
      if (day !== undefined) {
        b.priorNoticeStartDay = day
        if (t !== undefined) b.priorNoticeStartTime = t
      } else if ((row.prior_notice_start_time ?? '') !== '') {
        // 「何日前から」が無い（読めない）ときは、このツールは「何時から」も出さない（flexWriter.ts の bookingRow）
        droppedCols.add('booking_rules.txt：prior_notice_start_time（「何日前から」が入らないため）')
      }
    } else {
      forbidden('prior_notice_start_day')
      forbidden('prior_notice_start_time')
    }
    if (row.message) b.message = cut(row.message, MAX_MESSAGE, longText)
    if (row.phone_number) b.phone = cut(row.phone_number, MAX_PHONE, longText)
    const info = url(row.info_url, 'booking_rules.txt：info_url')
    const book = url(row.booking_url, 'booking_rules.txt：booking_url')
    if (info) b.infoUrl = info
    if (book) b.bookingUrl = book
    return b
  }
  /** 予約の決まりの中身が同じか（ID は見ない） */
  const sameBooking = (a: BookingRule, b: BookingRule): boolean => JSON.stringify({ ...a, id: '' }) === JSON.stringify({ ...b, id: '' })

  // ── 路線ごとに、エリアにする ──
  const tripsOfRoute = new Map<string, Row[]>()
  for (const t of tripRows) {
    if (!t.trip_id) continue
    const list = tripsOfRoute.get(t.route_id ?? '') ?? []
    list.push(t)
    tripsOfRoute.set(t.route_id ?? '', list)
  }
  const knownRoutes = new Set(routeRows.map((r) => r.route_id))
  let orphanTrips = 0
  for (const [id, list] of tripsOfRoute) if (!knownRoutes.has(id)) orphanTrips += list.length
  if (orphanTrips > 0) bump('trips.txt：路線が見つからない便', orphanTrips)

  const areas: DemandArea[] = []
  const areaAgency: string[] = []
  const usedStops = new Set<string>()
  const usedZones = new Set<string>()
  const usedGroups = new Set<string>()
  let flexRoutes = 0
  let fixedRoutes = 0
  let overLimit = 0
  let sharedStops = 0
  let idsChange = false
  const stopOwner = new Map<string, string>()
  const seenRouteIds = new Set<string>()

  for (const route of routeRows) {
    const routeId = route.route_id ?? ''
    if (seenRouteIds.has(routeId)) {
      bump('routes.txt：同じ路線IDの行')
      continue
    }
    seenRouteIds.add(routeId)
    const routeName = route.route_long_name || route.route_short_name || ''
    const label = `「${(routeName || routeId).slice(0, 40)}」`

    // 時間帯で乗り降りする便（デマンド交通）と、決まった時刻で走る便に分ける
    const flex: { trip: Row; rows: Row[] }[] = []
    let fixed = 0
    for (const trip of tripsOfRoute.get(routeId) ?? []) {
      const rows = stopTimes.get(trip.trip_id) ?? []
      if (rows.length === 0) continue
      if (rows.some((r) => r.start_pickup_drop_off_window || r.end_pickup_drop_off_window)) flex.push({ trip, rows })
      else fixed++
    }
    if (flex.length === 0) {
      if (fixed > 0) fixedRoutes++
      continue
    }
    flexRoutes++

    try {
      const endOf = (r: Row): End => {
        const refs = [r.stop_id, r.location_group_id, r.location_id].filter((v) => v)
        if (refs.length !== 1) throw new Skip('乗り降りの場所の書き方が読めない')
        if (r.location_id) {
          if (!zoneMap.has(r.location_id) || zoneMap.get(r.location_id)!.polygons.length === 0) throw new Skip('区域の形が読めない')
          return { kind: 'zone', id: r.location_id }
        }
        const ids = r.location_group_id ? (groupStops.get(r.location_group_id) ?? []) : stops.has(r.stop_id) ? [r.stop_id] : []
        if (ids.length === 0) throw new Skip('乗り降りする場所が読めない')
        if (r.location_group_id) usedGroups.add(r.location_group_id)
        return { kind: 'stops', ids, key: [...ids].sort().join('\u0000') }
      }
      const sameEnd = (a: End, b: End): boolean =>
        a.kind === 'zone' ? b.kind === 'zone' && a.id === b.id : b.kind === 'stops' && a.key === b.key

      const trips: TripInfo[] = []
      let directionDiffers = false
      let bookingSidesDiffer = false
      for (const { trip, rows } of flex) {
        if (rows.length !== 2) throw new Skip(rows.length > 2 ? '乗り降りの場所が3つ以上つながった便がある' : '乗る側か降りる側の、どちらかしか無い便がある')
        const [r1, r2] = rows
        const start = inputTime(r1.start_pickup_drop_off_window)
        const end = inputTime(r1.end_pickup_drop_off_window)
        if (start === null || end === null) throw new Skip('時間帯が読めない便がある')
        if (inputTime(r2.start_pickup_drop_off_window) !== start || inputTime(r2.end_pickup_drop_off_window) !== end) {
          throw new Skip('乗る側と降りる側で、時間帯が違う')
        }
        if (r1.pickup_type !== '2' || r1.drop_off_type !== '1' || r2.pickup_type !== '1' || r2.drop_off_type !== '2') directionDiffers = true
        const p = r1.pickup_booking_rule_id ?? ''
        const d = r2.drop_off_booking_rule_id ?? ''
        if (p && d && p !== d) bookingSidesDiffer = true
        trips.push({ from: endOf(r1), to: endOf(r2), start, end, serviceId: trip.service_id ?? '', bookingId: p || d, headsign: trip.trip_headsign ?? '' })
      }

      // 乗り降りの場所：全部の便で同じであること
      const first = trips[0]
      const zoneIds = new Set<string>()
      for (const t of trips) for (const e of [t.from, t.to]) if (e.kind === 'zone') zoneIds.add(e.id)
      if (zoneIds.size >= 2) throw new Skip(trips.some((t) => t.from.kind === 'zone' && t.to.kind === 'zone' && t.from.id !== t.to.id) ? '乗る区域と降りる区域が違う' : '1つの路線に区域が2つ以上ある')
      if (trips.some((t) => !sameEnd(t.from, first.from) || !sameEnd(t.to, first.to))) throw new Skip('便によって、乗り降りできる場所が違う')
      if (first.from.kind === 'stops' && first.to.kind === 'stops' && first.from.key !== first.to.key) throw new Skip('乗る場所の集まりと、降りる場所の集まりが違う')
      const pattern: OperationPattern =
        first.from.kind === 'zone' ? (first.to.kind === 'zone' ? 'zone_only' : 'zone_to_point') : first.to.kind === 'zone' ? 'point_to_zone' : 'checkpoint'

      // 運行日：全部の便で同じであること（曜日や期間ごとに時間帯が違うものは、まとめると間違った案内になるので、まとめない）
      const calendarOf = (serviceId: string): Calendar | null => {
        const c = calendars.get(serviceId)
        const extra = extraDates.get(serviceId) ?? []
        const closed = closedDates.get(serviceId) ?? []
        if (!c && extra.length === 0) return null
        const ymd = (v: string | undefined): string => (/^\d{8}$/.test(v ?? '') ? v! : '')
        const sorted = [...extra].sort()
        const cal: Calendar = {
          id: cut(serviceId, MAX_ID, longText),
          days: (c ? [c.monday, c.tuesday, c.wednesday, c.thursday, c.friday, c.saturday, c.sunday].map((v) => v === '1') : [false, false, false, false, false, false, false]) as Calendar['days'],
          // calendar.txt に無く、走る日だけが並んでいる運行日は、その最初の日〜最後の日を期間にする
          startDate: c ? ymd(c.start_date) : sorted[0],
          endDate: c ? ymd(c.end_date) : sorted[sorted.length - 1],
          closedDates: closed,
        }
        if (c && (ymd(c.start_date) === '' || ymd(c.end_date) === '')) bump('calendar.txt：開始日か終了日が読めない行')
        if (extra.length > 0) cal.extraDates = extra
        return cal
      }
      const calendar = calendarOf(first.serviceId)
      if (!calendar) throw new Skip('運行日が読めない')
      const calKey = (c: Calendar | null): string => (c ? JSON.stringify({ ...c, id: '', closedDates: [...(c.closedDates ?? [])].sort(), extraDates: [...(c.extraDates ?? [])].sort() }) : '')
      const firstKey = calKey(calendar)
      if (trips.some((t) => t.serviceId !== first.serviceId && calKey(calendarOf(t.serviceId)) !== firstKey)) throw new Skip('曜日や期間ごとに、走る時間帯が違う')

      // 数の上限（リンクと同じ）
      if (trips.length > MAX_WINDOWS) throw new Skip(`時間帯が多すぎる（${MAX_WINDOWS} まで）`)
      if ((calendar.closedDates?.length ?? 0) > MAX_DATES || (calendar.extraDates?.length ?? 0) > MAX_DATES) throw new Skip(`お休みの日・臨時に走る日が多すぎる（${MAX_DATES.toLocaleString('en-US')} 日まで）`)
      const stopIds = first.from.kind === 'stops' ? first.from.ids : first.to.kind === 'stops' ? first.to.ids : []
      if (stopIds.length > MAX_STOPS) throw new Skip(`乗降場所が多すぎる（${MAX_STOPS.toLocaleString('en-US')} まで）`)

      // 区域
      let zone: Zone | undefined
      const notes: string[] = []
      const zoneId = first.from.kind === 'zone' ? first.from.id : first.to.kind === 'zone' ? first.to.id : ''
      if (zoneId) {
        const shape = zoneMap.get(zoneId)!
        let best = shape.polygons[0]
        for (const p of shape.polygons) if (ringArea(p[0]) > ringArea(best[0])) best = p
        if (best[0].length > MAX_ZONE_POINTS) throw new Skip(`区域の点が多すぎる（${MAX_ZONE_POINTS.toLocaleString('en-US')} 点まで）`)
        if (shape.polygons.length > 1) notes.push('区域が、離れた複数の形に分かれている（いちばん大きい形だけが入ります）')
        if (best.length > 1) notes.push('区域に穴がある（穴は、ふさがります）')
        if (shape.broken) notes.push('区域の形に、読めないところがある（読めたところだけが入ります）')
        // このツールが付けた「路線ID_」は外す（出すときに、また付く）
        const prefix = `${routeId}_`
        zone = {
          id: cut(zoneId.startsWith(prefix) ? zoneId.slice(prefix.length) : zoneId, MAX_ID, longText),
          name: cut(shape.name, MAX_NAME, longText),
          polygon: best[0],
        }
        if (!zoneId.startsWith(prefix)) idsChange = true
        for (const k of shape.otherProps) if (k !== 'stop_desc') droppedCols.add(`locations.geojson：${k}`)
        if (shape.otherProps.includes('stop_desc')) droppedCols.add('locations.geojson：stop_desc')
        usedZones.add(zoneId)
      }

      // 予約の決まり
      const ruleOf = (id: string): BookingRule | null => (id && bookingRows.has(id) ? bookingFrom(bookingRows.get(id)!) : null)
      const ownMain = `${routeId}_b1`
      let mainId = ''
      if (bookingRows.has(ownMain) && ruleOf(ownMain)) {
        mainId = ownMain
      } else {
        // いちばん多くの便で使われているもの（同じ数なら、時間帯の長いほう。それも同じなら、先に出てくるほう）
        const tally = new Map<string, { n: number; span: number }>()
        for (const t of trips) {
          if (!ruleOf(t.bookingId)) continue
          const x = tally.get(t.bookingId) ?? { n: 0, span: 0 }
          x.n++
          x.span += Math.max(0, minutesOf(t.end) - minutesOf(t.start))
          tally.set(t.bookingId, x)
        }
        for (const [id, x] of tally) {
          const cur = tally.get(mainId)
          if (!cur || x.n > cur.n || (x.n === cur.n && x.span > cur.span)) mainId = id
        }
      }
      let bookingRule = ruleOf(mainId)
      if (!bookingRule) {
        // 作成画面は、予約の決まりを必ず1つ持つ。無いデータには、作成画面の初めの値を入れて、知らせる
        bookingRule = { id: 'booking_1', type: 2, priorNoticeLastDay: 1, priorNoticeLastTime: '17:00' }
        notes.push('予約の決まりが入っていない（「前の日の 17:00 まで」が仮に入ります。直してください）')
      } else if (trips.some((t) => !ruleOf(t.bookingId))) {
        notes.push('予約の決まりが付いていない便がある（エリア共通の決まりが入ります）')
      }
      if (bookingSidesDiffer) notes.push('乗るときと降りるときで、予約の決まりが違う（乗るときの決まりが入ります）')
      const main = bookingRule
      const windows: ServiceWindow[] = trips.map((t) => {
        const w: ServiceWindow = { start: t.start, end: t.end }
        const rule = ruleOf(t.bookingId)
        // このツールの付け方（路線ID_b1 が共通）のときは ID で、ほかは中身で、「この便だけ別の締切」かを見る
        if (rule && t.bookingId !== mainId && (mainId === ownMain || !sameBooking(rule, main))) w.booking = rule
        return w
      })

      if (fixed > 0) notes.push('決まった時刻で走る便が混ざっている（その便は入りません）')
      if (directionDiffers) notes.push('乗り降りの向きの決め方が、このツールと違う（1行目で乗って、2行目で降りる向きで入ります）')
      if (trips.some((t) => minutesOf(t.start) >= 24 * 60 || minutesOf(t.end) > 24 * 60)) notes.push('24時を過ぎる時間帯がある（作成画面の時刻の欄には出ません。データには入ります）')

      // エリアの数の上限
      if (areas.length >= MAX_AREAS) {
        overLimit++
        continue
      }

      // 乗降場所。同じ場所をほかのエリアでも使っているときは、出すときに、2つめからの ID に路線ID が付く（flexWriter.ts）
      const areaStops: Stop[] = stopIds.map((id) => ({ ...stops.get(id)! }))
      for (const id of stopIds) {
        usedStops.add(id)
        if (stopOwner.has(id)) sharedStops++
        else stopOwner.set(id, routeId)
        if ((stopType.get(id) ?? '') !== '' && stopType.get(id) !== '0') changed.add(`stops.txt：location_type（${stopType.get(id)} → 0）`)
        // 場所の緯度経度は、小数6桁で出す（flexWriter.ts）。もっと細かい数は、出し直すと丸まる
        const st = stops.get(id)!
        if (Number(st.lat.toFixed(6)) !== st.lat || Number(st.lon.toFixed(6)) !== st.lon) changed.add('stops.txt：stop_lat・stop_lon（小数6桁に丸めます）')
      }

      // 出し直すと変わるもの（ID と、このツールの決まった値）
      if ((route.route_type ?? '') !== '3') changed.add(`routes.txt：route_type（${(route.route_type ?? '').slice(0, 10) || '空'} → 3）`)
      if (route.route_long_name && route.route_short_name) droppedCols.add('routes.txt：route_short_name')
      if (trips.some((t) => t.headsign !== '' && t.headsign !== routeName)) changed.add('trips.txt：trip_headsign（路線の名前になります）')
      flex.forEach(({ trip }, i) => {
        if (trip.trip_id !== `${routeId}_t${i + 1}` || (trip.service_id ?? '') !== `${routeId}_cal`) idsChange = true
      })
      if (trips.some((t) => t.bookingId !== '' && !t.bookingId.startsWith(`${routeId}_b`))) idsChange = true
      for (const r of flex.flatMap((x) => x.rows)) {
        if (!r.location_group_id) continue
        if (r.location_group_id !== `${routeId}_stops`) idsChange = true
        const gn = groupName.get(r.location_group_id) ?? ''
        if (gn !== '' && gn !== `${routeName} 乗降場所`) changed.add('location_groups.txt：location_group_name（「路線の名前 乗降場所」になります）')
      }
      if (flex.some((x) => x.rows.some((r) => r.stop_id))) changed.add('stop_times.txt：stop_id（場所の集まりとして出し直します）')

      areas.push({
        routeId: cut(routeId, MAX_ID, longText),
        routeName: cut(routeName, MAX_NAME, longText),
        pattern,
        ...(zone ? { zone } : {}),
        stops: areaStops,
        bookingRule: main,
        calendar,
        windows,
      })
      areaAgency.push(route.agency_id ?? '')
      for (const n of notes) lossy.push(`${label}：${n}`)
    } catch (e) {
      if (!(e instanceof Skip)) throw e
      skipped.push(`${label}：${e.message}（このエリアは入りません）`)
    }
  }

  // ── 事業者と公開者 ──
  const agencyRow = agencyRows.find((r) => areaAgency.length > 0 && (r.agency_id ?? '') === areaAgency[0]) ?? agencyRows[0] ?? {}
  const agency: Agency = {
    id: cut(agencyRow.agency_id, MAX_ID, longText),
    name: cut(agencyRow.agency_name, MAX_NAME, longText),
    url: url(agencyRow.agency_url, 'agency.txt：agency_url'),
    phone: cut(agencyRow.agency_phone, MAX_PHONE, longText),
  }
  if (agencyRows.length > 1) general.push({ text: `事業者が2つ以上入っている（「${(agency.name || agency.id).slice(0, 40)}」だけが入ります）` })
  if ((agencyRow.agency_timezone ?? '') !== '' && agencyRow.agency_timezone !== 'Asia/Tokyo') changed.add(`agency.txt：agency_timezone（${agencyRow.agency_timezone.slice(0, 30)} → Asia/Tokyo）`)
  if ((agencyRow.agency_lang ?? '') !== '' && agencyRow.agency_lang !== 'ja') changed.add(`agency.txt：agency_lang（${agencyRow.agency_lang.slice(0, 10)} → ja）`)
  const feedPublisherName = cut(feedInfo.feed_publisher_name, MAX_NAME, longText)
  const feedPublisherUrl = url(feedInfo.feed_publisher_url, 'feed_info.txt：feed_publisher_url')
  if ((feedInfo.feed_lang ?? '') !== '' && feedInfo.feed_lang !== 'ja') changed.add(`feed_info.txt：feed_lang（${feedInfo.feed_lang.slice(0, 10)} → ja）`)
  if ((feedInfo.feed_contact_url ?? '') !== (feedInfo.feed_publisher_url ?? '')) changed.add('feed_info.txt：feed_contact_url（公開者の URL になります）')

  // ── 最後に、リンクを読むときと同じ調べ方を通す（通らないものは、入れない）──
  let service: DemandService | null = null
  let badShape = false
  if (areas.length > 0) {
    try {
      service = checkedService({ agency, areas, feedPublisherName, feedPublisherUrl })
    } catch {
      service = null
      badShape = true
    }
  }

  // ── このツールが出さないファイルと項目 ──
  const extraFiles = [...new Set(names.map((n) => n.split('/').pop() ?? n))].filter((n) => n !== '' && !OUR_FILES.includes(n))
  for (const [file, cols] of Object.entries(OUR_COLUMNS)) {
    const rows = table(file)
    if (rows.length === 0) continue
    for (const col of Object.keys(rows[0])) {
      if (col === '' || cols.includes(col)) continue
      if (rows.some((r) => (r[col] ?? '') !== '')) droppedCols.add(`${file}：${col}`)
    }
  }
  // 予約の決まりの項目のうち、どの決まりでも読まなかったもの（種類に合わない値）は、bookingFrom が droppedCols に入れている

  // どの便にも使われていない場所・区域（入った路線と、入らなかった路線のどちらにも使われていないもの）
  let unused = 0
  if (service) {
    const referenced = new Set<string>()
    for (const rows of stopTimes.values()) {
      for (const r of rows) {
        if (r.stop_id) referenced.add(r.stop_id)
        for (const id of groupStops.get(r.location_group_id) ?? []) referenced.add(id)
      }
    }
    for (const id of stops.keys()) if (!referenced.has(id)) unused++
    const zoneRefs = new Set<string>()
    for (const rows of stopTimes.values()) for (const r of rows) if (r.location_id) zoneRefs.add(r.location_id)
    for (const id of zoneMap.keys()) if (!zoneRefs.has(id)) unused++
  }

  // ── 画面に出す順に並べる：入らない路線 → 一部が落ちる路線 → 全体のこと ──
  const notes: ImportNote[] = []
  const MAX_LINES = 30
  for (const t of skipped.slice(0, MAX_LINES)) notes.push({ text: t })
  if (skipped.length > MAX_LINES) notes.push({ text: `ほかに ${skipped.length - MAX_LINES} つのエリアも、入りません` })
  if (overLimit > 0) notes.push({ text: `エリアが多すぎる（作成画面に入るのは ${MAX_AREAS} まで。あとの ${overLimit} つは入りません）` })
  if (fixedRoutes > 0) notes.push({ text: `決まった時刻で走る路線が ${fixedRoutes} 本入っている（入りません）` })
  if (badShape) notes.push({ text: '作成画面で扱えない形のデータが入っている（作成画面には入りません）' })
  if (!service) {
    // 入れられる所が1つも無いとき：入らない理由だけを並べる（「出し直すと変わる所」などは、読み込まないので関係が無い）
    if (broken.size > 0) notes.push({ text: '読めない行がある', details: [...broken].map(([k, n]) => `${k}（${n.toLocaleString('en-US')} 件）`) })
    if (notes.length === 0) notes.push({ text: '作成画面に入れられるデマンド交通のエリアが、見つかりませんでした' })
    return { service, notes, routes: flexRoutes, loaded: 0 }
  }
  for (const t of lossy.slice(0, MAX_LINES)) notes.push({ text: t })
  if (lossy.length > MAX_LINES) notes.push({ text: `ほかに ${lossy.length - MAX_LINES} 件、一部だけが入るところがあります` })
  notes.push(...general)
  if (sharedStops > 0) notes.push({ text: `同じ乗降場所を、2つ以上のエリアで使っている（エリアごとに別の場所として入ります。${sharedStops.toLocaleString('en-US')} か所）` })
  if (badUrls.size > 0) notes.push({ text: 'リンク先（URL）に、http:// か https:// で始まらないものがある（入りません）', details: [...badUrls] })
  if (badNumbers.size > 0) notes.push({ text: '予約の決まりに、読めない値や、大きすぎる数がある（その項目は入りません）', details: [...badNumbers] })
  if (tooLong) notes.push({ text: '名前や説明に、長すぎるものがある（長さを切って入ります）' })
  if (broken.size > 0) notes.push({ text: '読めない行がある（その行は入りません）', details: [...broken].map(([k, n]) => `${k}（${n.toLocaleString('en-US')} 件）`) })
  if (unused > 0) notes.push({ text: `どの便にも使われていない乗降場所・区域がある（入りません。${unused.toLocaleString('en-US')} 件）` })
  if (extraFiles.length > 0) {
    const labels = [...new Set(extraFiles.map(fileLabel))]
    notes.push({
      text: `このツールが出さないファイルが入っている（${labels.slice(0, 4).join('、')}${labels.length > 4 ? ' ほか' : ''}。出し直すと、無くなります）`,
      details: extraFiles.slice(0, 40),
    })
  }
  if (droppedCols.size > 0) notes.push({ text: 'このツールが出さない項目が入っている（出し直すと、無くなります）', details: [...droppedCols].slice(0, 60) })
  if (changed.size > 0 || idsChange) {
    notes.push({
      text: '出し直すと、このツールの決まった値に変わる項目がある',
      details: [...(idsChange ? ['便・運行日・予約の決まり・場所の集まり・区域の ID（このツールの付け方になります）'] : []), ...changed].slice(0, 60),
    })
  }

  return { service, notes, routes: flexRoutes, loaded: service.areas.length }
}
