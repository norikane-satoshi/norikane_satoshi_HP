import { addDateKeyDays, jstDateKey } from "./meeting"

export const PUBLIC_AVAILABILITY_ROUTE = "/availability-calendar"

export type PublicAvailabilityBusySlot = {
  start: string
  end: string
}

export type PublicAvailabilityDayStatus = "available" | "busy" | "tentative"

export type PublicAvailabilityDay = {
  dateKey: string
  day: number
  inMonth: boolean
  isToday: boolean
  isTodayOrPast: boolean
  isBusy: boolean
  isTentative: boolean
  status: PublicAvailabilityDayStatus
}

export type PublicAvailabilityMonth = {
  month: string
  monthLabel: string
  prevMonth: string
  nextMonth: string
  range: {
    start: string
    end: string
    timeMin: string
    timeMax: string
  }
  days: PublicAvailabilityDay[]
  busyDateKeys: string[]
  tentativeDateKeys: string[]
}

export type PublicAvailabilityBlockMarker = {
  isStart: boolean
  isEnd: boolean
  isMiddle: boolean
}

type PublicAvailabilityBlockDay = {
  dateKey: string
  status: string
}

const MONTH_PATTERN = /^\d{4}-\d{2}$/
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/
function toDateKey(year: number, month: number, day: number): string {
  return [
    String(year).padStart(4, "0"),
    String(month).padStart(2, "0"),
    String(day).padStart(2, "0"),
  ].join("-")
}

function parseDateKey(dateKey: string): { year: number; month: number; day: number } {
  const [year = "0", month = "0", day = "0"] = dateKey.split("-")
  return { year: Number(year), month: Number(month), day: Number(day) }
}

function dateKeyFromUtcDate(date: Date): string {
  return toDateKey(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate())
}

function addMonths(month: string, months: number): string {
  const [year = "0", monthNumber = "1"] = month.split("-")
  const date = new Date(Date.UTC(Number(year), Number(monthNumber) - 1 + months, 1))
  return toDateKey(date.getUTCFullYear(), date.getUTCMonth() + 1, 1).slice(0, 7)
}

function daysInMonth(month: string): number {
  const [year = "0", monthNumber = "1"] = month.split("-")
  return new Date(Date.UTC(Number(year), Number(monthNumber), 0)).getUTCDate()
}

function dayOfWeek(dateKey: string): number {
  const { year, month, day } = parseDateKey(dateKey)
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay()
}

function normalizeMonth(month: string | null | undefined, now: Date): string {
  if (month && MONTH_PATTERN.test(month)) return month
  return jstDateKey(now).slice(0, 7)
}

function dateKeysForSlot(slot: PublicAvailabilityBusySlot): string[] {
  const instant = (value: string) => Date.parse(DATE_PATTERN.test(value) ? `${value}T00:00:00+09:00` : value)
  const start = instant(slot.start)
  const end = instant(slot.end)
  if (!(start < end)) return []

  // Both date-only and timed calendar intervals end exclusively.
  const last = jstDateKey(new Date(end - 1))
  const keys: string[] = []
  for (let key = jstDateKey(new Date(start)); key <= last; key = addDateKeyDays(key, 1)) keys.push(key)
  return keys
}

export function buildTentativeAvailabilityDateKeys(input: {
  tentative?: PublicAvailabilityBusySlot[]
  tentativeDateKeys?: string[]
}): string[] {
  const dateKeys = new Set(
    (input.tentativeDateKeys ?? []).filter((dateKey) => DATE_PATTERN.test(dateKey)),
  )

  for (const slot of input.tentative ?? []) {
    for (const dateKey of dateKeysForSlot(slot)) {
      dateKeys.add(dateKey)
    }
  }

  return Array.from(dateKeys).sort()
}

function monthLabel(month: string): string {
  const [year = "", monthNumber = ""] = month.split("-")
  return `${year}年${Number(monthNumber)}月`
}

function rangeForMonth(month: string): PublicAvailabilityMonth["range"] {
  const firstDateKey = `${month}-01`
  const lastDateKey = `${month}-${String(daysInMonth(month)).padStart(2, "0")}`
  const gridStart = addDateKeyDays(firstDateKey, -dayOfWeek(firstDateKey))
  const gridEnd = addDateKeyDays(lastDateKey, 6 - dayOfWeek(lastDateKey))
  const afterGridEnd = addDateKeyDays(gridEnd, 1)

  return {
    start: gridStart,
    end: afterGridEnd,
    timeMin: `${gridStart}T00:00:00.000+09:00`,
    timeMax: `${afterGridEnd}T00:00:00.000+09:00`,
  }
}

export function buildPublicAvailabilityMonth(input: {
  month?: string | null
  now?: Date
  busy?: PublicAvailabilityBusySlot[]
  bookings?: PublicAvailabilityBusySlot[]
  tentative?: PublicAvailabilityBusySlot[]
  tentativeDateKeys?: string[]
}): PublicAvailabilityMonth {
  const now = input.now ?? new Date()
  const month = normalizeMonth(input.month, now)
  const todayDateKey = jstDateKey(now)
  const range = rangeForMonth(month)
  const busyDateKeys = new Set<string>()
  const tentativeDateKeys = new Set(buildTentativeAvailabilityDateKeys(input))

  for (const slot of [...(input.busy ?? []), ...(input.bookings ?? [])]) {
    for (const dateKey of dateKeysForSlot(slot)) {
      busyDateKeys.add(dateKey)
    }
  }
  const days: PublicAvailabilityDay[] = []
  for (let cursor = range.start; cursor < range.end; cursor = addDateKeyDays(cursor, 1)) {
    if (!DATE_PATTERN.test(cursor)) break
    const { day } = parseDateKey(cursor)
    const isBusy = busyDateKeys.has(cursor)
    const isTentative = !isBusy && tentativeDateKeys.has(cursor)
    days.push({
      dateKey: cursor,
      day,
      inMonth: cursor.startsWith(month),
      isToday: cursor === todayDateKey,
      isTodayOrPast: cursor <= todayDateKey,
      isBusy,
      isTentative,
      status: isBusy ? "busy" : isTentative ? "tentative" : "available",
    })
  }

  return {
    month,
    monthLabel: monthLabel(month),
    prevMonth: addMonths(month, -1),
    nextMonth: addMonths(month, 1),
    range,
    days,
    busyDateKeys: Array.from(busyDateKeys).sort(),
    tentativeDateKeys: Array.from(tentativeDateKeys).sort(),
  }
}

export function buildPublicAvailabilityBlockMarkers(
  days: readonly PublicAvailabilityBlockDay[],
): Map<string, PublicAvailabilityBlockMarker> {
  const markers = new Map<string, PublicAvailabilityBlockMarker>()
  const daysByDateKey = new Map(days.map((day) => [day.dateKey, day]))

  for (const day of days) {
    if (!day || day.status === "available") continue

    const weekday = dayOfWeek(day.dateKey)
    const previous = daysByDateKey.get(addDateKeyDays(day.dateKey, -1))
    const next = daysByDateKey.get(addDateKeyDays(day.dateKey, 1))
    const sameAsPrevious = weekday !== 0 && previous?.status === day.status
    const sameAsNext = weekday !== 6 && next?.status === day.status

    markers.set(day.dateKey, {
      isStart: !sameAsPrevious,
      isEnd: !sameAsNext,
      isMiddle: sameAsPrevious && sameAsNext,
    })
  }

  return markers
}
