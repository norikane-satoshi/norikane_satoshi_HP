import { isJstAllDayInterval, isMeetingTitle } from "@/lib/booking/domain/meeting"

export const workDayEventSelect = { summary: true, status: true, notionTaskType: true } as const

export function locksWorkDay(slot: {
  startTime: Date
  endTime: Date
  bookingGroup: {
    calendarEvents: { summary: string; status: string; notionTaskType: string | null }[]
  }
}): boolean {
  const active = slot.bookingGroup.calendarEvents.filter(event =>
    !["CANCELLED", "SUPERSEDED", "PENDING_DELETE"].includes(event.status),
  )
  if (!active.length) return true
  if (active.every(event => isMeetingTitle(event.summary))) return false
  return !isJstAllDayInterval(slot.startTime.toISOString(), slot.endTime.toISOString())
    || active.some(event => event.notionTaskType !== "仮押さえ")
}
