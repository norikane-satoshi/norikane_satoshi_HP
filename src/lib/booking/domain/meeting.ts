import { formatBookingDate } from "@/lib/booking/domain/booking-display"

/**
 * A meeting-only booking: one online or phone meeting of 30 minutes or 1 hour, not a work day.
 *
 * A calendar entry is a meeting when its name starts with 【打ち合わせ】 (a leading 【仮キープ】 is
 * ignored). Meetings never lock a day for work bookings; they only fill their own time when free
 * meeting slots are computed. Home prep work (文脈 ホーム and 仕込み in the name) keeps its day from
 * work bookings but not from meetings. See the availability contract in AGENTS.md.
 */
export const MEETING_TITLE_MARK = "【打ち合わせ】"
export const MEETING_METHODS = ["Google Meet", "Zoom", "電話"] as const
export type MeetingMethod = (typeof MEETING_METHODS)[number]

/** Meeting lengths a customer can choose, in minutes. Free time is counted in 30-minute steps. */
export const MEETING_LENGTHS = [30, 60] as const
export type MeetingLength = (typeof MEETING_LENGTHS)[number]
const STEP_MINUTES = 30
const FIRST_START_MINUTE = 10 * 60
const LAST_END_MINUTE = 22 * 60
const MINUTE_MS = 60 * 1000
const DAY_MS = 24 * 60 * MINUTE_MS
const JST_OFFSET_MS = 9 * 60 * MINUTE_MS

export type MeetingSlot = { start: string; end: string }
export type MeetingDay = { date: string; slots: MeetingSlot[] }
type Interval = { start: string; end: string }

export function meetingMethodFromTitle(title: string): MeetingMethod | undefined {
  if (!isMeetingTitle(title)) return undefined
  return MEETING_METHODS.find(method => title.includes(`（${method}）`)) ?? MEETING_METHODS[0]
}

export function isMeetingTitle(title: string | null | undefined): boolean {
  return (title ?? "").trim().replace(/^【仮キープ】\s*/, "").startsWith(MEETING_TITLE_MARK)
}

/** Prep work done at home: a meeting can still be taken that day, at any time. */
export function isHomePrepWork(title: string, contexts: readonly string[]): boolean {
  return contexts.includes("ホーム") && title.includes("仕込み")
}

export function isMeetingMethod(value: unknown): value is MeetingMethod {
  return MEETING_METHODS.includes(value as MeetingMethod)
}

export function jstDateKey(date: Date): string {
  return new Date(date.getTime() + JST_OFFSET_MS).toISOString().slice(0, 10)
}

export function addDateKeyDays(dateKey: string, days: number): string {
  return new Date(Date.parse(`${dateKey}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10)
}

export function isJstAllDayInterval(start: string, end: string): boolean {
  const from = Date.parse(start)
  const to = Date.parse(end)
  return to > from && (from + JST_OFFSET_MS) % DAY_MS === 0 && (to + JST_OFFSET_MS) % DAY_MS === 0
}

function jstDayStartMs(dateKey: string): number {
  return Date.parse(`${dateKey}T00:00:00.000+09:00`)
}

function overlaps(startMs: number, endMs: number, interval: Interval): boolean {
  return Date.parse(interval.start) < endMs && Date.parse(interval.end) > startMs
}

/**
 * Free meeting slots, day by day. A day is offered only when it is after today, has no work
 * (no busy entry of any kind and no 仮キープ day), and still has a 30-minute step between
 * 10:00 and 22:00 that no other meeting overlaps. Longer meetings take consecutive free steps.
 */
export function buildMeetingDays(input: {
  from: string
  to: string
  now: Date
  busy: Interval[]
  tentativeDateKeys: string[]
  meetings: Interval[]
}): MeetingDay[] {
  const firstOpenDay = addDateKeyDays(jstDateKey(input.now), 1)
  const tentative = new Set(input.tentativeDateKeys)
  const days: MeetingDay[] = []

  for (let date = input.from; date <= input.to; date = addDateKeyDays(date, 1)) {
    if (date < firstOpenDay || tentative.has(date)) continue
    const dayStart = jstDayStartMs(date)
    if (input.busy.some((interval) => overlaps(dayStart, dayStart + DAY_MS, interval))) continue

    const slots: MeetingSlot[] = []
    for (let minute = FIRST_START_MINUTE; minute + STEP_MINUTES <= LAST_END_MINUTE; minute += STEP_MINUTES) {
      const startMs = dayStart + minute * MINUTE_MS
      const endMs = startMs + STEP_MINUTES * MINUTE_MS
      if (input.meetings.some((meeting) => overlaps(startMs, endMs, meeting))) continue
      slots.push({ start: new Date(startMs).toISOString(), end: new Date(endMs).toISOString() })
    }
    if (slots.length > 0) days.push({ date, slots })
  }

  return days
}

export function meetingLengthOf(slot: MeetingSlot): number {
  return (Date.parse(slot.end) - Date.parse(slot.start)) / MINUTE_MS
}

export function isMeetingLength(minutes: number): minutes is MeetingLength {
  return MEETING_LENGTHS.includes(minutes as MeetingLength)
}

/** Meetings of the given length that fit the free 30-minute steps of a day. */
export function meetingSlotsOfLength(steps: MeetingSlot[], length: MeetingLength): MeetingSlot[] {
  const free = new Set(steps.map((step) => Date.parse(step.start)))
  const stepCount = length / STEP_MINUTES
  return steps.flatMap((step) => {
    const start = Date.parse(step.start)
    for (let index = 1; index < stepCount; index += 1) {
      if (!free.has(start + index * STEP_MINUTES * MINUTE_MS)) return []
    }
    return [{ start: step.start, end: new Date(start + length * MINUTE_MS).toISOString() }]
  })
}

export function isOfferedMeetingSlot(days: MeetingDay[], slot: MeetingSlot): boolean {
  const length = meetingLengthOf(slot)
  if (!isMeetingLength(length)) return false
  const start = Date.parse(slot.start)
  return days.some((day) => meetingSlotsOfLength(day.slots, length).some((offered) => Date.parse(offered.start) === start))
}

function jstTime(value: string): string {
  return new Date(Date.parse(value) + JST_OFFSET_MS).toISOString().slice(11, 16)
}

/** 2026/12/13(日) 14:00〜14:30 */
export function formatMeetingSlot(slot: MeetingSlot): string {
  return `${formatBookingDate(jstDateKey(new Date(slot.start)))} ${jstTime(slot.start)}〜${jstTime(slot.end)}`
}

export function formatMeetingTime(value: string): string {
  return jstTime(value)
}
