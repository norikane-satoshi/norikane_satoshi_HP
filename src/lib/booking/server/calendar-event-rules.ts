import { isJstAllDayInterval, isMeetingTitle } from "@/lib/booking/domain/meeting"

const INACTIVE_EVENT_STATUSES = new Set(["CANCELLED", "SUPERSEDED", "PENDING_DELETE"])

export function activeEvents<T extends { status: string }>(group: { calendarEvents: T[] }) {
  return group.calendarEvents.filter((event) => !INACTIVE_EVENT_STATUSES.has(event.status))
}

export const workDayEventSelect = { summary: true, status: true, notionTaskType: true } as const

export function locksWorkDay(slot: {
  startTime: Date
  endTime: Date
  bookingGroup: {
    calendarEvents: { summary: string; status: string; notionTaskType: string | null }[]
  }
}): boolean {
  const active = activeEvents(slot.bookingGroup)
  if (!active.length) return true
  if (active.every(event => isMeetingTitle(event.summary))) return false
  return !isJstAllDayInterval(slot.startTime.toISOString(), slot.endTime.toISOString())
    || active.some(event => event.notionTaskType !== "仮押さえ")
}
