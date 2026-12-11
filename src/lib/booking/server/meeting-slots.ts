import {
  addDateKeyDays,
  buildMeetingDays,
  jstDateKey,
  type MeetingDay,
} from "@/lib/booking/domain/meeting"
import { getCachedCalendarAccessToken } from "@/lib/booking/server/calendar-free-busy/google-token-cache"
import { getNotionMeetingBlocks } from "@/lib/chatbot/server/notion-work-schedule-busy"
import { CALENDAR_TOKEN_USER_ID, listMeetingCalendarBlocks } from "@/lib/google-calendar/server"

export const MEETING_LOOKAHEAD_DAYS = 30

/**
 * Free meeting slots from tomorrow (JST) for the next MEETING_LOOKAHEAD_DAYS days.
 * excludeEventIds leaves out the meeting being changed, so its own time is still offered.
 */
export async function findMeetingDays(now = new Date(), excludeEventIds: ReadonlySet<string> = new Set()): Promise<MeetingDay[]> {
  const calendarId = process.env.GOOGLE_CALENDAR_BUSY_SOURCE_ID
  if (!calendarId) throw new Error("GOOGLE_CALENDAR_BUSY_SOURCE_ID is not set")

  const from = addDateKeyDays(jstDateKey(now), 1)
  const to = addDateKeyDays(from, MEETING_LOOKAHEAD_DAYS - 1)
  // JST strings, like the other calendars: the Notion reader takes date keys from their first 10 characters.
  const timeMin = `${from}T00:00:00.000+09:00`
  const timeMax = `${addDateKeyDays(to, 1)}T00:00:00.000+09:00`

  const { token } = await getCachedCalendarAccessToken(CALENDAR_TOKEN_USER_ID)
  const [calendar, notion] = await Promise.all([
    listMeetingCalendarBlocks(calendarId, timeMin, timeMax, token, excludeEventIds),
    getNotionMeetingBlocks({ from: timeMin, to: timeMax }),
  ])

  return buildMeetingDays({
    from,
    to,
    now,
    busy: [...calendar.busy, ...notion.busy],
    tentativeDateKeys: notion.tentativeDateKeys,
    meetings: calendar.meetings,
  })
}
