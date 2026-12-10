import {
  addDateKeyDays,
  buildMeetingDays,
  jstDateKey,
  type MeetingDay,
} from "@/lib/booking/domain/meeting"
import { getCachedCalendarAccessToken } from "@/lib/booking/server/calendar-free-busy/google-token-cache"
import { loadTentativeAvailabilityDateKeys } from "@/lib/booking/server/tentative-availability"
import { getNotionWorkScheduleBusyIntervals } from "@/lib/chatbot/server/notion-work-schedule-busy"
import {
  CALENDAR_TOKEN_USER_ID,
  listBusyEventsWithBuffer,
  listMeetingEvents,
} from "@/lib/google-calendar/server"

export const MEETING_LOOKAHEAD_DAYS = 30

/** Free meeting slots from tomorrow (JST) for the next MEETING_LOOKAHEAD_DAYS days. */
export async function findMeetingDays(now = new Date()): Promise<MeetingDay[]> {
  const calendarId = process.env.GOOGLE_CALENDAR_BUSY_SOURCE_ID
  if (!calendarId) throw new Error("GOOGLE_CALENDAR_BUSY_SOURCE_ID is not set")

  const from = addDateKeyDays(jstDateKey(now), 1)
  const to = addDateKeyDays(from, MEETING_LOOKAHEAD_DAYS - 1)
  const timeMin = new Date(`${from}T00:00:00.000+09:00`).toISOString()
  const timeMax = new Date(`${addDateKeyDays(to, 1)}T00:00:00.000+09:00`).toISOString()

  const { token } = await getCachedCalendarAccessToken(CALENDAR_TOKEN_USER_ID)
  const [calendarBusy, notionBusy, meetings, tentativeDateKeys] = await Promise.all([
    listBusyEventsWithBuffer(calendarId, timeMin, timeMax, token),
    getNotionWorkScheduleBusyIntervals({ from: timeMin, to: timeMax }),
    listMeetingEvents(calendarId, timeMin, timeMax, token),
    loadTentativeAvailabilityDateKeys({ cacheUserId: CALENDAR_TOKEN_USER_ID, timeMin, timeMax, calendarId }),
  ])

  return buildMeetingDays({
    from,
    to,
    now,
    busy: [...calendarBusy, ...notionBusy],
    tentativeDateKeys,
    meetings,
  })
}
