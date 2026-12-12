import { addDateKeyDays, isHomePrepWork, isJstAllDayInterval, isMeetingTitle, jstDateKey } from "@/lib/booking/domain/meeting"
import {
  getNotionClient,
  IB_WORK_DATA_SOURCE_ID,
} from "@/lib/notion/server/client"

import type {
  PageObjectResponse,
  QueryDataSourceParameters,
  QueryDataSourceResponse,
} from "@notionhq/client/build/src/api-endpoints"

const SCHEDULED_AT_PROPERTY = "実施予定日"
const TITLE_PROPERTY = "名前"
const CONTEXT_PROPERTY = "文脈"
const TASK_TYPE_PROPERTY = "タスク種別"
const TENTATIVE_TASK_TYPE = "仮押さえ"
const CACHE_TTL_MS = 120_000
const MAX_CACHE_ENTRIES = 32
const DAY_MS = 24 * 60 * 60 * 1000
const JST_OFFSET_MS = 9 * 60 * 60 * 1000

type BusyInterval = {
  start: string
  end: string
  source: "notion_work"
}

function eventIdOf(row: PageObjectResponse): string {
  const id = row.properties.gcal_event_id
  return id?.type === "rich_text" ? id.rich_text.map(part => part.plain_text).join("").trim() : ""
}

// Notion can lag behind the booking DB. Recheck even when the Notion read was cached.
async function cancelledIds(ids: string[]): Promise<Set<string>> {
  const inRange = [...new Set(ids.filter(Boolean))]
  if (!inRange.length) return new Set()
  try {
    const { prisma } = await import("@/lib/prisma")
    const cancelledGroup = { status: { in: ["PENDING_GCAL_DELETE", "CANCELLED"] } }
    const [events, legacy] = await Promise.all([
      prisma.bookingCalendarEvent.findMany({
        where: {
          eventId: { in: inRange },
          OR: [{ status: { in: ["PENDING_DELETE", "CANCELLED"] } }, { bookingGroup: cancelledGroup }],
        },
        select: { eventId: true },
      }),
      prisma.bookingGroup.findMany({
        where: { ...cancelledGroup, gcalEventId: { in: inRange } },
        select: { gcalEventId: true },
      }),
    ])
    const removed = new Set(events.map(event => event.eventId))
    for (const group of legacy) if (group.gcalEventId) removed.add(group.gcalEventId)
    return removed
  } catch {
    console.warn("[notion-work] cancellation lookup failed")
    return new Set()
  }
}

type Bounds = { from: number; to: number }
type Checkpoint = { from: number; earliestStart: number; readAt: number }
type CacheEntry = {
  expiresAt: number
  rows: Promise<PageObjectResponse[]>
  checkpoint?: Checkpoint
}

// Next can bundle the four readers separately in the same process.
const shared = globalThis as typeof globalThis & {
  notionWorkSchedules?: Map<string, CacheEntry>
}
const cache = shared.notionWorkSchedules ??= new Map<string, CacheEntry>()

export function clearNotionWorkScheduleBusyCacheForTests() {
  cache.clear()
}

export async function getNotionWorkScheduleBusyIntervals(args: {
  from: string
  to: string
  useCache?: boolean
}): Promise<BusyInterval[]> {
  const rows = await activeWorkPages(new Date(args.from), new Date(args.to), args.useCache)
  return rows.map(toBusyInterval).filter((interval): interval is BusyInterval => interval !== null)
}

export async function getNotionWorkTentativeDateKeys(args: {
  from: string
  to: string
}): Promise<string[]> {
  const from = parseNotionDate(args.from, false)
  const to = parseNotionDate(args.to, false)
  if (!(from < to)) return []
  return collectTentativeDateKeys(await activeWorkPages(from, to), from, to)
}

/**
 * What keeps a day from meetings: the same busy and 仮 days as for work bookings, except that
 * home prep rows (文脈 ホーム and 仕込み in the name) are left out.
 */
export async function getNotionMeetingBlocks(args: {
  from: string
  to: string
  useCache?: boolean
}): Promise<{ busy: BusyInterval[]; tentativeDateKeys: string[] }> {
  const from = new Date(args.from)
  const to = new Date(args.to)
  const rows = (await activeWorkPages(from, to, args.useCache)).filter((row) => !isHomePrepRow(row))
  return {
    busy: rows
      .map(toBusyInterval)
      .filter((interval): interval is BusyInterval => interval !== null),
    tentativeDateKeys: collectTentativeDateKeys(rows, from, to),
  }
}

function collectTentativeDateKeys(rows: PageObjectResponse[], from: Date, to: Date): string[] {
  const fromKey = jstDateKey(from)
  const lastKey = jstDateKey(new Date(to.getTime() - 1))
  const dateKeys = new Set<string>()
  for (const row of rows) {
    if (getTaskType(row) !== TENTATIVE_TASK_TYPE || isMeetingRow(row)) continue
    const property = row.properties[SCHEDULED_AT_PROPERTY]
    if (!property || property.type !== "date" || !property.date?.start) continue
    if (!isEffectivelyAllDay(property.date.start, property.date.end)) continue

    for (const cursor of allDayDateKeys(property.date.start, property.date.end)) {
      if (cursor >= fromKey && cursor <= lastKey) dateKeys.add(cursor)
    }
  }

  return Array.from(dateKeys).sort()
}

function isFullPage(row: QueryDataSourceResponse["results"][number]): row is PageObjectResponse {
  return "properties" in row
}

function scheduleWindow(from: number, to: number, now: number): Bounds {
  // Include the booking calendar's adjacent grids and the chatbot's rolling nine weeks.
  const today = new Date(now + JST_OFFSET_MS)
  const month = (offset: number) =>
    Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + offset, 1) - JST_OFFSET_MS
  const window = { from: month(-2), to: month(4) }
  return from >= window.from && to <= window.to ? window : { from, to }
}

function overlappingStart(row: PageObjectResponse, range: Bounds): number | null {
  const date = row.properties[SCHEDULED_AT_PROPERTY]
  if (date?.type !== "date" || !date.date?.start) return null
  const start = parseNotionDate(date.date.start, false)
  const end = date.date.end ? parseNotionDate(date.date.end, true) : endOfJstDay(start)
  return +start < range.to && +end > range.from ? +start : null
}

async function activeWorkPages(from: Date, to: Date, useCache = true) {
  if (!(from < to)) return []
  const now = Date.now()
  const requested = { from: +from, to: +to }
  const window = scheduleWindow(+from, +to, now)
  const key = `${IB_WORK_DATA_SOURCE_ID}|${window.from}|${window.to}`
  const previous = cache.get(key)
  let entry = previous
  if (!useCache || !entry || entry.expiresAt <= now) {
    let checkpoint = previous?.checkpoint
    for (const [id, item] of cache) {
      // A scan that starts later cannot rule out rows ending before its own window.
      const known = item.checkpoint
      if (id.startsWith(IB_WORK_DATA_SOURCE_ID + "|") && known && known.from <= window.from &&
          (!checkpoint || known.earliestStart > checkpoint.earliestStart)) checkpoint = known
      if (item.expiresAt <= now) cache.delete(id)
    }
    const next: CacheEntry = {
      expiresAt: now + CACHE_TTL_MS,
      rows: queryWorkSchedulePages(window, checkpoint).then(({ rows, earliestStart }) => {
        next.checkpoint = { from: window.from, earliestStart, readAt: now }
        return rows
      }).catch(error => {
        if (cache.get(key) === next) cache.delete(key)
        throw error
      }),
    }
    cache.set(key, next)
    if (cache.size > MAX_CACHE_ENTRIES) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined) cache.delete(oldest)
    }
    entry = next
  }
  const rows = (await entry.rows).filter(row => overlappingStart(row, requested) !== null)
  const removed = await cancelledIds(rows.map(eventIdOf))
  return rows.filter(row => !removed.has(eventIdOf(row)))
}

function scheduleFilter(to: number, previous?: Checkpoint): QueryDataSourceParameters["filter"] {
  const property = SCHEDULED_AT_PROPERTY
  const upper = { property, date: { on_or_before: new Date(to).toISOString() } }
  // Notion does not guarantee that a date lower bound compares the end of a range.
  // Bootstrap once, then include every known overlap and any newly extended older row.
  if (!previous) return upper
  // Allow for date-only values and rounded edit timestamps at the boundary.
  const earliest = new Date(previous.earliestStart - DAY_MS).toISOString()
  const edited = new Date(previous.readAt - DAY_MS).toISOString()
  return { and: [upper, { or: [
    { property, date: { on_or_after: earliest } },
    { timestamp: "last_edited_time", last_edited_time: { on_or_after: edited } },
  ] }] }
}

async function queryWorkSchedulePages(window: Bounds, previous?: Checkpoint) {
  const notion = getNotionClient()
  if (!notion) {
    throw new Error("NOTION_TOKEN is required to read IB_仕事 scheduled rows.")
  }

  const rows: PageObjectResponse[] = []
  let earliestStart = window.from
  const filter = scheduleFilter(window.to, previous)
  let cursor: string | undefined
  do {
    const response: QueryDataSourceResponse = await notion.dataSources.query({
      data_source_id: IB_WORK_DATA_SOURCE_ID,
      filter_properties: [SCHEDULED_AT_PROPERTY, TITLE_PROPERTY, TASK_TYPE_PROPERTY, CONTEXT_PROPERTY, "gcal_event_id"],
      filter,
      sorts: [{ property: SCHEDULED_AT_PROPERTY, direction: "ascending" }],
      page_size: 100,
      start_cursor: cursor,
    })
    for (const row of response.results) {
      if (!isFullPage(row)) continue
      const start = overlappingStart(row, window)
      if (start === null) continue
      earliestStart = Math.min(earliestStart, start)
      rows.push(row)
    }
    if (!response.has_more) break
    if (!response.next_cursor) throw new Error("Incomplete Notion schedule pagination")
    cursor = response.next_cursor
  } while (cursor)
  return { rows, earliestStart }
}

function toBusyInterval(page: PageObjectResponse): BusyInterval | null {
  const property = page.properties[SCHEDULED_AT_PROPERTY]
  if (!property || property.type !== "date" || !property.date?.start) return null
  // 打ち合わせ（名前が【打ち合わせ】で始まる行）は日を押さえない。時間は Google カレンダー側の
  // 打ち合わせの予定として、打ち合わせの空き枠を計算するときだけ使う。
  if (isMeetingRow(page)) return null
  // 終日の行は「その日を丸ごと押さえた」枠。仮押さえだけは上書き可能なソフトロックなので
  // busy にせず getNotionWorkTentativeDateKeys 側で「仮」として扱う。それ以外
  // （本予約 / スケジュール / 種別空欄）は終日 NG として busy に載せる。
  if (
    isEffectivelyAllDay(property.date.start, property.date.end) &&
    getTaskType(page) === TENTATIVE_TASK_TYPE
  ) {
    return null
  }

  const start = parseNotionDate(property.date.start, false)
  const end = property.date.end
    ? parseNotionDate(property.date.end, true)
    : endOfJstDay(start)

  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null
  if (start.getTime() >= end.getTime()) return null

  return {
    start: start.toISOString(),
    end: end.toISOString(),
    source: "notion_work",
  }
}

function getTitle(page: PageObjectResponse): string {
  const property = page.properties[TITLE_PROPERTY]
  if (!property || property.type !== "title") return ""
  return property.title.map((item) => item.plain_text).join("")
}

function isMeetingRow(page: PageObjectResponse): boolean {
  return isMeetingTitle(getTitle(page))
}

function isHomePrepRow(page: PageObjectResponse): boolean {
  const property = page.properties[CONTEXT_PROPERTY]
  const contexts = property?.type === "multi_select" ? property.multi_select.map((item) => item.name) : []
  return isHomePrepWork(getTitle(page), contexts)
}

function getTaskType(page: PageObjectResponse): string | null {
  const property = page.properties[TASK_TYPE_PROPERTY]
  if (!property) return null
  if (property.type === "select") return property.select?.name ?? null
  if (property.type === "status") return property.status?.name ?? null
  if (property.type === "multi_select") return property.multi_select.map((item) => item.name).join(",") || null
  if (property.type === "rich_text") return property.rich_text.map((item) => item.plain_text).join("").trim() || null
  return null
}

function hasTime(value: string): boolean {
  return value.includes("T")
}

// 「実施時間あり」は時刻の幅があることを指す。JST 0:00 から JST 0:00 までの日時型は
// 時刻情報を持たないので、日付型と同じ終日として扱う。予約フォーム由来の【仮キープ】が
// 00:00〜翌00:00 で入ってくるため、T の有無だけで判定すると仮キープが NG 日になる。
function isEffectivelyAllDay(start: string, end: string | null | undefined): boolean {
  if (!hasTime(start)) return true
  if (!end || !hasTime(end)) return false
  return isJstAllDayInterval(start, end)
}

// 終日レコードが覆う JST 日付を返す。日付型の end は当日を含み、日時型の end は
// 翌 0:00（排他）を指すので、後者は 1 日引いてから展開する。
function allDayDateKeys(start: string, end: string | null | undefined): string[] {
  const startKey = jstDateKey(parseNotionDate(start, false))
  const lastKey = end ? jstDateKey(new Date(parseNotionDate(end, true).getTime() - 1)) : startKey
  const keys: string[] = []
  for (let cursor = startKey; cursor <= lastKey; cursor = addDateKeyDays(cursor, 1)) keys.push(cursor)
  return keys
}

function parseNotionDate(value: string, endExclusive: boolean): Date {
  if (hasTime(value)) return new Date(value)
  const parsed = new Date(`${value}T00:00:00.000+09:00`)
  return endExclusive ? new Date(parsed.getTime() + DAY_MS) : parsed
}

function endOfJstDay(date: Date): Date {
  const jst = new Date(date.getTime() + JST_OFFSET_MS)
  return new Date(Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), jst.getUTCDate() + 1) - JST_OFFSET_MS)
}
