import { addDateKeyDays } from "@/lib/booking/domain/meeting"
import { dateKeysForSlot } from "@/lib/booking/domain/public-availability"
import { getCalendarFreeBusyForUser } from "./calendar-free-busy/free-busy"

export async function hasLockedDate(dates: string[], userId: string, teamId: string | null = null) {
  if (!dates.length) return false
  const sorted = [...dates].sort()
  try {
    const result = await getCalendarFreeBusyForUser({
      userId, teamId,
      calendarId: process.env.GOOGLE_CALENDAR_BUSY_SOURCE_ID,
      timeMin: new Date(`${sorted[0]}T00:00:00+09:00`).toISOString(),
      timeMax: new Date(`${addDateKeyDays(sorted[sorted.length - 1], 1)}T00:00:00+09:00`).toISOString(),
      useCache: false,
    })
    if (result.status !== 200 || result.code) {
      console.warn("[booking] date check unavailable", result.code ?? result.status)
      return false
    }
    const requested = new Set(dates)
    return [...result.busy, ...result.bookings].some(slot => dateKeysForSlot(slot).some(key => requested.has(key)))
  } catch {
    console.warn("[booking] date check failed")
    return false
  }
}
