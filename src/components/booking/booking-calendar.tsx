"use client"

import FullCalendar from "@fullcalendar/react"
import dayGridPlugin from "@fullcalendar/daygrid"
import interactionPlugin, { type DateClickArg, type EventResizeDoneArg } from "@fullcalendar/interaction"
import jaLocale from "@fullcalendar/core/locales/ja"
import type {
  AllowFunc,
  DayCellContentArg,
  DayCellMountArg,
  EventContentArg,
  EventClickArg,
  EventDropArg,
  EventInput,
  EventMountArg,
  EventSourceFuncArg,
} from "@fullcalendar/core"
import { format } from "date-fns"
import { Clock3, Lock } from "lucide-react"
import { useRouter } from "next/navigation"
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react"

import { mapErrorCodeToJa } from "@/lib/booking/domain/api-schema"
import {
  bookingDateRangeToSelection,
  formatBookingDateSelection,
  normalizeBookingDateKeys,
  type BookingDateRange,
  type BookingDateSelection,
  type BookingSlot,
} from "@/lib/booking/domain/form-schema"
import {
  buildPublicAvailabilityBlockMarkers,
  type PublicAvailabilityDayStatus,
} from "@/lib/booking/domain/public-availability"

type TeamOption = {
  id: string
  name: string
  members: { userId: string; name: string | null; email: string | null }[]
}

type BookingVisualBlockStatus = Exclude<PublicAvailabilityDayStatus, "available"> | "candidate"

type BusySlot = {
  start: string
  end: string
  bufferHours?: number | null
  bufferBeforeHours?: number | null
  bufferAfterHours?: number | null
  summary?: string | null
  source?: "google_calendar" | "notion_work"
}

type BookingFromApi = {
  id: string
  bookingGroupId: string
  customerUserId: string
  start: string
  end: string
  title: string
  status: BookingStatus | string
  bufferBeforeHours: number
  bufferAfterHours: number
}

type FreeBusyResponse = {
  busy?: BusySlot[]
  bookings?: BookingFromApi[]
  tentativeDateKeys?: string[]
  code?: string
}

type CachedRange = {
  teamId: string | null
  startMs: number
  endMs: number
  data: FreeBusyResponse
  fetchedAt: number
}

declare global {
  interface Window {
    __bookingTimeToLockVisibleMs?: number
  }
}

type BookingStatus = "CONFIRMED"

type BusyEventProps = {
  kind: "busy"
  label: string
  status?: BookingStatus
  bookingId?: string
  bookingGroupId?: string
  customerUserId?: string
  projectTitle?: string
  canView?: boolean
  canEdit?: boolean
  lockedDate?: boolean
  source?: BusySlot["source"]
}

type BufferEventProps = {
  kind: "buffer"
  side?: "before" | "after"
  bookingId?: string
  bookingGroupId?: string
  bookingStart?: string
  bookingEnd?: string
  canEdit?: boolean
}

type AvailabilityEventProps = {
  kind: "availability"
  availabilityStatus: Exclude<PublicAvailabilityDayStatus, "available">
  blockStartDateKey: string
  blockEndDateKey: string
  lockedDate: boolean
}

type AnyEventProps = {
  kind?: "busy" | "buffer" | "availability"
  label?: string
  status?: BookingStatus
  bookingId?: string
  bookingGroupId?: string
  customerUserId?: string
  projectTitle?: string
  canView?: boolean
  canEdit?: boolean
  side?: "before" | "after"
  bookingStart?: string
  bookingEnd?: string
  lockedDate?: boolean
  source?: BusySlot["source"]
  availabilityStatus?: AvailabilityEventProps["availabilityStatus"]
  blockStartDateKey?: string
  blockEndDateKey?: string
}

type BufferEdgeAllowProps = Pick<AnyEventProps, "side" | "bookingStart" | "bookingEnd">

type BufferEdgeAllowSpan = {
  start: Date
  end: Date
}

export function shouldAllowBufferEdge(
  props: BufferEdgeAllowProps | undefined,
  span: BufferEdgeAllowSpan,
  isCalendarAdmin: boolean,
) {
  if (!isCalendarAdmin) return false
  if (props?.side === "before" && props.bookingStart) {
    return span.end.getTime() === new Date(props.bookingStart).getTime()
  }
  if (props?.side === "after" && props.bookingEnd) {
    return span.start.getTime() === new Date(props.bookingEnd).getTime()
  }
  return true
}

type ModeKind = "normal" | "adjust"

type AdminMoveConfirmState = {
  bookingId: string
  bookingGroupId: string
  projectTitle: string
  oldStart: string
  oldEnd: string
  newStart: string
  newEnd: string
} | null

const BOOKING_BUFFER_HOURS = 1

function toDateKey(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, "0")
  const day = String(date.getDate()).padStart(2, "0")
  return `${year}-${month}-${day}`
}

const tokyoDateFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
})

function toTokyoDateKey(date = new Date()): string {
  const parts = tokyoDateFormatter.formatToParts(date)
  const year = parts.find((part) => part.type === "year")?.value
  const month = parts.find((part) => part.type === "month")?.value
  const day = parts.find((part) => part.type === "day")?.value
  if (!year || !month || !day) return toDateKey(date)
  return `${year}-${month}-${day}`
}

export function isDateKeyTodayOrPast(dateKey: string, todayDateKey = toTokyoDateKey()): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(dateKey) && dateKey <= todayDateKey
}

function hasTimePart(value: string): boolean {
  return /T\d{2}:\d{2}/.test(value)
}

function isFullDayBusySlot(slot: BusySlot): boolean {
  if (!hasTimePart(slot.start) || !hasTimePart(slot.end)) return true

  const start = new Date(slot.start)
  const end = new Date(slot.end)
  const startsAtMidnight = start.getHours() === 0 && start.getMinutes() === 0
  const endsAtMidnight = end.getHours() === 0 && end.getMinutes() === 0
  const durationMs = end.getTime() - start.getTime()

  return startsAtMidnight && endsAtMidnight && durationMs >= 24 * 60 * 60 * 1000
}

function resolveBusyBufferHours(slot: BusySlot): { before: number; after: number } {
  const before = slot.bufferBeforeHours ?? slot.bufferHours ?? BOOKING_BUFFER_HOURS
  const after = slot.bufferAfterHours ?? slot.bufferHours ?? BOOKING_BUFFER_HOURS
  return { before, after }
}

function dateKeysForBusySlot(slot: BusySlot): string[] {
  const start = new Date(slot.start)
  const end = new Date(slot.end)
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end.getTime() <= start.getTime()) return []
  const inclusiveEnd = new Date(end.getTime() - 1)
  const startKey = toTokyoDateKey(start)
  const lastKey = toTokyoDateKey(inclusiveEnd)
  const keys: string[] = []
  for (let cursor = startKey; cursor <= lastKey; cursor = addDaysToDateKey(cursor, 1)) {
    keys.push(cursor)
  }
  return keys
}

function addDaysToDateKey(dateKey: string, days: number): string {
  const [year = 0, month = 1, day = 1] = dateKey.split("-").map(Number)
  const date = new Date(Date.UTC(year, month - 1, day + days))
  return [
    String(date.getUTCFullYear()).padStart(4, "0"),
    String(date.getUTCMonth() + 1).padStart(2, "0"),
    String(date.getUTCDate()).padStart(2, "0"),
  ].join("-")
}

// 既存予定が入っている日は予約不可。時間指定の本予約も、実施時間を持たない終日の押さえも
// 「その日は埋まっている」を意味するので、busy はすべて日付ロックへ変換する。仮押さえは
// busy ではなく tentativeDateKeys で届くため、ここでロックされることはない。
export function getLockedDateKeys(data: FreeBusyResponse, includeBookings = false): string[] {
  const keys = new Set<string>()
  for (const slot of data.busy ?? []) {
    for (const dateKey of dateKeysForBusySlot(slot)) {
      keys.add(dateKey)
    }
  }
  if (includeBookings) {
    for (const booking of data.bookings ?? []) {
      for (const dateKey of dateKeysForBusySlot(booking)) {
        keys.add(dateKey)
      }
    }
  }
  return Array.from(keys).sort()
}

function getTentativeDateKeys(data: FreeBusyResponse, lockedDateKeys: readonly string[]): string[] {
  const locked = new Set(lockedDateKeys)
  return Array.from(new Set(
    (data.tentativeDateKeys ?? []).filter((dateKey) => (
      /^\d{4}-\d{2}-\d{2}$/.test(dateKey) && !locked.has(dateKey)
    )),
  )).sort()
}

function toLockedDateEvent(dateKey: string): EventInput {
  return {
    id: `notion-work-lock-${dateKey}`,
    title: "",
    start: dateKey,
    allDay: true,
    display: "block",
    classNames: ["booking-calendar__busy", "booking-calendar__date-lock"],
    editable: false,
    startEditable: false,
    durationEditable: false,
    extendedProps: {
      kind: "busy",
      label: "",
      canEdit: false,
      lockedDate: true,
      source: "notion_work",
    } satisfies BusyEventProps,
  }
}

function toAvailabilityBlockEvent(input: {
  status: AvailabilityEventProps["availabilityStatus"]
  startDateKey: string
  endDateKey: string
}): EventInput {
  const extendedProps: AvailabilityEventProps = {
    kind: "availability",
    availabilityStatus: input.status,
    blockStartDateKey: input.startDateKey,
    blockEndDateKey: input.endDateKey,
    lockedDate: input.status === "busy",
  }
  return {
    id: `availability-${input.status}-${input.startDateKey}-${input.endDateKey}`,
    title: "",
    start: input.startDateKey,
    end: addDaysToDateKey(input.endDateKey, 1),
    allDay: true,
    display: "block",
    classNames: [
      "booking-calendar__availability-block",
      `booking-calendar__availability-block--${input.status}`,
    ],
    editable: false,
    startEditable: false,
    durationEditable: false,
    extendedProps,
  }
}

export function buildBookingAvailabilityBlockEvents(
  data: FreeBusyResponse,
  rangeStart: Date,
  rangeEnd: Date,
): EventInput[] {
  const lockedDateKeys = getLockedDateKeys(data, true)
  const locked = new Set(lockedDateKeys)
  const tentative = new Set(getTentativeDateKeys(data, lockedDateKeys))
  const days: { dateKey: string; status: PublicAvailabilityDayStatus }[] = []
  const cursor = new Date(rangeStart)

  while (cursor.getTime() < rangeEnd.getTime()) {
    const dateKey = toDateKey(cursor)
    days.push({
      dateKey,
      status: locked.has(dateKey) ? "busy" : tentative.has(dateKey) ? "tentative" : "available",
    })
    cursor.setDate(cursor.getDate() + 1)
  }

  const markers = buildPublicAvailabilityBlockMarkers(days)
  const events: EventInput[] = []
  for (let index = 0; index < days.length; index += 1) {
    const day = days[index]
    const marker = day ? markers.get(day.dateKey) : undefined
    if (!day || day.status === "available" || !marker?.isStart) continue

    let endIndex = index
    while (endIndex < days.length - 1 && !markers.get(days[endIndex]!.dateKey)?.isEnd) {
      endIndex += 1
    }
    events.push(toAvailabilityBlockEvent({
      status: day.status,
      startDateKey: day.dateKey,
      endDateKey: days[endIndex]!.dateKey,
    }))
    index = endIndex
  }

  return events
}

function toBookingEvent(
  booking: BookingFromApi,
  viewerUserId: string,
  isCalendarAdmin: boolean,
  teamMemberUserIds: string[],
): EventInput {
  const label = `${format(new Date(booking.start), "HH:mm")}-${format(new Date(booking.end), "HH:mm")}`
  const status = (booking.status as BusyEventProps["status"]) ?? "CONFIRMED"
  const isOwner = booking.customerUserId === viewerUserId
  const isTeamMember = teamMemberUserIds.includes(booking.customerUserId)
  const canView = isCalendarAdmin || isOwner || isTeamMember
  const canEdit = isCalendarAdmin || isOwner
  // Only the calendar admin can move a confirmed booking (by dragging it to another day).
  const isCalendarEditable = isCalendarAdmin && status === "CONFIRMED"
  const extendedProps: BusyEventProps = {
    kind: "busy",
    label,
    status,
    bookingId: booking.id,
    bookingGroupId: booking.bookingGroupId,
    customerUserId: booking.customerUserId,
    projectTitle: booking.title,
    canView,
    canEdit,
  }
  return {
    id: `booking-${booking.id}`,
    title: label,
    start: booking.start,
    end: booking.end,
    allDay: false,
    display: "block",
    classNames: [
      "booking-calendar__booking-event",
      "booking-calendar__booking-event--confirmed",
      canView ? "booking-calendar__booking-event--clickable" : "",
    ].filter(Boolean),
    editable: isCalendarEditable,
    startEditable: isCalendarEditable,
    durationEditable: isCalendarEditable,
    extendedProps,
  }
}

export function shouldConfirmAdminMove(
  props: {
    kind?: "busy" | "buffer" | "availability"
    status?: BookingStatus
    bookingGroupId?: string
    customerUserId?: string
    projectTitle?: string
  },
  viewerUserId: string,
  isCalendarAdmin: boolean,
): boolean {
  return Boolean(
    props.kind === "busy" &&
    isCalendarAdmin &&
    props.status === "CONFIRMED" &&
    props.bookingGroupId &&
    props.projectTitle &&
    props.customerUserId !== undefined &&
    props.customerUserId !== viewerUserId,
  )
}

async function fetchFreeBusy(
  start: string,
  end: string,
  teamId: string | null,
  refresh = false,
  includeTentative = false,
): Promise<FreeBusyResponse> {
  const params = new URLSearchParams({
    start,
    end,
  })
  if (teamId) params.set("teamId", teamId)
  if (refresh) params.set("refresh", String(Date.now()))
  if (includeTentative) params.set("includeTentative", "true")
  const response = await fetch(`/api/calendar/free-busy?${params.toString()}`)

  if (!response.ok) {
    if (response.status === 401 || response.status === 503) {
      return (await response.json().catch(() => ({ busy: [], bookings: [] }))) as FreeBusyResponse
    }
    throw new Error(`free-busy request failed: ${response.status}`)
  }

  return (await response.json()) as FreeBusyResponse
}

function toTime(value: string | Date): number {
  return value instanceof Date ? value.getTime() : new Date(value).getTime()
}

function overlapsRange(item: { start: string; end: string }, startMs: number, endMs: number): boolean {
  return toTime(item.start) < endMs && toTime(item.end) > startMs
}

function dateKeyOverlapsRange(dateKey: string, startMs: number, endMs: number): boolean {
  const dateStartMs = new Date(`${dateKey}T00:00:00+09:00`).getTime()
  return Number.isFinite(dateStartMs) && dateStartMs < endMs && dateStartMs + 24 * 60 * 60 * 1000 > startMs
}

function filterResponseToRange(data: FreeBusyResponse, startMs: number, endMs: number): FreeBusyResponse {
  return {
    busy: (data.busy ?? []).filter((slot) => overlapsRange(slot, startMs, endMs)),
    bookings: (data.bookings ?? []).filter((booking) => overlapsRange(booking, startMs, endMs)),
    tentativeDateKeys: (data.tentativeDateKeys ?? []).filter((dateKey) => dateKeyOverlapsRange(dateKey, startMs, endMs)),
    code: data.code,
  }
}

function mergeResponses(responses: FreeBusyResponse[], startMs: number, endMs: number): FreeBusyResponse {
  const busy = new Map<string, BusySlot>()
  const bookings = new Map<string, BookingFromApi>()
  const tentativeDateKeys = new Set<string>()
  let code: string | undefined

  for (const response of responses) {
    const filtered = filterResponseToRange(response, startMs, endMs)
    code ??= filtered.code
    for (const slot of filtered.busy ?? []) {
      busy.set(
        `${slot.start}|${slot.end}|${slot.bufferHours ?? ""}|${slot.bufferBeforeHours ?? ""}|${slot.bufferAfterHours ?? ""}`,
        slot,
      )
    }
    for (const booking of filtered.bookings ?? []) {
      bookings.set(booking.id, booking)
    }
    for (const dateKey of filtered.tentativeDateKeys ?? []) {
      tentativeDateKeys.add(dateKey)
    }
  }

  return {
    busy: Array.from(busy.values()),
    bookings: Array.from(bookings.values()),
    tentativeDateKeys: Array.from(tentativeDateKeys).sort(),
    code,
  }
}

function missingRanges(startMs: number, endMs: number, cachedRanges: CachedRange[]): { startMs: number; endMs: number }[] {
  const ranges = cachedRanges
    .filter((range) => range.startMs < endMs && range.endMs > startMs)
    .sort((a, b) => a.startMs - b.startMs)
  const missing: { startMs: number; endMs: number }[] = []
  let cursor = startMs

  for (const range of ranges) {
    if (range.startMs > cursor) {
      missing.push({ startMs: cursor, endMs: Math.min(range.startMs, endMs) })
    }
    cursor = Math.max(cursor, range.endMs)
    if (cursor >= endMs) break
  }
  if (cursor < endMs) missing.push({ startMs: cursor, endMs })

  return missing
}

function formatRange(start: string, end: string): string {
  const startDate = new Date(start)
  const endDate = new Date(end)
  return `${startDate.toLocaleString("ja-JP", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  })} - ${endDate.toLocaleTimeString("ja-JP", {
    hour: "2-digit",
    minute: "2-digit",
  })}`
}

function rangesOverlap(start: Date, end: Date, otherStart: string, otherEnd: string): boolean {
  return start.getTime() < new Date(otherEnd).getTime() && end.getTime() > new Date(otherStart).getTime()
}

function toBufferMs(hours: number): number {
  return Math.max(0, hours) * 60 * 60 * 1000
}

type BookingCalendarProps = {
  viewerUserId: string
  viewerEmail: string
  isCalendarAdmin: boolean
  teamMemberUserIds: string[]
  initialSlots?: { start: string; end: string }[]
  initialBusy?: BusySlot[]
  initialBookings?: BookingFromApi[]
  initialTentativeDateKeys?: string[]
  initialRange?: { start: string; end: string }
  projectTitle?: string
  adjustRequestKey?: number
  resetRequestKey?: number
  remoteRefreshRequestKey?: number
  focusSlot?: BookingSlot | null
  initialDateSelection?: BookingDateSelection | null
  initialDateRange?: BookingDateRange | null
  teams?: TeamOption[]
  selectedTeamId?: string | null
  onSelectedTeamIdChange?: (teamId: string | null) => void
  monthSkeleton?: ReactNode
  showAvailabilityStatusBlocks?: boolean
  onCommit: (input: { slots: { start: string; end: string }[]; requestedDateSelection?: BookingDateSelection | null }) => void
  onCodeChange?: (code: string | null) => void
}

function normalizeDateSelection(selection: BookingDateSelection | null | undefined): BookingDateSelection | null {
  const dates = normalizeBookingDateKeys(selection?.dates ?? [])
  return dates.length > 0 ? { dates } : null
}

export function BookingCalendar({
  viewerUserId,
  viewerEmail,
  isCalendarAdmin,
  teamMemberUserIds,
  initialSlots = [],
  initialBusy = [],
  initialBookings = [],
  initialTentativeDateKeys = [],
  initialRange,
  projectTitle,
  adjustRequestKey = 0,
  resetRequestKey = 0,
  remoteRefreshRequestKey = 0,
  focusSlot = null,
  initialDateSelection = null,
  initialDateRange = null,
  teams = [],
  selectedTeamId = null,
  onSelectedTeamIdChange,
  monthSkeleton,
  showAvailabilityStatusBlocks = false,
  onCommit,
  onCodeChange,
}: BookingCalendarProps) {
  const initialDateSelectionState = normalizeDateSelection(
    initialDateSelection ?? (initialDateRange ? bookingDateRangeToSelection(initialDateRange) : null),
  )
  const initialDateSelectionSignature = initialDateSelectionState?.dates.join("||") ?? ""
  const [isFullCalendarReady, setIsFullCalendarReady] = useState(false)
  const [isMonthSkeletonMounted, setIsMonthSkeletonMounted] = useState(() => Boolean(monthSkeleton))
  const [isMonthSkeletonFading, setIsMonthSkeletonFading] = useState(false)
  const [selectedMonthDate, setSelectedMonthDate] = useState<string | null>(() => {
    if (initialDateSelectionState?.dates[0]) return initialDateSelectionState.dates[0]
    const firstSlot = initialSlots[0]
    return firstSlot ? toDateKey(new Date(firstSlot.start)) : null
  })
  const [selectedDateSelection, setSelectedDateSelection] = useState<BookingDateSelection | null>(initialDateSelectionState)
  const [lockedDateKeys, setLockedDateKeys] = useState<string[]>(() => getLockedDateKeys(
    { busy: initialBusy, bookings: initialBookings },
    showAvailabilityStatusBlocks,
  ))
  const [tentativeDateKeys, setTentativeDateKeys] = useState<string[]>(() => {
    const initialLockedDateKeys = getLockedDateKeys(
      { busy: initialBusy, bookings: initialBookings },
      showAvailabilityStatusBlocks,
    )
    return getTentativeDateKeys({ tentativeDateKeys: initialTentativeDateKeys }, initialLockedDateKeys)
  })
  const [modeKind, setModeKind] = useState<ModeKind>("normal")
  const [adminMoveConfirm, setAdminMoveConfirm] = useState<AdminMoveConfirmState>(null)
  const router = useRouter()
  const calendarRef = useRef<FullCalendar | null>(null)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const fullCalendarViewMountedRef = useRef(false)
  const fullCalendarEventsSettledRef = useRef(false)
  const fullCalendarReadyFrameRef = useRef<number | null>(null)
  const lockVisibleMeasuredRef = useRef(false)
  const fetchedRef = useRef<CachedRange[]>(
    initialRange
      ? [{
          teamId: null,
          startMs: toTime(initialRange.start),
          endMs: toTime(initialRange.end),
          data: { busy: initialBusy, bookings: initialBookings, tentativeDateKeys: initialTentativeDateKeys },
          fetchedAt: 0,
        }]
      : [],
  )
  const prefetchingRangesRef = useRef<Set<string>>(new Set())
  const refreshingRangesRef = useRef<Set<string>>(new Set())
  const calendarLoadingCountRef = useRef(0)
  const calendarLoadingDelayRef = useRef<number | null>(null)
  const lastEmittedCodeRef = useRef<string | null>(null)
  const [isCalendarLoading, setIsCalendarLoading] = useState(false)

  const beginCalendarLoading = useCallback(() => {
    calendarLoadingCountRef.current += 1
    if (calendarLoadingCountRef.current !== 1) return
    calendarLoadingDelayRef.current = window.setTimeout(() => {
      calendarLoadingDelayRef.current = null
      if (calendarLoadingCountRef.current > 0) setIsCalendarLoading(true)
    }, 150)
  }, [])

  const finishCalendarLoading = useCallback(() => {
    calendarLoadingCountRef.current = Math.max(0, calendarLoadingCountRef.current - 1)
    if (calendarLoadingCountRef.current !== 0) return
    if (calendarLoadingDelayRef.current !== null) {
      window.clearTimeout(calendarLoadingDelayRef.current)
      calendarLoadingDelayRef.current = null
    }
    setIsCalendarLoading(false)
  }, [])

  useEffect(() => () => {
    if (calendarLoadingDelayRef.current !== null) window.clearTimeout(calendarLoadingDelayRef.current)
  }, [])

  const markLockVisible = useCallback(() => {
    if (lockVisibleMeasuredRef.current) return
    lockVisibleMeasuredRef.current = true
    const value = Math.round(performance.now())
    performance.mark("booking-lock-visible")
    window.__bookingTimeToLockVisibleMs = value
    rootRef.current?.setAttribute("data-lock-visible-ms", String(value))
    console.info(`[booking] time-to-lock-visible=${value}ms`)
  }, [])

  useEffect(() => {
    if (lockedDateKeys.length === 0) return
    markLockVisible()
  }, [lockedDateKeys.length, markLockVisible])

  const [actionError, setActionError] = useState<string | null>(null)
  const restoredInitialDateSelectionSignatureRef = useRef(initialDateSelectionSignature)

  const markFullCalendarReadyIfSettled = useCallback(() => {
    if (
      isFullCalendarReady ||
      !fullCalendarViewMountedRef.current ||
      !fullCalendarEventsSettledRef.current
    ) {
      return
    }
    if (fullCalendarReadyFrameRef.current !== null) return
    fullCalendarReadyFrameRef.current = window.requestAnimationFrame(() => {
      fullCalendarReadyFrameRef.current = null
      setIsFullCalendarReady(true)
    })
  }, [isFullCalendarReady])

  useEffect(() => {
    return () => {
      if (fullCalendarReadyFrameRef.current !== null) {
        window.cancelAnimationFrame(fullCalendarReadyFrameRef.current)
        // Forget the cancelled frame, or a remount (React's dev double mount) never schedules another.
        fullCalendarReadyFrameRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    if (isFullCalendarReady || !monthSkeleton) return
    const frame = window.requestAnimationFrame(() => {
      setIsMonthSkeletonMounted(true)
      setIsMonthSkeletonFading(false)
    })
    return () => window.cancelAnimationFrame(frame)
  }, [isFullCalendarReady, monthSkeleton])

  useEffect(() => {
    if (!isFullCalendarReady || !isMonthSkeletonMounted) return
    let timeout: number | null = null
    const frame = window.requestAnimationFrame(() => {
      setIsMonthSkeletonFading(true)
      timeout = window.setTimeout(() => {
        setIsMonthSkeletonMounted(false)
      }, 150)
    })
    return () => {
      window.cancelAnimationFrame(frame)
      if (timeout !== null) window.clearTimeout(timeout)
    }
  }, [isFullCalendarReady, isMonthSkeletonMounted])

  useEffect(() => {
    if (!initialDateSelectionSignature) {
      restoredInitialDateSelectionSignatureRef.current = ""
      return
    }
    if (selectedDateSelection || restoredInitialDateSelectionSignatureRef.current === initialDateSelectionSignature) return
    restoredInitialDateSelectionSignatureRef.current = initialDateSelectionSignature
    const dates = initialDateSelectionSignature.split("||")
    // Restores persisted date-request props after hydration.
    setSelectedDateSelection({ dates })
    setSelectedMonthDate(dates[0] ?? null)
  }, [initialDateSelectionSignature, selectedDateSelection])

  const refreshRemoteEventsFromCache = useCallback(() => {
    calendarRef.current?.getApi().getEventSourceById("remote-events")?.refetch()
  }, [])

  const upsertFetchedRange = useCallback((
    teamId: string | null,
    startMs: number,
    endMs: number,
    data: FreeBusyResponse,
  ) => {
    fetchedRef.current = [
      ...fetchedRef.current.filter((range) => !(range.teamId === teamId && range.startMs === startMs && range.endMs === endMs)),
      { teamId, startMs, endMs, data, fetchedAt: Date.now() },
    ]
  }, [])

  const refreshCachedRangeInBackground = useCallback((startMs: number, endMs: number, teamId: string | null) => {
    const key = `${teamId ?? "self"}:${startMs}:${endMs}`
    if (refreshingRangesRef.current.has(key)) return
    refreshingRangesRef.current.add(key)
    beginCalendarLoading()
    void fetchFreeBusy(
      new Date(startMs).toISOString(),
      new Date(endMs).toISOString(),
      teamId,
      true,
      showAvailabilityStatusBlocks,
    )
      .then((data) => {
        upsertFetchedRange(teamId, startMs, endMs, data)
        refreshRemoteEventsFromCache()
      })
      .finally(() => {
        refreshingRangesRef.current.delete(key)
        finishCalendarLoading()
      })
  }, [beginCalendarLoading, finishCalendarLoading, refreshRemoteEventsFromCache, showAvailabilityStatusBlocks, upsertFetchedRange])

  const prefetchRangeWhenIdle = useCallback((startMs: number, endMs: number, teamId: string | null) => {
    const key = `${teamId ?? "self"}:${startMs}:${endMs}`
    if (prefetchingRangesRef.current.has(key)) return
    if (missingRanges(startMs, endMs, fetchedRef.current.filter((range) => range.teamId === teamId)).length === 0) return
    prefetchingRangesRef.current.add(key)
    const run = () => {
      void fetchFreeBusy(
        new Date(startMs).toISOString(),
        new Date(endMs).toISOString(),
        teamId,
        false,
        showAvailabilityStatusBlocks,
      )
        .then((data) => {
          upsertFetchedRange(teamId, startMs, endMs, data)
        })
        .finally(() => {
          prefetchingRangesRef.current.delete(key)
        })
    }
    if ("requestIdleCallback" in window) {
      window.requestIdleCallback(run, { timeout: 1200 })
    } else {
      globalThis.setTimeout(run, 250)
    }
  }, [showAvailabilityStatusBlocks, upsertFetchedRange])

  const getCachedBooking = useCallback((bookingId: string): BookingFromApi | null => {
    for (const range of fetchedRef.current) {
      const booking = range.data.bookings?.find((item) => item.id === bookingId)
      if (booking) return booking
    }
    return null
  }, [])

  const patchCachedBooking = useCallback((
    bookingId: string,
    patches: Partial<Pick<BookingFromApi, "start" | "end" | "bufferBeforeHours" | "bufferAfterHours">>,
  ): boolean => {
    let changed = false
    fetchedRef.current = fetchedRef.current.map((range) => {
      const bookings = range.data.bookings
      if (!bookings?.some((booking) => booking.id === bookingId)) return range
      changed = true
      return {
        ...range,
        data: {
          ...range.data,
          bookings: bookings.map((booking) => (
            booking.id === bookingId ? { ...booking, ...patches } : booking
          )),
        },
      }
    })
    if (changed) refreshRemoteEventsFromCache()
    return changed
  }, [refreshRemoteEventsFromCache])

  useEffect(() => {
    if (adjustRequestKey === 0) return
    // Parent reselect requests must imperatively move the calendar back into adjust mode.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setModeKind("adjust")
    const firstSlot = focusSlot ?? initialSlots[0]
    if (!firstSlot) return
    const frame = window.requestAnimationFrame(() => {
      const firstSlotDate = toDateKey(new Date(firstSlot.start))
      setSelectedMonthDate(firstSlotDate)
      calendarRef.current?.getApi().gotoDate(firstSlotDate)
    })
    return () => {
      window.cancelAnimationFrame(frame)
    }
  }, [adjustRequestKey, focusSlot, initialSlots])

  const fetchEvents = useCallback(async (arg: EventSourceFuncArg): Promise<EventInput[]> => {
    const startMs = arg.start.getTime()
    const endMs = arg.end.getTime()
    const teamRanges = fetchedRef.current.filter((range) => range.teamId === selectedTeamId)
    const rangesToFetch = missingRanges(startMs, endMs, teamRanges)
    if (rangesToFetch.length > 0) {
      beginCalendarLoading()
      try {
        for (const range of rangesToFetch) {
          const data = await fetchFreeBusy(
            new Date(range.startMs).toISOString(),
            new Date(range.endMs).toISOString(),
            selectedTeamId,
            false,
            showAvailabilityStatusBlocks,
          )
          upsertFetchedRange(selectedTeamId, range.startMs, range.endMs, data)
        }
      } finally {
        finishCalendarLoading()
      }
    }
    if (rangesToFetch.length === 0) {
      const staleCutoff = Date.now() - 15_000
      const hasStaleRange = teamRanges.some((range) => range.startMs < endMs && range.endMs > startMs && range.fetchedAt < staleCutoff)
      if (hasStaleRange) refreshCachedRangeInBackground(startMs, endMs, selectedTeamId)
    }
    const span = endMs - startMs
    prefetchRangeWhenIdle(startMs - span, startMs, selectedTeamId)
    prefetchRangeWhenIdle(endMs, endMs + span, selectedTeamId)
    const data = mergeResponses(
      fetchedRef.current
        .filter((range) => range.teamId === selectedTeamId && range.startMs < endMs && range.endMs > startMs)
        .map((range) => range.data),
      startMs,
      endMs,
    )
    const nextCode = data.code ?? null
    if (lastEmittedCodeRef.current !== nextCode) {
      lastEmittedCodeRef.current = nextCode
      onCodeChange?.(nextCode)
    }
    const nextLockedDateKeys = getLockedDateKeys(data, showAvailabilityStatusBlocks)
    const nextTentativeDateKeys = showAvailabilityStatusBlocks
      ? getTentativeDateKeys(data, nextLockedDateKeys)
      : []
    setLockedDateKeys(nextLockedDateKeys)
    setTentativeDateKeys(nextTentativeDateKeys)
    const lockedDateEvents = showAvailabilityStatusBlocks
      ? buildBookingAvailabilityBlockEvents(data, arg.start, arg.end)
      : nextLockedDateKeys.map(toLockedDateEvent)
    const bookingEvents = (showAvailabilityStatusBlocks ? [] : data.bookings ?? []).map((booking) =>
      toBookingEvent(booking, viewerUserId, isCalendarAdmin, teamMemberUserIds),
    )
    const bufferEvents: EventInput[] = []
    if (isCalendarAdmin && !showAvailabilityStatusBlocks) {
      for (const slot of data.busy ?? []) {
        if (isFullDayBusySlot(slot)) continue
        const { before, after } = resolveBusyBufferHours(slot)
        const startMs = new Date(slot.start).getTime()
        const endMs = new Date(slot.end).getTime()
        bufferEvents.push({
          id: `busy-buffer-before-${slot.start}-${slot.end}`,
          title: `予定前 ${before} 時間は保護領域`,
          start: new Date(startMs - toBufferMs(before)).toISOString(),
          end: slot.start,
          display: "background",
          classNames: ["booking-calendar__confirmed-buffer"],
          editable: false,
          startEditable: false,
          durationEditable: false,
          extendedProps: { kind: "buffer", canEdit: true },
        })
        bufferEvents.push({
          id: `busy-buffer-after-${slot.start}-${slot.end}`,
          title: `予定後 ${after} 時間は保護領域`,
          start: slot.end,
          end: new Date(endMs + toBufferMs(after)).toISOString(),
          display: "background",
          classNames: ["booking-calendar__confirmed-buffer"],
          editable: false,
          startEditable: false,
          durationEditable: false,
          extendedProps: { kind: "buffer", canEdit: true },
        })
      }
    }
    if (!showAvailabilityStatusBlocks) {
      for (const booking of data.bookings ?? []) {
        if (booking.status !== "CONFIRMED") continue
        const startMs = new Date(booking.start).getTime()
        const endMs = new Date(booking.end).getTime()
        const beforeHours = booking.bufferBeforeHours
        const afterHours = booking.bufferAfterHours
        const beforeProps: BufferEventProps = {
          kind: "buffer",
          side: "before",
          bookingId: booking.id,
          bookingGroupId: booking.bookingGroupId,
          bookingStart: booking.start,
          bookingEnd: booking.end,
          canEdit: isCalendarAdmin,
        }
        const afterProps: BufferEventProps = {
          kind: "buffer",
          side: "after",
          bookingId: booking.id,
          bookingGroupId: booking.bookingGroupId,
          bookingStart: booking.start,
          bookingEnd: booking.end,
          canEdit: isCalendarAdmin,
        }
        bufferEvents.push({
          id: `buffer-before-${booking.id}`,
          title: `本予約前 ${beforeHours} 時間は保護領域`,
          start: new Date(startMs - toBufferMs(beforeHours)).toISOString(),
          end: booking.start,
          ...(isCalendarAdmin ? {} : { display: "background" as const }),
          classNames: ["booking-calendar__confirmed-buffer", "booking-calendar__confirmed-buffer--before"],
          editable: isCalendarAdmin,
          startEditable: isCalendarAdmin,
          durationEditable: isCalendarAdmin,
          extendedProps: beforeProps,
        })
        bufferEvents.push({
          id: `buffer-after-${booking.id}`,
          title: `本予約後 ${afterHours} 時間は保護領域`,
          start: booking.end,
          end: new Date(endMs + toBufferMs(afterHours)).toISOString(),
          ...(isCalendarAdmin ? {} : { display: "background" as const }),
          classNames: ["booking-calendar__confirmed-buffer", "booking-calendar__confirmed-buffer--after"],
          editable: isCalendarAdmin,
          startEditable: false,
          durationEditable: isCalendarAdmin,
          extendedProps: afterProps,
        })
      }
    }
    fullCalendarEventsSettledRef.current = true
    markFullCalendarReadyIfSettled()
    return [...lockedDateEvents, ...bookingEvents, ...bufferEvents]
  }, [
    beginCalendarLoading,
    finishCalendarLoading,
    isCalendarAdmin,
    markFullCalendarReadyIfSettled,
    onCodeChange,
    prefetchRangeWhenIdle,
    refreshCachedRangeInBackground,
    selectedTeamId,
    showAvailabilityStatusBlocks,
    teamMemberUserIds,
    upsertFetchedRange,
    viewerUserId,
  ])

  const eventSources = useMemo(
    () => [{ id: "remote-events", events: fetchEvents }],
    [fetchEvents],
  )

  const refetchRemoteEvents = useCallback(() => {
    calendarRef.current?.getApi().getEventSourceById("remote-events")?.refetch()
  }, [])

  const handledResetRequestKeyRef = useRef(0)
  useEffect(() => {
    if (resetRequestKey === 0 || handledResetRequestKeyRef.current === resetRequestKey) return
    handledResetRequestKeyRef.current = resetRequestKey
    setSelectedDateSelection(null)
    setSelectedMonthDate(null)
    setActionError(null)
  }, [resetRequestKey])

  const overlapsBlockedEvent = useCallback((start: Date, end: Date, excludeBookingId?: string): boolean => {
    for (const data of fetchedRef.current.values()) {
      for (const slot of data.data.busy ?? []) {
        if (rangesOverlap(start, end, slot.start, slot.end)) return true
      }
      for (const booking of data.data.bookings ?? []) {
        if (booking.id === excludeBookingId) continue
        if (rangesOverlap(start, end, booking.start, booking.end)) return true
      }
    }
    return false
  }, [])

  const overlapsConfirmedBufferZone = useCallback((start: Date, end: Date, excludeBookingId?: string): boolean => {
    for (const data of fetchedRef.current.values()) {
      for (const slot of data.data.busy ?? []) {
        const { before, after } = resolveBusyBufferHours(slot)
        const bufferStart = new Date(new Date(slot.start).getTime() - toBufferMs(before)).toISOString()
        const bufferEnd = new Date(new Date(slot.end).getTime() + toBufferMs(after)).toISOString()
        if (rangesOverlap(start, end, bufferStart, bufferEnd)) return true
      }
      for (const booking of data.data.bookings ?? []) {
        if (booking.id === excludeBookingId) continue
        if (booking.status !== "CONFIRMED") continue
        const bufferStart = new Date(new Date(booking.start).getTime() - toBufferMs(booking.bufferBeforeHours)).toISOString()
        const bufferEnd = new Date(new Date(booking.end).getTime() + toBufferMs(booking.bufferAfterHours)).toISOString()
        if (rangesOverlap(start, end, bufferStart, bufferEnd)) return true
      }
    }
    return false
  }, [])

  useEffect(() => {
    refetchRemoteEvents()
  }, [refetchRemoteEvents, selectedTeamId])

  useEffect(() => {
    if (remoteRefreshRequestKey === 0) return
    refetchRemoteEvents()
  }, [refetchRemoteEvents, remoteRefreshRequestKey])

  const selectedDateSelectionLabel = selectedDateSelection ? formatBookingDateSelection(selectedDateSelection) : null
  const lockedDateKeySet = useMemo(() => new Set(lockedDateKeys), [lockedDateKeys])
  const tentativeDateKeySet = useMemo(() => new Set(tentativeDateKeys), [tentativeDateKeys])
  const todayDateKey = toTokyoDateKey()

  const isSelectableMonthDateKey = useCallback((dateKey: string) => {
    return !isDateKeyTodayOrPast(dateKey, todayDateKey) && !lockedDateKeySet.has(dateKey)
  }, [lockedDateKeySet, todayDateKey])
  const visualBlockState = useMemo(() => {
    const statusByDateKey = new Map<string, BookingVisualBlockStatus>()
    if (showAvailabilityStatusBlocks) {
      for (const dateKey of tentativeDateKeys) statusByDateKey.set(dateKey, "tentative")
      for (const dateKey of selectedDateSelection?.dates ?? []) {
        if (isSelectableMonthDateKey(dateKey)) statusByDateKey.set(dateKey, "candidate")
      }
      for (const dateKey of lockedDateKeys) statusByDateKey.set(dateKey, "busy")
    }
    return {
      statusByDateKey,
      markers: buildPublicAvailabilityBlockMarkers(
        Array.from(statusByDateKey, ([dateKey, status]) => ({ dateKey, status })),
      ),
    }
  }, [isSelectableMonthDateKey, lockedDateKeys, selectedDateSelection, showAvailabilityStatusBlocks, tentativeDateKeys])

  const selectMonthDate = useCallback((date: Date) => {
    const dateKey = toDateKey(date)
    if (isDateKeyTodayOrPast(dateKey, todayDateKey)) {
      setActionError("今日以前の日付は選べません。")
      return
    }
    if (lockedDateKeySet.has(dateKey)) {
      setActionError("この日は既存予定があるため選べません。")
      return
    }
    setSelectedMonthDate(dateKey)
    setSelectedDateSelection((current) => {
      const currentDates = current?.dates ?? []
      const nextDates = currentDates.includes(dateKey)
        ? currentDates.filter((value) => value !== dateKey)
        : [...currentDates, dateKey]
      const normalized = normalizeBookingDateKeys(nextDates)
      return normalized.length > 0 ? { dates: normalized } : null
    })
    setActionError(null)
    calendarRef.current?.getApi().gotoDate(dateKey)
  }, [lockedDateKeySet, todayDateKey])

  const handleEventAllow = useCallback<AllowFunc>((span, movingEvent) => {
    const props = movingEvent?.extendedProps as AnyEventProps | undefined
    if (props?.kind === "buffer") return shouldAllowBufferEdge(props, span, isCalendarAdmin)
    if (props?.status === "CONFIRMED" && !isCalendarAdmin) return false
    return (
      !overlapsBlockedEvent(span.start, span.end, props?.bookingId) &&
      !overlapsConfirmedBufferZone(span.start, span.end, props?.bookingId)
    )
  }, [isCalendarAdmin, overlapsBlockedEvent, overlapsConfirmedBufferZone])

  const handleDateClick = useCallback((arg: DateClickArg) => {
    selectMonthDate(arg.date)
  }, [selectMonthDate])

  const handleEventClick = useCallback((arg: EventClickArg) => {
    const props = arg.event.extendedProps as AnyEventProps
    if (props.kind === "busy" && props.bookingId && props.canView) {
      router.push(`/booking/${props.bookingId}`)
    }
  }, [router])

  const moveBookingImmediately = useCallback((bookingId: string, start: string, end: string, revert: () => void) => {
    const previous = getCachedBooking(bookingId)
    patchCachedBooking(bookingId, { start, end })
    void (async () => {
      try {
        const response = await fetch(`/api/booking/${bookingId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "move",
            start,
            end,
          }),
        })
        if (!response.ok) {
          const payload = (await response.json().catch(() => ({}))) as { error?: string }
          setActionError(mapErrorCodeToJa(payload.error ?? "unknown"))
          if (previous) patchCachedBooking(bookingId, { start: previous.start, end: previous.end })
          revert()
          return
        }
      } catch {
        setActionError(mapErrorCodeToJa("unknown"))
        if (previous) patchCachedBooking(bookingId, { start: previous.start, end: previous.end })
        revert()
      }
    })()
  }, [getCachedBooking, patchCachedBooking])

  const handleEventDrop = useCallback(
    (arg: EventDropArg) => {
      const props = arg.event.extendedProps as AnyEventProps
      const newStart = arg.event.start
      const newEnd = arg.event.end
      if (!newStart || !newEnd) {
        arg.revert()
        return
      }
      if (
        overlapsBlockedEvent(newStart, newEnd, props.bookingId) ||
        overlapsConfirmedBufferZone(newStart, newEnd, props.bookingId)
      ) {
        arg.revert()
        return
      }

      if (props.kind === "busy" && props.bookingId) {
        if (shouldConfirmAdminMove(props, viewerUserId, isCalendarAdmin)) {
          arg.revert()
          const bookingGroupId = props.bookingGroupId
          const projectTitle = props.projectTitle
          if (!bookingGroupId || !projectTitle) return
          setAdminMoveConfirm({
            bookingId: props.bookingId,
            bookingGroupId,
            projectTitle,
            oldStart: arg.oldEvent.start?.toISOString() ?? props.label ?? "",
            oldEnd: arg.oldEvent.end?.toISOString() ?? "",
            newStart: newStart.toISOString(),
            newEnd: newEnd.toISOString(),
          })
          return
        }
        if (isCalendarAdmin && props.status === "CONFIRMED") {
          moveBookingImmediately(props.bookingId, newStart.toISOString(), newEnd.toISOString(), () => arg.revert())
          return
        }
      }

      arg.revert()
    },
    [isCalendarAdmin, moveBookingImmediately, overlapsBlockedEvent, overlapsConfirmedBufferZone, viewerUserId],
  )

  const handleEventResize = useCallback((arg: EventResizeDoneArg) => {
    const props = arg.event.extendedProps as AnyEventProps
    const newStart = arg.event.start
    const newEnd = arg.event.end
    if (!newStart || !newEnd) {
      arg.revert()
      return
    }
    if (props.kind === "buffer") {
      if (!isCalendarAdmin || !props.bookingId || !props.side || !props.bookingStart || !props.bookingEnd) {
        arg.revert()
        return
      }
      const rawHours = props.side === "before"
        ? (new Date(props.bookingStart).getTime() - newStart.getTime()) / (60 * 60 * 1000)
        : (newEnd.getTime() - new Date(props.bookingEnd).getTime()) / (60 * 60 * 1000)
      const hours = Math.max(0, Math.round(rawHours * 2) / 2)
      const previous = getCachedBooking(props.bookingId)
      patchCachedBooking(
        props.bookingId,
        props.side === "before" ? { bufferBeforeHours: hours } : { bufferAfterHours: hours },
      )
      void (async () => {
        try {
          const response = await fetch(`/api/booking/${props.bookingId}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "resize_buffer",
              side: props.side,
              hours,
            }),
          })
          if (!response.ok) {
            const payload = (await response.json().catch(() => ({}))) as { error?: string }
            setActionError(mapErrorCodeToJa(payload.error ?? "unknown"))
            if (previous) {
              patchCachedBooking(props.bookingId!, {
                bufferBeforeHours: previous.bufferBeforeHours,
                bufferAfterHours: previous.bufferAfterHours,
              })
            }
            arg.revert()
            return
          }
        } catch {
          setActionError(mapErrorCodeToJa("unknown"))
          if (previous) {
            patchCachedBooking(props.bookingId!, {
              bufferBeforeHours: previous.bufferBeforeHours,
              bufferAfterHours: previous.bufferAfterHours,
            })
          }
          arg.revert()
        }
      })()
      return
    }
    if (
      overlapsBlockedEvent(newStart, newEnd, props.bookingId) ||
      overlapsConfirmedBufferZone(newStart, newEnd, props.bookingId)
    ) {
      arg.revert()
      return
    }
    if (props.kind === "busy" && props.bookingId && isCalendarAdmin && props.status === "CONFIRMED") {
      if (shouldConfirmAdminMove(props, viewerUserId, isCalendarAdmin)) {
        arg.revert()
        setAdminMoveConfirm({
          bookingId: props.bookingId,
          bookingGroupId: props.bookingGroupId!,
          projectTitle: props.projectTitle!,
          oldStart: arg.oldEvent.start?.toISOString() ?? "",
          oldEnd: arg.oldEvent.end?.toISOString() ?? "",
          newStart: newStart.toISOString(),
          newEnd: newEnd.toISOString(),
        })
        return
      }
      moveBookingImmediately(props.bookingId, newStart.toISOString(), newEnd.toISOString(), () => arg.revert())
      return
    }
    arg.revert()
  }, [getCachedBooking, isCalendarAdmin, moveBookingImmediately, overlapsBlockedEvent, overlapsConfirmedBufferZone, patchCachedBooking, viewerUserId])

  const dayCellClassNames = (arg: DayCellContentArg): string[] => {
    const classes: string[] = []
    const dateKey = toDateKey(arg.date)
    const selectedDates = selectedDateSelection?.dates ?? []
    const unavailable = !isSelectableMonthDateKey(dateKey)
    if (isDateKeyTodayOrPast(dateKey, todayDateKey)) classes.push("booking-calendar__past-or-today-date")
    if (dateKey === todayDateKey) classes.push("booking-calendar__today-date")
    if (lockedDateKeySet.has(dateKey)) classes.push("booking-calendar__locked-date")
    if (tentativeDateKeySet.has(dateKey)) classes.push("booking-calendar__tentative-date")
    const visualBlockMarker = visualBlockState.markers.get(dateKey)
    const visualBlockClassPrefix = visualBlockState.statusByDateKey.get(dateKey) === "candidate"
      ? "booking-calendar__selected-day-block"
      : "booking-calendar__availability-day-block"
    if (visualBlockMarker?.isStart) classes.push(`${visualBlockClassPrefix}-start`)
    if (visualBlockMarker?.isMiddle) classes.push(`${visualBlockClassPrefix}-middle`)
    if (visualBlockMarker?.isEnd) classes.push(`${visualBlockClassPrefix}-end`)
    if (selectedMonthDate === dateKey && selectedDates.includes(dateKey) && !unavailable) classes.push("booking-calendar__selected-day")
    if (selectedDates.includes(dateKey) && !unavailable) {
      classes.push("booking-calendar__selected-date")
    }
    return classes
  }

  const handleDayCellDidMount = (arg: DayCellMountArg) => {
    const cellTop = arg.el.querySelector<HTMLElement>(".fc-daygrid-day-top")
    const dayNumber = arg.el.querySelector<HTMLElement>(".fc-daygrid-day-number")

    cellTop?.classList.add("booking-calendar__day-cell")
    dayNumber?.classList.add("booking-calendar__day-number")
  }

  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    root.querySelectorAll<HTMLElement>(".fc-daygrid-day[data-date]").forEach((cell) => {
      const dateKey = cell.dataset.date
      const locked = Boolean(dateKey && lockedDateKeySet.has(dateKey))
      const unavailable = Boolean(dateKey && !isSelectableMonthDateKey(dateKey))
      cell.setAttribute("aria-disabled", unavailable ? "true" : "false")
      if (locked) cell.setAttribute("data-booking-locked", "true")
      else cell.removeAttribute("data-booking-locked")
      if (dateKey && tentativeDateKeySet.has(dateKey)) cell.setAttribute("data-booking-tentative", "true")
      else cell.removeAttribute("data-booking-tentative")
      if (dateKey && isDateKeyTodayOrPast(dateKey, todayDateKey)) cell.setAttribute("data-booking-past-or-today", "true")
      else cell.removeAttribute("data-booking-past-or-today")
    })
  }, [isSelectableMonthDateKey, lockedDateKeySet, tentativeDateKeySet, todayDateKey])

  const renderDayCellContent = (arg: DayCellContentArg) => {
    const isToday = toDateKey(arg.date) === todayDateKey
    return (
      <>
        <span>{arg.date.getDate()}</span>
        {isToday ? <span className="booking-calendar__today-label">今日</span> : null}
      </>
    )
  }

  const handleEventDidMount = (arg: EventMountArg) => {
    const props = arg.event.extendedProps as AnyEventProps
    if (props.kind === "availability" && props.availabilityStatus) {
      arg.el.dataset.availabilityStatus = props.availabilityStatus
      if (props.blockStartDateKey) arg.el.dataset.blockStart = props.blockStartDateKey
      if (props.blockEndDateKey) arg.el.dataset.blockEnd = props.blockEndDateKey
      arg.el.removeAttribute("title")
      if (props.lockedDate) markLockVisible()
      return
    }
    if (props.kind !== "busy" || !props.lockedDate) return
    markLockVisible()
    arg.el.removeAttribute("title")
    arg.el.querySelectorAll<HTMLElement>(".fc-event-title, .fc-event-time").forEach((element) => {
      element.textContent = ""
    })
  }

  const renderEventContent = (arg: EventContentArg) => {
    const props = arg.event.extendedProps as AnyEventProps
    const lockIcon = <Lock aria-hidden="true" size={14} strokeWidth={2.4} />
    if (props.kind === "availability" && props.availabilityStatus) {
      const isTentative = props.availabilityStatus === "tentative"
      return (
        <span
          className={`booking-calendar__availability-content booking-calendar__availability-content--${props.availabilityStatus}`}
          aria-label={isTentative ? "仮キープ" : "予約済み（本予約）"}
        >
          {isTentative ? <Clock3 aria-hidden="true" size={14} strokeWidth={2.4} /> : lockIcon}
          {isTentative ? <span>仮キープ</span> : null}
        </span>
      )
    }
    if (props.kind === "busy") {
      const shortLabel = props.status === "CONFIRMED" ? "本" : "不"
      const rangeLabel = props.label ?? (arg.event.start && arg.event.end ? `${format(arg.event.start, "HH:mm")}-${format(arg.event.end, "HH:mm")}` : "")
      const timeLabel = arg.event.allDay ? "終日" : arg.event.start ? format(arg.event.start, "HH:mm") : rangeLabel
      const title = props.projectTitle?.trim()
      const text = props.lockedDate
        ? ""
        : (() => {
            const canShowTitle = props.status === "CONFIRMED" && props.canView && title
            const baseText = canShowTitle
              ? `${timeLabel} 本: ${title}`
              : props.status === "CONFIRMED" && !props.canView
                ? "本予約"
                : `${timeLabel} ${shortLabel}`
            return !canShowTitle && !props.bookingId && title
              ? `${baseText}: ${title}`
              : baseText
          })()
      if (props.lockedDate) {
        return (
          <span
            className="booking-calendar__busy-pill-content booking-calendar__busy-pill-content--lock-only"
            aria-label="locked"
          >
            {lockIcon}
          </span>
        )
      }
      return (
        <span className="booking-calendar__busy-pill-content">
          {!props.canEdit && lockIcon}
          <span className="booking-calendar__booking-label">{text}</span>
        </span>
      )
    }
    return undefined
  }

  const startDateRequestCommit = useCallback(() => {
    if (!selectedDateSelection) return
    setActionError(null)
    const dates = normalizeBookingDateKeys(selectedDateSelection.dates.filter(isSelectableMonthDateKey))
    if (dates.length === 0) {
      setActionError("希望日を 1 日以上選択してください。")
      return
    }
    onCommit({ slots: [], requestedDateSelection: { dates } })
  }, [isSelectableMonthDateKey, onCommit, selectedDateSelection])

  const executeAdminMove = useCallback(
    async () => {
      if (!adminMoveConfirm) return
      patchCachedBooking(adminMoveConfirm.bookingId, {
        start: adminMoveConfirm.newStart,
        end: adminMoveConfirm.newEnd,
      })
      try {
        const response = await fetch(`/api/booking/${adminMoveConfirm.bookingId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "move",
            start: adminMoveConfirm.newStart,
            end: adminMoveConfirm.newEnd,
          }),
        })
        if (!response.ok) {
          const payload = (await response.json().catch(() => ({}))) as { error?: string }
          setActionError(mapErrorCodeToJa(payload.error ?? "unknown"))
          patchCachedBooking(adminMoveConfirm.bookingId, {
            start: adminMoveConfirm.oldStart,
            end: adminMoveConfirm.oldEnd,
          })
          setAdminMoveConfirm(null)
          return
        }
        setAdminMoveConfirm(null)
      } catch {
        setActionError(mapErrorCodeToJa("unknown"))
        patchCachedBooking(adminMoveConfirm.bookingId, {
          start: adminMoveConfirm.oldStart,
          end: adminMoveConfirm.oldEnd,
        })
        setAdminMoveConfirm(null)
      }
    },
    [adminMoveConfirm, patchCachedBooking],
  )

  const handleFullCalendarViewDidMount = useCallback(() => {
    fullCalendarViewMountedRef.current = true
    markFullCalendarReadyIfSettled()
  }, [markFullCalendarReadyIfSettled])

  const handleFullCalendarLoading = useCallback((isLoading: boolean) => {
    if (isLoading) return
    fullCalendarEventsSettledRef.current = true
    markFullCalendarReadyIfSettled()
  }, [markFullCalendarReadyIfSettled])

  const hideFullCalendarForMonthSkeleton = !isFullCalendarReady && Boolean(monthSkeleton)
  const handleSelectedTeamIdChange = teams.length > 0 ? onSelectedTeamIdChange : undefined

  return (
    <div
      className="booking-calendar"
      data-availability-status-blocks={showAvailabilityStatusBlocks ? "true" : "false"}
      ref={rootRef}
    >
      <div className="booking-calendar__view-row">
        <div className="booking-calendar__view-row-end">
          {modeKind === "adjust" ? (
            <div className="booking-calendar__adjust-badge glass-inset">
              {projectTitle?.trim() ? `${projectTitle.trim()}案件の日時調整中` : "日時調整中"}
            </div>
          ) : null}
          {handleSelectedTeamIdChange ? (
            <div className="booking-calendar__scope">
              <select
                id="booking-team-scope"
                className="booking-calendar__scope-select glass-input"
                aria-label="表示対象"
                value={selectedTeamId ?? ""}
                onChange={(event) => {
                  handleSelectedTeamIdChange(event.target.value || null)
                }}
              >
                <option value="">{viewerEmail || "個人"}</option>
                {teams.map((team) => (
                  <option key={team.id} value={team.id}>
                    {team.name}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
        </div>
      </div>
      {actionError ? (
        <div className="booking-calendar__action-error glass-flat" role="alert">
          {actionError}
        </div>
      ) : null}
      <div className="booking-calendar__month-layout">
        <div className="booking-calendar__surface glass-flat">
          <div className="booking-calendar__stack">
            {isMonthSkeletonMounted ? (
              <div
                className={`booking-calendar__month-skeleton-layer ${isMonthSkeletonFading ? "booking-calendar__month-skeleton-layer--fading" : ""}`}
              >
                {monthSkeleton}
              </div>
            ) : null}
            <div className={`booking-calendar__fullcalendar-layer ${hideFullCalendarForMonthSkeleton ? "booking-calendar__fullcalendar-layer--hidden" : ""}`}>
              <FullCalendar
                ref={calendarRef}
                plugins={[dayGridPlugin, interactionPlugin]}
                initialView="dayGridMonth"
                locale={jaLocale}
                firstDay={0}
                headerToolbar={{
                  left: "prev,next today",
                  center: "title",
                  right: "",
                }}
                buttonText={{
                  today: "今日",
                }}
                height="auto"
                eventAllow={handleEventAllow}
                editable={false}
                eventStartEditable
                eventDurationEditable
                eventResizableFromStart
                navLinks={false}
                eventSources={eventSources}
                lazyFetching
                loading={handleFullCalendarLoading}
                viewDidMount={handleFullCalendarViewDidMount}
                eventContent={renderEventContent}
                eventDidMount={handleEventDidMount}
                dayCellClassNames={dayCellClassNames}
                dayCellContent={renderDayCellContent}
                dayCellDidMount={handleDayCellDidMount}
                dateClick={handleDateClick}
                eventClick={handleEventClick}
                eventDrop={handleEventDrop}
                eventResize={handleEventResize}
              />
            </div>
            {isCalendarLoading ? (
              <div className="booking-calendar__loading-overlay" role="status" data-testid="booking-calendar-loading">
                <span className="booking-calendar__loading-spinner" aria-hidden="true" />
                <span>空き状況を更新しています</span>
              </div>
            ) : null}
          </div>
        </div>
        <div className="booking-calendar__date-request glass-flat" data-testid="booking-date-request-panel">
          <div className="booking-calendar__date-request-head">
            <h2 className="booking-calendar__date-request-title">希望日</h2>
            <p className="booking-calendar__date-request-note">
              日付をタップして希望日を選んでください。もう一度タップすると解除できます。
            </p>
          </div>
          <div className="booking-calendar__date-request-summary" aria-live="polite">
            <span className="booking-calendar__date-request-label">選択中</span>
            <strong data-testid="booking-date-request-summary">
              {selectedDateSelectionLabel ?? "未選択"}
            </strong>
            {selectedDateSelection ? null : (
              <span className="booking-calendar__date-request-empty">希望日を 1 日以上選択してください。</span>
            )}
          </div>
          <div className="booking-calendar__date-request-actions">
            <button
              type="button"
              className="booking-calendar__action-button booking-calendar__action-button--primary"
              onClick={startDateRequestCommit}
              disabled={!selectedDateSelection}
            >
              この日程で相談する
            </button>
            <button
              type="button"
              className="booking-calendar__action-button booking-calendar__action-button--ghost"
              onClick={() => {
                setSelectedDateSelection(null)
                setSelectedMonthDate(null)
                setActionError(null)
              }}
              disabled={!selectedDateSelection}
            >
              すべて解除
            </button>
          </div>
        </div>
      </div>
      {adminMoveConfirm ? (
        <div
          className="booking-calendar__modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="booking-admin-move-confirm-title"
        >
          <div className="booking-calendar__modal-card glass-flat">
            <h2
              id="booking-admin-move-confirm-title"
              className="booking-calendar__modal-title"
            >
              お客様の予約時間を変更しますか？
            </h2>
            <p className="booking-calendar__modal-message">
              案件名：{adminMoveConfirm.projectTitle}
            </p>
            <p className="booking-calendar__modal-message">
              変更前：{formatRange(adminMoveConfirm.oldStart, adminMoveConfirm.oldEnd)}
            </p>
            <p className="booking-calendar__modal-message">
              変更後：{formatRange(adminMoveConfirm.newStart, adminMoveConfirm.newEnd)}
            </p>
            <div className="booking-calendar__modal-actions">
              <button
                type="button"
                className="booking-calendar__action-button"
                onClick={() => setAdminMoveConfirm(null)}
              >
                キャンセル
              </button>
              <button
                type="button"
                className="booking-calendar__action-button booking-calendar__action-button--primary"
                onClick={() => void executeAdminMove()}
              >
                変更を確定
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
