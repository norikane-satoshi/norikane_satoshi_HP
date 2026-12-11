import { isHomePrepWork, isMeetingTitle } from "@/lib/booking/domain/meeting"
import {
  getNotionClient,
  IB_WORK_DATA_SOURCE_ID,
} from "@/lib/notion/server/client"

import type {
  PageObjectResponse,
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
const MAX_QUERY_PAGES = 10

type BusyInterval = {
  start: string
  end: string
  source: "notion_work"
}

type CacheEntry = {
  expiresAt: number
  value: BusyInterval[]
}

const cache = new Map<string, CacheEntry>()

export function clearNotionWorkScheduleBusyCacheForTests() {
  cache.clear()
}

export async function getNotionWorkScheduleBusyIntervals(args: {
  from: string
  to: string
}): Promise<BusyInterval[]> {
  const cacheKey = `${args.from}|${args.to}|${IB_WORK_DATA_SOURCE_ID}`
  const now = Date.now()
  const cached = cache.get(cacheKey)
  if (cached && cached.expiresAt > now) return cached.value

  const notion = getNotionClient()
  if (!notion) {
    throw new Error("NOTION_TOKEN is required to read IB_仕事 scheduled rows.")
  }

  const from = new Date(args.from)
  const to = new Date(args.to)
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from.getTime() >= to.getTime()) {
    return []
  }

  const results = await queryWorkSchedulePages(args.to)

  const intervals = results
    .map(toBusyInterval)
    .filter((interval): interval is BusyInterval => interval !== null)
    .filter((interval) => overlaps(interval, from, to))

  const writeTime = Date.now()
  for (const [key, entry] of cache) {
    if (entry.expiresAt <= writeTime) cache.delete(key)
  }
  cache.set(cacheKey, {
    expiresAt: now + CACHE_TTL_MS,
    value: intervals,
  })
  if (cache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value
    if (oldestKey !== undefined) cache.delete(oldestKey)
  }

  return intervals
}

export async function getNotionWorkTentativeDateKeys(args: {
  from: string
  to: string
}): Promise<string[]> {
  const notion = getNotionClient()
  if (!notion) {
    throw new Error("NOTION_TOKEN is required to read IB_仕事 scheduled rows.")
  }

  const fromKey = args.from.slice(0, 10)
  const toKey = args.to.slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fromKey) || !/^\d{4}-\d{2}-\d{2}$/.test(toKey) || fromKey >= toKey) {
    return []
  }

  return collectTentativeDateKeys(await queryWorkSchedulePages(args.to), fromKey, toKey)
}

/**
 * What keeps a day from meetings: the same busy and 仮 days as for work bookings, except that
 * home prep rows (文脈 ホーム and 仕込み in the name) are left out. Not cached: read once per picker.
 */
export async function getNotionMeetingBlocks(args: {
  from: string
  to: string
}): Promise<{ busy: BusyInterval[]; tentativeDateKeys: string[] }> {
  const from = new Date(args.from)
  const to = new Date(args.to)
  const rows = (await queryWorkSchedulePages(args.to)).filter((row) => !isHomePrepRow(row))
  return {
    busy: rows
      .map(toBusyInterval)
      .filter((interval): interval is BusyInterval => interval !== null)
      .filter((interval) => overlaps(interval, from, to)),
    tentativeDateKeys: collectTentativeDateKeys(rows, args.from.slice(0, 10), args.to.slice(0, 10)),
  }
}

function collectTentativeDateKeys(rows: PageObjectResponse[], fromKey: string, toKey: string): string[] {
  const dateKeys = new Set<string>()
  for (const row of rows) {
    if (getTaskType(row) !== TENTATIVE_TASK_TYPE || isMeetingRow(row)) continue
    const property = row.properties[SCHEDULED_AT_PROPERTY]
    if (!property || property.type !== "date" || !property.date?.start) continue
    if (!isEffectivelyAllDay(property.date.start, property.date.end)) continue

    for (const cursor of allDayDateKeys(property.date.start, property.date.end)) {
      if (cursor >= fromKey && cursor < toKey) dateKeys.add(cursor)
    }
  }

  return Array.from(dateKeys).sort()
}

function isFullPage(row: QueryDataSourceResponse["results"][number]): row is PageObjectResponse {
  return "properties" in row
}

async function queryWorkSchedulePages(to: string): Promise<PageObjectResponse[]> {
  const notion = getNotionClient()
  if (!notion) {
    throw new Error("NOTION_TOKEN is required to read IB_仕事 scheduled rows.")
  }

  const results: PageObjectResponse[] = []
  let cursor: string | undefined
  for (let i = 0; i < MAX_QUERY_PAGES; i += 1) {
    const response: QueryDataSourceResponse = await notion.dataSources.query({
      data_source_id: IB_WORK_DATA_SOURCE_ID,
      filter: {
        property: SCHEDULED_AT_PROPERTY,
        date: { on_or_before: to },
      },
      sorts: [{ property: SCHEDULED_AT_PROPERTY, direction: "ascending" }],
      page_size: 100,
      start_cursor: cursor,
    })

    for (const row of response.results) {
      if (isFullPage(row)) results.push(row)
    }
    if (!response.has_more || !response.next_cursor) break
    cursor = response.next_cursor
  }
  return results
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

const JST_MIDNIGHT = /T00:00(:00(\.000)?)?\+09:00$/

// 「実施時間あり」は時刻の幅があることを指す。JST 0:00 から JST 0:00 までの日時型は
// 時刻情報を持たないので、日付型と同じ終日として扱う。予約フォーム由来の【仮キープ】が
// 00:00〜翌00:00 で入ってくるため、T の有無だけで判定すると仮キープが NG 日になる。
function isEffectivelyAllDay(start: string, end: string | null | undefined): boolean {
  if (!hasTime(start)) return true
  if (!end || !hasTime(end)) return false
  if (!JST_MIDNIGHT.test(start) || !JST_MIDNIGHT.test(end)) return false
  return new Date(end).getTime() > new Date(start).getTime()
}

// 終日レコードが覆う JST 日付を返す。日付型の end は当日を含み、日時型の end は
// 翌 0:00（排他）を指すので、後者は 1 日引いてから展開する。
function allDayDateKeys(start: string, end: string | null | undefined): string[] {
  const startKey = start.slice(0, 10)
  let lastKey = startKey
  if (end) lastKey = hasTime(end) ? addDays(end.slice(0, 10), -1) : end.slice(0, 10)
  if (lastKey < startKey) lastKey = startKey
  const keys: string[] = []
  for (let cursor = startKey; cursor <= lastKey; cursor = addDays(cursor, 1)) keys.push(cursor)
  return keys
}

function addDays(dateKey: string, days: number): string {
  const [year = "0", month = "1", day = "1"] = dateKey.split("-")
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day) + days))
  return [
    String(date.getUTCFullYear()).padStart(4, "0"),
    String(date.getUTCMonth() + 1).padStart(2, "0"),
    String(date.getUTCDate()).padStart(2, "0"),
  ].join("-")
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

function overlaps(interval: BusyInterval, from: Date, to: Date): boolean {
  const start = new Date(interval.start)
  const end = new Date(interval.end)
  return start.getTime() < to.getTime() && end.getTime() > from.getTime()
}
