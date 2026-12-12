import {
  CALENDAR_TOKEN_USER_ID,
  CalendarOAuthEnvMissingError,
  CalendarTokenRevokedError,
  listBusyEventsWithBuffer,
  type CalendarBusyEventWithBuffer,
} from "@/lib/google-calendar/server"
import { listAllBookings, listBookings, type CalendarBookingFromApi } from "./bookings-repository"
import {
  clearCalendarAccessTokenCacheForTest,
  getCachedCalendarAccessToken,
} from "./google-token-cache"
import { getNotionWorkScheduleBusyIntervals } from "@/lib/chatbot/server/notion-work-schedule-busy"

export type { CalendarBookingFromApi } from "./bookings-repository"

const FREE_BUSY_TTL_MS = 15 * 1000
const FREE_BUSY_STALE_MS = 60 * 1000
const RANGE_BUCKET_MS = 15 * 60 * 1000
const CACHE_TIME_ZONE = "Asia/Tokyo"

export type CalendarFreeBusyValue = {
  busy: CalendarBusyEventWithBuffer[]
  bookings: CalendarBookingFromApi[]
}

export type CalendarFreeBusyTimings = {
  db: number
  oauthRefresh: number
  gcal: number
}

export type CalendarFreeBusyResult = CalendarFreeBusyValue & {
  code?: string
  status: number
  timings: CalendarFreeBusyTimings
  cache: "hit" | "miss" | "stale" | "bypass"
}

type FreeBusyCacheEntry = {
  value: CalendarFreeBusyValue
  expiresAt: number
  staleUntil: number
}

// Next bundles the history and calendar routes separately within one server process.
const shared = globalThis as typeof globalThis & {
  bookingAvailability?: {
    cache: Map<string, FreeBusyCacheEntry>
    inflight: Map<string, Promise<CalendarFreeBusyResult>>
    revision: number
  }
}
const availability = shared.bookingAvailability ??= { cache: new Map(), inflight: new Map(), revision: 0 }
const { cache: freeBusyCache, inflight: freeBusyInflight } = availability
const SURFACED_CALENDAR_CODES = new Set([
  "calendar_token_revoked",
  "calendar_token_not_connected",
  "calendar_oauth_env_missing",
])

function nowMs(): number {
  return Date.now()
}

function elapsedSince(start: number): number {
  return Math.round(performance.now() - start)
}

function floorBucket(value: string): string {
  const time = new Date(value).getTime()
  return String(Math.floor(time / RANGE_BUCKET_MS) * RANGE_BUCKET_MS)
}

function cacheKey(userId: string, teamId: string | null, timeMin: string, timeMax: string, isCalendarAdmin: boolean): string {
  return `${userId}:${teamId ?? "self"}:${isCalendarAdmin ? "admin" : "user"}:${CACHE_TIME_ZONE}:${floorBucket(timeMin)}:${floorBucket(timeMax)}`
}

function withCalendarIssueLog<T extends CalendarFreeBusyResult>(result: T, userId: string): T {
  if (result.code && SURFACED_CALENDAR_CODES.has(result.code)) {
    console.warn(`[calendar-free-busy] code=${result.code} userId=${userId} at=${new Date().toISOString()}`)
  }
  return result
}

export async function getCalendarFreeBusyForUser(input: {
  userId: string
  teamId: string | null
  timeMin: string
  timeMax: string
  calendarId: string | undefined
  isCalendarAdmin?: boolean
  useCache?: boolean
}): Promise<CalendarFreeBusyResult> {
  const { userId, teamId, timeMin, timeMax, isCalendarAdmin = false, useCache = true } = input
  let bookingUserIds = [userId]
  if (teamId && !isCalendarAdmin) {
    const { listTeamMemberUserIds } = await import("@/lib/booking/server/team-access")
    const members = await listTeamMemberUserIds(userId, teamId)
    if (!members) {
      return {
        busy: [], bookings: [], code: "team_not_found", status: 404,
        timings: { db: 0, oauthRefresh: 0, gcal: 0 }, cache: "bypass",
      }
    }
    bookingUserIds = members
  }
  const authorized = { ...input, bookingUserIds }
  const key = cacheKey(userId, teamId, timeMin, timeMax, isCalendarAdmin)
    + (teamId ? JSON.stringify([...bookingUserIds].sort()) : "")
  const now = nowMs()
  const cached = useCache ? freeBusyCache.get(key) : undefined
  if (cached && cached.expiresAt > now) {
    return {
      ...cached.value,
      status: 200,
      timings: { db: 0, oauthRefresh: 0, gcal: 0 },
      cache: "hit",
    }
  }
  if (cached && cached.staleUntil > now) {
    if (!freeBusyInflight.has(key)) {
      const refresh = loadCalendarFreeBusyForUser(authorized, key, true, availability.revision).finally(() => {
        freeBusyInflight.delete(key)
      })
      freeBusyInflight.set(key, refresh)
      void refresh.catch((error) => {
        console.warn(`[calendar-free-busy] stale refresh failed userId=${userId} at=${new Date().toISOString()}`, error)
      })
    }
    return {
      ...cached.value,
      status: 200,
      timings: { db: 0, oauthRefresh: 0, gcal: 0 },
      cache: "stale",
    }
  }

  if (useCache) {
    const inflight = freeBusyInflight.get(key)
    if (inflight) return inflight
    const refresh = loadCalendarFreeBusyForUser(authorized, key, false, availability.revision).finally(() => {
      freeBusyInflight.delete(key)
    })
    freeBusyInflight.set(key, refresh)
    return refresh
  }

  return loadCalendarFreeBusyForUser(authorized, key, false, availability.revision)
}

async function loadCalendarFreeBusyForUser(input: {
  bookingUserIds: string[]
  userId: string
  teamId: string | null
  timeMin: string
  timeMax: string
  calendarId: string | undefined
  isCalendarAdmin?: boolean
  useCache?: boolean
}, key: string, backgroundRefresh: boolean, cacheRevision: number): Promise<CalendarFreeBusyResult> {
  const { userId, timeMin, timeMax, calendarId, isCalendarAdmin = false, useCache = true } = input
  const timings: CalendarFreeBusyTimings = { db: 0, oauthRefresh: 0, gcal: 0 }
  const dbStarted = performance.now()
  let bookings: CalendarBookingFromApi[]
  if (isCalendarAdmin) {
    bookings = await listAllBookings(timeMin, timeMax)
  } else {
    bookings = await listBookings(timeMin, timeMax, input.bookingUserIds)
  }
  timings.db = elapsedSince(dbStarted)

  if (!calendarId) {
    return {
      code: "calendar_busy_source_missing",
      busy: [],
      bookings,
      status: 503,
      timings,
      cache: useCache ? "miss" : "bypass",
    }
  }

  let accessToken: string
  try {
    const tokenResult = await getCachedCalendarAccessToken(CALENDAR_TOKEN_USER_ID)
    accessToken = tokenResult.token
    timings.oauthRefresh = tokenResult.refreshMs
  } catch (error) {
    if (error instanceof Error && error.message === "calendar_token_not_connected") {
      return withCalendarIssueLog({
        code: "calendar_token_not_connected",
        busy: [],
        bookings,
        status: 200,
        timings,
        cache: useCache ? "miss" : "bypass",
      }, userId)
    }
    if (error instanceof CalendarTokenRevokedError || error instanceof CalendarOAuthEnvMissingError) {
      return withCalendarIssueLog({
        code: error.code,
        busy: [],
        bookings,
        status: error instanceof CalendarTokenRevokedError ? 401 : 503,
        timings,
        cache: useCache ? "miss" : "bypass",
      }, userId)
    }
    throw error
  }

  let busy: CalendarBusyEventWithBuffer[]
  try {
    const gcalStarted = performance.now()
    const [calendarBusy, notionWorkBusy] = await Promise.all([
      listBusyEventsWithBuffer(calendarId, timeMin, timeMax, accessToken),
      getNotionWorkScheduleBusyIntervals({ from: timeMin, to: timeMax, ...(!useCache && { useCache: false }) }),
    ])
    busy = [
      ...calendarBusy,
      ...notionWorkBusy.map((slot): CalendarBusyEventWithBuffer => ({
        ...slot,
        bufferHours: null,
        bufferBeforeHours: 0,
        bufferAfterHours: 0,
        summary: "IB_仕事",
      })),
    ]
    timings.gcal = elapsedSince(gcalStarted)
  } catch (error) {
    if (error instanceof CalendarTokenRevokedError || error instanceof CalendarOAuthEnvMissingError) {
      return withCalendarIssueLog({
        code: error.code,
        busy: [],
        bookings,
        status: error instanceof CalendarTokenRevokedError ? 401 : 503,
        timings,
        cache: useCache ? "miss" : "bypass",
      }, userId)
    }
    throw error
  }

  const scrubbedBusy = isCalendarAdmin
    ? busy
    : busy.map((slot) => ({
        ...slot,
        summary: null,
        bufferBeforeHours: null,
        bufferAfterHours: null,
      }))

  const bookingTimePairs = new Set(
    bookings.map((booking) => `${new Date(booking.start).getTime()}|${new Date(booking.end).getTime()}`),
  )
  const value = {
    busy: scrubbedBusy.filter(
      (slot) => !bookingTimePairs.has(`${new Date(slot.start).getTime()}|${new Date(slot.end).getTime()}`),
    ),
    bookings,
  }

  if (useCache && cacheRevision === availability.revision) {
    const refreshedAt = nowMs()
    freeBusyCache.set(key, {
      value,
      expiresAt: refreshedAt + FREE_BUSY_TTL_MS,
      staleUntil: refreshedAt + FREE_BUSY_TTL_MS + FREE_BUSY_STALE_MS,
    })
  }

  return {
    ...value,
    status: 200,
    timings,
    cache: backgroundRefresh ? "stale" : useCache ? "miss" : "bypass",
  }
}

export function calendarErrorStatus(error: unknown): { code: string; status: number } {
  if (error instanceof CalendarTokenRevokedError) {
    return { code: error.code, status: 401 }
  }
  if (error instanceof CalendarOAuthEnvMissingError) {
    return { code: error.code, status: 503 }
  }
  return { code: "calendar_free_busy_failed", status: 503 }
}

export function invalidateCalendarFreeBusyCacheForUser(userId: string, teamId?: string | null): void {
  availability.revision += 1
  const prefix = `${userId}:${teamId ?? "self"}:`
  for (const key of freeBusyCache.keys()) {
    const matchesUser = teamId === undefined ? key.startsWith(`${userId}:`) : key.startsWith(prefix)
    const matchesTeam = typeof teamId === "string" && key.includes(`:${teamId}:`)
    if (matchesUser || matchesTeam) {
      freeBusyCache.delete(key)
    }
  }
  for (const key of freeBusyInflight.keys()) {
    const matchesUser = teamId === undefined ? key.startsWith(`${userId}:`) : key.startsWith(prefix)
    const matchesTeam = typeof teamId === "string" && key.includes(`:${teamId}:`)
    if (matchesUser || matchesTeam) {
      freeBusyInflight.delete(key)
    }
  }
}

export function invalidateCalendarFreeBusyCache(): void {
  availability.revision += 1
  freeBusyCache.clear()
  freeBusyInflight.clear()
}

export function clearCalendarFreeBusyCachesForTest(): void {
  if (process.env.NODE_ENV !== "test") return
  invalidateCalendarFreeBusyCache()
  clearCalendarAccessTokenCacheForTest()
}
