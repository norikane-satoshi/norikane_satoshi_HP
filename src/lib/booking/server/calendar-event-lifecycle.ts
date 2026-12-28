import type { BookingCalendarEvent, Prisma } from "@prisma/client"

import { calendarBookingSummary } from "@/lib/booking/domain/calendar-summary"
import { normalizeBookingDateKeys } from "@/lib/booking/domain/form-schema"
import { addDateKeyDays, isMeetingTitle } from "@/lib/booking/domain/meeting"
import {
  createCalendarEvent,
  deleteCalendarEventWithAccessToken,
  getCalendarEvent,
  HP_BOOKING_CANCEL_ACK_KEY,
  HP_BOOKING_CANCEL_REQUESTED_KEY,
  requestCalendarEventCancellation,
  updateCalendarEvent,
  type CalendarEventSnapshot,
} from "@/lib/google-calendar/server"
import { prisma } from "@/lib/prisma"

export const BOOKING_CALENDAR_EVENT_STATUS = {
  pendingCreate: "PENDING_CREATE",
  pendingUpdate: "PENDING_UPDATE",
  confirmed: "CONFIRMED",
  pendingDelete: "PENDING_DELETE",
  superseded: "SUPERSEDED",
  cancelled: "CANCELLED",
} as const

export type BookingCalendarEventStatus =
  (typeof BOOKING_CALENDAR_EVENT_STATUS)[keyof typeof BOOKING_CALENDAR_EVENT_STATUS]

export type BookingCalendarEventIntent = {
  eventId: string
  startValue: string
  endValue: string
  dateOnly: boolean
  summary: string
  description: string
  colorId: string
  notionTaskType?: "仮押さえ" | "本予約"
  transparency?: "opaque" | "transparent"
}

/** What the calendar entry carries from its booking, besides the entry itself. */
type CalendarGroupFields = {
  customerName?: string
  customerCompany?: string
  notionContext?: NotionContext
  bufferBeforeHours?: number | null
  bufferAfterHours?: number | null
}

/** IB_仕事's 文脈: where the owner is for the booking. Other 文脈 tags on the row are left to the owner. */
export type NotionContext = "ホーム" | "オフィス" | "外出"
const ON_SITE_MEMO_LINE = /^\s*作業場所[^:：\n]*[:：]\s*先方/mu

/** Meetings are taken from home; work at the client's place is out; other work is at the studio. */
export function bookingNotionContext(summary: string, memo: string | null | undefined): NotionContext {
  if (isMeetingTitle(summary)) return "ホーム"
  return ON_SITE_MEMO_LINE.test(memo ?? "") ? "外出" : "オフィス"
}

export function buildRequestedDateCalendarEventIntents(input: {
  bookingGroupId: string
  dates: string[]
  summary: string
  description: string
  notionTaskType?: "仮押さえ" | "本予約"
  /** What each date holds (立ち会い, 仕込み…); appended to that day's event title. */
  dateLabels?: Record<string, string>
}): BookingCalendarEventIntent[] {
  const baseEventId = input.bookingGroupId.toLowerCase().replace(/[^a-v0-9]/g, "")
  // One all-day event per requested date: each event becomes one IB_仕事 row
  // (one row = one working day), so day-rate fees add up per day.
  return normalizeBookingDateKeys(input.dates).map((date, index) => {
    const label = input.dateLabels?.[date]
    return {
      eventId: index === 0 ? baseEventId : `${baseEventId}${date.replaceAll("-", "")}`,
      startValue: date,
      endValue: addDateKeyDays(date, 1),
      dateOnly: true,
      summary: label ? `${input.summary}（${label}）` : input.summary,
      description: input.description,
      colorId: "4",
      notionTaskType: input.notionTaskType ?? "仮押さえ",
      transparency: "transparent",
    }
  })
}

export type CalendarEventSyncResult = {
  eventId: string
  action: "created" | "updated" | "delete_requested" | "deleted" | "verified" | "skipped"
  ok: boolean
}

export function allCalendarEventSyncsSucceeded(results: CalendarEventSyncResult[]): boolean {
  return results.length > 0 && results.every((result) => result.ok)
}

function errorCode(error: unknown): string {
  if (error && typeof error === "object") {
    const candidate = error as { code?: unknown; name?: unknown }
    if (typeof candidate.code === "string" && candidate.code) return candidate.code.slice(0, 100)
    if (typeof candidate.name === "string" && candidate.name) return candidate.name.slice(0, 100)
  }
  return "calendar_event_sync_failed"
}

function assertCalendarEventOwnership(
  existing: Pick<CalendarEventSnapshot, "bookingGroupId" | "privateProperties">,
  event: Pick<BookingCalendarEvent, "bookingGroupId">,
): void {
  const groupId = existing.bookingGroupId ?? existing.privateProperties?.booking_group_id
  if (groupId && groupId !== event.bookingGroupId) {
    throw Object.assign(new Error("Google Calendar event belongs to another booking group"), {
      code: "calendar_event_ownership_mismatch",
    })
  }
}

function sameCalendarValue(left: string, right: string, dateOnly: boolean): boolean {
  if (dateOnly) return left === right
  const leftTime = new Date(left).getTime()
  const rightTime = new Date(right).getTime()
  return Number.isFinite(leftTime) && Number.isFinite(rightTime) && leftTime === rightTime
}

async function preserveObservedBookingConfirmation(
  existing: CalendarEventSnapshot,
  event: BookingCalendarEvent,
): Promise<BookingCalendarEvent> {
  if (existing.notionTaskType !== "本予約" || event.notionTaskType === "本予約") return event
  const data = {
    notionTaskType: "本予約",
    summary: calendarBookingSummary(event.summary, "本予約"),
    transparency: existing.transparency === "opaque" || existing.transparency === "transparent"
      ? existing.transparency
      : event.transparency,
  }
  await prisma.bookingCalendarEvent.update({ where: { eventId: event.eventId }, data })
  return { ...event, ...data }
}

/**
 * Once cc-notion has made the booking's IB_仕事 row, the event mirrors that row: its title, time, memo and
 * task type are the owner's. Writing the original request back would erase the owner's edits in the row.
 */
function isLinkedToNotionRow(existing: Pick<CalendarEventSnapshot, "privateProperties">): boolean {
  return Boolean(existing.privateProperties?.notion_page_id)
}

function calendarProjectionMatches(
  existing: {
    start?: string
    end?: string
    dateOnly?: boolean
    summary?: string
    description?: string
    colorId?: string
    notionTaskType?: string
    transparency?: string
    privateProperties: Record<string, string>
  },
  event: BookingCalendarEvent,
  groupFields: CalendarGroupFields,
): boolean {
  if (!existing.start || !existing.end || existing.dateOnly === undefined) return true
  const expectedTransparency = event.transparency ?? "opaque"
  const contentMatches = isLinkedToNotionRow(existing) || (
    existing.dateOnly === event.dateOnly
    && sameCalendarValue(existing.start, event.startValue, event.dateOnly)
    && sameCalendarValue(existing.end, event.endValue, event.dateOnly)
    && existing.summary === calendarBookingSummary(event.summary, event.notionTaskType)
    && existing.description === event.description
    && existing.notionTaskType === (event.notionTaskType ?? undefined)
  )
  return contentMatches
    && existing.colorId === event.colorId
    && (existing.transparency ?? "opaque") === expectedTransparency
    && (groupFields.customerName === undefined || existing.privateProperties?.customer_name === groupFields.customerName)
    && (groupFields.customerCompany === undefined || (existing.privateProperties?.customer_company ?? "") === groupFields.customerCompany)
    && (groupFields.notionContext === undefined || existing.privateProperties?.notion_context === groupFields.notionContext)
}

async function updateCalendarEventFromIntent(input: {
  event: BookingCalendarEvent
  calendarId: string
  accessToken: string
  groupFields: CalendarGroupFields
  keepContent?: boolean
}): Promise<void> {
  const { event, calendarId, accessToken, groupFields, keepContent } = input
  await updateCalendarEvent({
    calendarId,
    eventId: event.eventId,
    accessToken,
    ...(keepContent ? {} : {
      start: event.startValue,
      end: event.endValue,
      dateOnly: event.dateOnly,
      summary: calendarBookingSummary(event.summary, event.notionTaskType),
      description: event.description,
      notionTaskType: event.notionTaskType === "本予約" ? "本予約" as const : "仮押さえ" as const,
    }),
    colorId: event.colorId,
    bookingGroupId: event.bookingGroupId,
    ...groupFields,
    transparency: event.transparency === "transparent" ? "transparent" : "opaque",
  })
}

export function calendarEventCreateData(
  bookingGroupId: string,
  intent: BookingCalendarEventIntent,
): Prisma.BookingCalendarEventCreateManyInput {
  return {
    bookingGroupId,
    ...intent,
    notionTaskType: intent.notionTaskType ?? null,
    transparency: intent.transparency ?? null,
    status: BOOKING_CALENDAR_EVENT_STATUS.pendingCreate,
  }
}

export async function persistCalendarEventIntents(
  tx: Prisma.TransactionClient,
  bookingGroupId: string,
  intents: BookingCalendarEventIntent[],
): Promise<void> {
  if (intents.length === 0) return
  await tx.bookingCalendarEvent.createMany({
    data: intents.map((intent) => calendarEventCreateData(bookingGroupId, intent)),
  })
}

async function markAttempt(eventId: string): Promise<void> {
  await prisma.bookingCalendarEvent.update({
    where: { eventId },
    data: {
      attemptCount: { increment: 1 },
      lastAttemptAt: new Date(),
      lastErrorCode: null,
    },
  })
}

async function markFailure(eventId: string, error: unknown): Promise<void> {
  await prisma.bookingCalendarEvent.update({
    where: { eventId },
    data: { lastErrorCode: errorCode(error) },
  })
}

export async function syncCalendarCancellation(input: {
  calendarId: string
  accessToken: string
  eventId: string
  bookingGroupId: string
  requireGroupMarker?: boolean
}): Promise<boolean> {
  const existing = await getCalendarEvent(input)
  if (!existing) return true
  if (input.requireGroupMarker && !(existing.bookingGroupId ?? existing.privateProperties.booking_group_id)) return false
  assertCalendarEventOwnership(existing, input)
  if (existing.privateProperties[HP_BOOKING_CANCEL_ACK_KEY] === "1") {
    const { calendarId, accessToken, eventId } = input
    await deleteCalendarEventWithAccessToken({ calendarId, accessToken, eventId })
    return true
  }
  if (existing.privateProperties[HP_BOOKING_CANCEL_REQUESTED_KEY] !== "1" || existing.transparency !== "transparent") {
    await requestCalendarEventCancellation(input)
  }
  return false
}

export async function syncCalendarEventIntent(input: {
  event: BookingCalendarEvent
  calendarId: string
  accessToken: string
  verifyConfirmed?: boolean
}): Promise<CalendarEventSyncResult> {
  const { calendarId, accessToken } = input
  let event = input.event
  const status = event.status as BookingCalendarEventStatus
  if (status === BOOKING_CALENDAR_EVENT_STATUS.cancelled) {
    return { eventId: event.eventId, action: "skipped", ok: true }
  }

  await markAttempt(event.eventId)
  try {
    if (status === BOOKING_CALENDAR_EVENT_STATUS.pendingDelete) {
      const complete = await syncCalendarCancellation({
        calendarId, accessToken, bookingGroupId: event.bookingGroupId, eventId: event.eventId,
      })
      if (!complete) {
        await prisma.bookingCalendarEvent.update({
          where: { eventId: event.eventId },
          data: { lastVerifiedAt: new Date(), lastErrorCode: null },
        })
        return { eventId: event.eventId, action: "delete_requested", ok: false }
      }
      await prisma.bookingCalendarEvent.update({
        where: { eventId: event.eventId },
        data: {
          status: BOOKING_CALENDAR_EVENT_STATUS.cancelled,
          lastVerifiedAt: new Date(),
          lastErrorCode: null,
        },
      })
      return { eventId: event.eventId, action: "deleted", ok: true }
    }

    const group = await prisma.bookingGroup.findUnique({
      where: { id: event.bookingGroupId },
      select: { contactName: true, companyName: true, memo: true, bufferBeforeHours: true, bufferAfterHours: true },
    })
    const groupFields: CalendarGroupFields = group
      ? {
          bufferBeforeHours: group.bufferBeforeHours,
          bufferAfterHours: group.bufferAfterHours,
          customerName: group.contactName,
          customerCompany: group.companyName ?? "",
          notionContext: bookingNotionContext(event.summary, group.memo),
        }
      : {}

    if (status === BOOKING_CALENDAR_EVENT_STATUS.confirmed && input.verifyConfirmed) {
      const existing = await getCalendarEvent({ calendarId, eventId: event.eventId, accessToken })
      if (existing) {
        assertCalendarEventOwnership(existing, event)
        event = await preserveObservedBookingConfirmation(existing, event)
        if (!calendarProjectionMatches(existing, event, groupFields)) {
          await updateCalendarEventFromIntent({
            event, calendarId, accessToken, groupFields, keepContent: isLinkedToNotionRow(existing),
          })
          await prisma.bookingCalendarEvent.update({
            where: { eventId: event.eventId },
            data: { lastVerifiedAt: new Date(), lastErrorCode: null },
          })
          return { eventId: event.eventId, action: "updated", ok: true }
        }
        await prisma.bookingCalendarEvent.update({
          where: { eventId: event.eventId },
          data: { lastVerifiedAt: new Date(), lastErrorCode: null },
        })
        return { eventId: event.eventId, action: "verified", ok: true }
      }
    }

    if (status === BOOKING_CALENDAR_EVENT_STATUS.pendingUpdate) {
      const existing = await getCalendarEvent({ calendarId, eventId: event.eventId, accessToken })
      if (existing) {
        assertCalendarEventOwnership(existing, event)
        event = await preserveObservedBookingConfirmation(existing, event)
        await updateCalendarEventFromIntent({ event, calendarId, accessToken, groupFields })
      } else {
        await createCalendarEvent({
          calendarId,
          eventId: event.eventId,
          start: event.startValue,
          end: event.endValue,
          dateOnly: event.dateOnly,
          summary: calendarBookingSummary(event.summary, event.notionTaskType),
          description: event.description,
          colorId: event.colorId,
          accessToken,
          bookingGroupId: event.bookingGroupId,
          ...groupFields,
          notionTaskType: event.notionTaskType === "本予約" ? "本予約" : "仮押さえ",
          transparency: event.transparency === "opaque" ? "opaque" : event.transparency === "transparent" ? "transparent" : undefined,
        })
      }
      await prisma.bookingCalendarEvent.update({
        where: { eventId: event.eventId },
        data: {
          status: BOOKING_CALENDAR_EVENT_STATUS.confirmed,
          lastVerifiedAt: new Date(),
          lastErrorCode: null,
        },
      })
      return { eventId: event.eventId, action: existing ? "updated" : "created", ok: true }
    }

    await createCalendarEvent({
      calendarId,
      eventId: event.eventId,
      start: event.startValue,
      end: event.endValue,
      dateOnly: event.dateOnly,
      summary: calendarBookingSummary(event.summary, event.notionTaskType),
      description: event.description,
      colorId: event.colorId,
      accessToken,
      bookingGroupId: event.bookingGroupId,
      ...groupFields,
      notionTaskType: event.notionTaskType === "本予約" ? "本予約" : "仮押さえ",
      transparency: event.transparency === "opaque" ? "opaque" : event.transparency === "transparent" ? "transparent" : undefined,
    })
    await prisma.bookingCalendarEvent.update({
      where: { eventId: event.eventId },
      data: {
        status: BOOKING_CALENDAR_EVENT_STATUS.confirmed,
        lastVerifiedAt: new Date(),
        lastErrorCode: null,
      },
    })
    return { eventId: event.eventId, action: "created", ok: true }
  } catch (error) {
    await markFailure(event.eventId, error)
    return {
      eventId: event.eventId,
      action: status === BOOKING_CALENDAR_EVENT_STATUS.pendingDelete ? "delete_requested" : "created",
      ok: false,
    }
  }
}

export async function syncBookingGroupCalendarEvents(input: {
  bookingGroupId: string
  calendarId: string
  accessToken: string
  verifyConfirmed?: boolean
  eventIds?: string[]
}): Promise<CalendarEventSyncResult[]> {
  const events = await prisma.bookingCalendarEvent.findMany({
    where: {
      bookingGroupId: input.bookingGroupId,
      ...(input.eventIds ? { eventId: { in: input.eventIds } } : {}),
      status: input.verifyConfirmed
        ? { not: BOOKING_CALENDAR_EVENT_STATUS.cancelled }
        : { in: [
            BOOKING_CALENDAR_EVENT_STATUS.pendingCreate,
            BOOKING_CALENDAR_EVENT_STATUS.pendingUpdate,
            BOOKING_CALENDAR_EVENT_STATUS.pendingDelete,
          ] },
    },
    orderBy: { createdAt: "asc" },
  })
  const results: CalendarEventSyncResult[] = []
  for (const event of events) {
    results.push(await syncCalendarEventIntent({
      event,
      calendarId: input.calendarId,
      accessToken: input.accessToken,
      verifyConfirmed: input.verifyConfirmed,
    }))
  }
  return results
}

async function beginCalendarChange(
  tx: Prisma.TransactionClient,
  id: string,
  updatedAt: Date,
  status: "PENDING_GCAL_DELETE" | "PENDING_GCAL_REPLACE",
) {
  const { count } = await tx.bookingGroup.updateMany({
    where: { id, updatedAt },
    data: { status, pendingExpiresAt: new Date(Date.now() + 60_000) },
  })
  return count === 1
}

export async function cancelBookingGroupCalendarEvents(input: {
  expectedUpdatedAt?: Date
  bookingGroupId: string
  calendarId: string
  accessToken: string
}): Promise<{ conflict?: boolean; complete: boolean; results: CalendarEventSyncResult[] }> {
  const group = await prisma.bookingGroup.findUnique({
    where: { id: input.bookingGroupId },
    include: {
      calendarEvents: true,
      timeSlots: { orderBy: { startTime: "asc" }, take: 1 },
    },
  })
  if (!group) return { complete: true, results: [] }

  const started = await prisma.$transaction(async (tx) => {
    if (!await beginCalendarChange(tx, group.id, input.expectedUpdatedAt ?? group.updatedAt, "PENDING_GCAL_DELETE")) return false
    if (group.calendarEvents.length === 0 && group.gcalEventId) {
      const slot = group.timeSlots[0]
      await tx.bookingCalendarEvent.create({
        data: {
          bookingGroupId: group.id,
          eventId: group.gcalEventId,
          startValue: slot?.startTime.toISOString() ?? "",
          endValue: slot?.endTime.toISOString() ?? "",
          dateOnly: false,
          summary: `【仮キープ】${group.projectTitle} / ${group.contactName}`,
          description: group.memo ?? "",
          colorId: "9",
          notionTaskType: "仮押さえ",
          status: BOOKING_CALENDAR_EVENT_STATUS.pendingDelete,
        },
      })
    } else {
      await tx.bookingCalendarEvent.updateMany({
        where: { bookingGroupId: group.id, status: { not: BOOKING_CALENDAR_EVENT_STATUS.cancelled } },
        data: { status: BOOKING_CALENDAR_EVENT_STATUS.pendingDelete },
      })
    }
    return true
  })
  if (!started) return { conflict: true, complete: false, results: [] }
  return settleBookingGroupCancellation(input)
}

/**
 * Deletes the entries the owner's calendar has acknowledged; the booking is cancelled once none is left.
 * The acknowledgement arrives about a minute after the request, so this is run again later.
 */
export async function settleBookingGroupCancellation(input: {
  bookingGroupId: string
  calendarId: string
  accessToken: string
}): Promise<{ complete: boolean; results: CalendarEventSyncResult[] }> {
  const results = await syncBookingGroupCalendarEvents(input)
  const remaining = await prisma.bookingCalendarEvent.count({
    where: {
      bookingGroupId: input.bookingGroupId,
      status: { not: BOOKING_CALENDAR_EVENT_STATUS.cancelled },
    },
  })
  const complete = remaining === 0
  if (complete) {
    await prisma.$transaction([
      prisma.bookingTimeSlot.updateMany({
        where: { bookingGroupId: input.bookingGroupId },
        data: { status: "CANCELLED" },
      }),
      prisma.bookingGroup.update({
        where: { id: input.bookingGroupId },
        data: { status: "CANCELLED", gcalEventId: null, pendingExpiresAt: null },
      }),
    ])
  }
  return { complete, results }
}

export async function replaceBookingGroupCalendarEventIntents(input: {
  expectedUpdatedAt: Date
  updateDetails: (tx: Prisma.TransactionClient) => Promise<void>
  bookingGroupId: string
  intents: BookingCalendarEventIntent[]
  calendarId: string
  accessToken: string
}): Promise<{
  complete: boolean
  conflict?: boolean
  upsertResults: CalendarEventSyncResult[]
  deleteResults: CalendarEventSyncResult[]
}> {
  const desiredIds = input.intents.map((intent) => intent.eventId)
  const started = await prisma.$transaction(async (tx) => {
    if (!await beginCalendarChange(tx, input.bookingGroupId, input.expectedUpdatedAt, "PENDING_GCAL_REPLACE")) return false
    await input.updateDetails(tx)
    for (const intent of input.intents) {
      const existing = await tx.bookingCalendarEvent.findUnique({ where: { eventId: intent.eventId } })
      const changed = Boolean(existing && (
        existing.startValue !== intent.startValue ||
        existing.endValue !== intent.endValue ||
        existing.dateOnly !== intent.dateOnly ||
        existing.summary !== intent.summary ||
        existing.description !== intent.description ||
        existing.colorId !== intent.colorId ||
        existing.notionTaskType !== (intent.notionTaskType ?? null) ||
        existing.transparency !== (intent.transparency ?? null)
      ))
      await tx.bookingCalendarEvent.upsert({
        where: { eventId: intent.eventId },
        create: calendarEventCreateData(input.bookingGroupId, intent),
        update: {
          ...intent,
          notionTaskType: intent.notionTaskType ?? null,
          transparency: intent.transparency ?? null,
          status: existing?.status === BOOKING_CALENDAR_EVENT_STATUS.cancelled
            ? BOOKING_CALENDAR_EVENT_STATUS.pendingCreate
            : changed
              ? BOOKING_CALENDAR_EVENT_STATUS.pendingUpdate
              : existing?.status,
          lastErrorCode: null,
        },
      })
    }
    await tx.bookingCalendarEvent.updateMany({
      where: {
        bookingGroupId: input.bookingGroupId,
        eventId: { notIn: desiredIds },
        status: { not: BOOKING_CALENDAR_EVENT_STATUS.cancelled },
      },
      data: { status: BOOKING_CALENDAR_EVENT_STATUS.superseded },
    })
    return true
  })
  if (!started) return { conflict: true, complete: false, upsertResults: [], deleteResults: [] }

  const upsertResults = await syncBookingGroupCalendarEvents({
    bookingGroupId: input.bookingGroupId,
    calendarId: input.calendarId,
    accessToken: input.accessToken,
    eventIds: desiredIds,
  })
  if (upsertResults.some((result) => !result.ok)) {
    return { complete: false, upsertResults, deleteResults: [] }
  }
  const continuation = await continueBookingGroupCalendarReplacement({
    bookingGroupId: input.bookingGroupId,
    calendarId: input.calendarId,
    accessToken: input.accessToken,
  })
  return { complete: continuation.complete, upsertResults, deleteResults: continuation.deleteResults }
}

export async function continueBookingGroupCalendarReplacement(input: {
  bookingGroupId: string
  calendarId: string
  accessToken: string
}): Promise<{ complete: boolean; deleteResults: CalendarEventSyncResult[] }> {
  const events = await prisma.bookingCalendarEvent.findMany({
    where: { bookingGroupId: input.bookingGroupId },
    orderBy: { createdAt: "asc" },
    select: { eventId: true, status: true },
  })
  const desired = events.filter((event) =>
    event.status !== BOOKING_CALENDAR_EVENT_STATUS.superseded
    && event.status !== BOOKING_CALENDAR_EVENT_STATUS.pendingDelete
    && event.status !== BOOKING_CALENDAR_EVENT_STATUS.cancelled)
  if (
    desired.length === 0
    || desired.some((event) => event.status !== BOOKING_CALENDAR_EVENT_STATUS.confirmed)
  ) {
    return { complete: false, deleteResults: [] }
  }

  const obsoleteIds = events
    .filter((event) =>
      event.status === BOOKING_CALENDAR_EVENT_STATUS.superseded
      || event.status === BOOKING_CALENDAR_EVENT_STATUS.pendingDelete)
    .map((event) => event.eventId)
  if (obsoleteIds.length > 0) {
    await prisma.bookingCalendarEvent.updateMany({
      where: {
        eventId: { in: obsoleteIds },
        status: BOOKING_CALENDAR_EVENT_STATUS.superseded,
      },
      data: { status: BOOKING_CALENDAR_EVENT_STATUS.pendingDelete },
    })
  }
  const deleteResults = obsoleteIds.length > 0
    ? await syncBookingGroupCalendarEvents({
        bookingGroupId: input.bookingGroupId,
        calendarId: input.calendarId,
        accessToken: input.accessToken,
        eventIds: obsoleteIds,
      })
    : []
  const remaining = await prisma.bookingCalendarEvent.count({
    where: {
      bookingGroupId: input.bookingGroupId,
      status: { in: [
        BOOKING_CALENDAR_EVENT_STATUS.superseded,
        BOOKING_CALENDAR_EVENT_STATUS.pendingDelete,
      ] },
    },
  })
  const complete = remaining === 0
  if (complete) {
    // A booking with a time (a meeting) is held like a new one; a date request goes back to waiting for a schedule.
    const timedSlots = await prisma.bookingTimeSlot.count({
      where: { bookingGroupId: input.bookingGroupId, status: { not: "CANCELLED" } },
    })
    await prisma.bookingGroup.update({
      where: { id: input.bookingGroupId },
      data: {
        status: timedSlots > 0 ? "CONFIRMED" : "NEEDS_SCHEDULE",
        gcalEventId: desired[0]?.eventId ?? null,
        pendingExpiresAt: null,
      },
    })
  }
  return { complete, deleteResults }
}
