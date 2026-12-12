import { bookingExternalWritesEnabled, BOOKING_EXTERNAL_WRITES_DISABLED } from "@/lib/booking/server/external-write-policy"

import type { BookingApiInput } from "@/lib/booking/domain/api-schema"
import { resolveConflictForFinalSubmit } from "@/lib/booking/domain/conflicts"
import {
  bookingDateRangeToSelection,
  type BookingDateSelection,
} from "@/lib/booking/domain/form-schema"
import { formatBookingDate, formatBookingSlot, formatRequestedBookingDates } from "@/lib/booking/domain/booking-display"
import { invalidateCalendarFreeBusyCacheForUser } from "@/lib/booking/server/calendar-free-busy/free-busy"
import { findConflictingBookings } from "@/lib/booking/server/conflicts"
import { BookingConflictError } from "@/lib/booking/server/errors"
import {
  allCalendarEventSyncsSucceeded,
  buildRequestedDateCalendarEventIntents,
  persistCalendarEventIntents,
  syncBookingGroupCalendarEvents,
  type BookingCalendarEventIntent,
} from "@/lib/booking/server/calendar-event-lifecycle"
import {
  sendBookingConfirmedEmail,
  sendBookingOwnerNotification,
  sendMeetingRequestEmail,
  type BookingEmailArgs,
} from "@/lib/booking/server/email"
import {
  CALENDAR_TOKEN_USER_ID,
  refreshCalendarAccessToken,
  type CalendarEventWriteInput,
} from "@/lib/google-calendar/server"
import { sendLineBookingReceipt } from "@/lib/line/messaging"
import { hasLockedDate } from "./requested-date-conflict"
import { dateKeysForSlot } from "@/lib/booking/domain/public-availability"
import { activeEvents } from "./calendar-event-rules"
import { meetingMethodFromTitle, formatMeetingSlot, isJstAllDayInterval, isOfferedMeetingSlot } from "@/lib/booking/domain/meeting"
import { settleBooking } from "@/lib/booking/server/settle-booking"
import { findMeetingDays } from "@/lib/booking/server/meeting-slots"
import { prisma } from "@/lib/prisma"
import { logPrivacySafeChatbotEvent } from "@/lib/chatbot/server/boundary-event-log"

export type CreateBookingResult = {
  body: unknown
  status: number
  headers?: HeadersInit
}

type CreateBookingFromApiInputArgs = {
  input: BookingApiInput
  notionTaskType?: CalendarEventWriteInput["notionTaskType"]
  originatedFrom?: "web" | "line_liff" | "chatbot"
  idempotencyKey?: string
  userId: string
  userEmail: string | null
  /** What each requested date holds, for a chat booking whose owner work days were placed around the attendance. */
  requestedDateLabels?: Record<string, string>
}

function nullable(value: string): string | null {
  const trimmed = value.trim()
  return trimmed === "" ? null : trimmed
}

/** Calendar event description; also rebuilt when a customer changes the booking. */
export function createDescription(input: BookingApiInput): string {
  const fields = [
    input.meetingMethod ? ["打ち合わせ", getScheduleLabel(input)] : ["候補日", getScheduleLabel(input)],
    ...(input.meetingMethod ? [["方法", input.meetingMethod]] : []),
    ["案件名", input.projectTitle],
    ["納期", formatBookingDate(input.dueDate)],
    ["会社名", input.companyName],
    ["氏名", input.contactName],
    ["メール", input.sessionEmail],
    ["TEL", input.phone],
    ["補足", input.memo],
  ].map(([label, value]) => `${label}: ${value.trim() || "-"}`)
  return fields.join("\n")
}

/** Calendar event title; also rebuilt when a customer changes the booking. */
export function createSummary(input: BookingApiInput): string {
  // 【打ち合わせ】 marks a meeting: it never locks the day (see isMeetingTitle).
  if (input.meetingMethod) return `【仮キープ】【打ち合わせ】${input.projectTitle}（${input.meetingMethod}） / ${input.contactName}`
  return `【仮キープ】${input.projectTitle} / ${input.contactName}`
}

type ReceiptInput = Pick<BookingApiInput, "projectTitle" | "memo" | "selectedSlots" | "requestedDates" | "requestedDateRange" | "meetingMethod">

function createBookingEmailArgs(
  input: ReceiptInput,
  to: string,
  bookingGroupId: string,
): BookingEmailArgs {
  return {
    to,
    projectTitle: input.projectTitle,
    selectedSlots: input.selectedSlots,
    requestedDates: getRequestedDateSelection(input)?.dates,
    bookingGroupId,
    workScopes: [],
    memo: input.memo,
    estimatedDuration: "consult",
  }
}

function getRequestedDateSelection(input: ReceiptInput): BookingDateSelection | null {
  if ((input.requestedDates ?? []).length > 0) return { dates: input.requestedDates }
  if (input.requestedDateRange) return bookingDateRangeToSelection(input.requestedDateRange)
  return null
}

function getScheduleLabel(input: ReceiptInput): string {
  if (input.meetingMethod && input.selectedSlots[0]) return formatMeetingSlot(input.selectedSlots[0])
  if (input.selectedSlots.length > 0) {
    return input.selectedSlots.map((slot) => formatBookingSlot(slot.start, slot.end)).join(" / ")
  }
  const requestedDateSelection = getRequestedDateSelection(input)
  return requestedDateSelection ? formatRequestedBookingDates(requestedDateSelection.dates) : "未定（日程は則兼と相談）"
}

async function warnOnEmailFailure(task: Promise<unknown>, tag: string) {
  try {
    await task
  } catch (error) {
    logPrivacySafeChatbotEvent({
      event: "booking_customer_email_failed",
      tag,
      errorCode: operationalErrorCode(error),
    })
  }
}

async function sendTentativeHoldEmail(
  input: ReceiptInput,
  to: string | null,
  bookingGroupId: string,
) {
  if (!to) return
  await warnOnEmailFailure(
    sendBookingConfirmedEmail(createBookingEmailArgs(input, to, bookingGroupId)),
    "tentative_hold",
  )
}

async function sendCustomerReceipt(
  input: ReceiptInput,
  to: string | null,
  bookingGroupId: string,
  scheduleLabel: string,
  lineUserId: string | null,
) {
  if (lineUserId) {
    const result = await sendLineBookingReceipt({
      lineUserId,
      projectTitle: input.projectTitle,
      scheduleLabel,
      ...(input.meetingMethod ? { meetingMethod: input.meetingMethod } : {}),
    })
    if (!result.ok) {
      logPrivacySafeChatbotEvent({
        event: "booking_line_receipt_failed",
        status: result.status,
        errorCode: "line_receipt_failed",
      })
    }
    return
  }

  if (input.meetingMethod) {
    if (!to) return
    await warnOnEmailFailure(
      sendMeetingRequestEmail({
        to,
        projectTitle: input.projectTitle,
        scheduleLabel,
        meetingMethod: input.meetingMethod,
        bookingGroupId,
        memo: input.memo,
      }),
      "meeting_request",
    )
    return
  }

  await sendTentativeHoldEmail(input, to, bookingGroupId)
}

export async function confirmRecoveredBooking(bookingGroupId: string, eventId: string | null) {
  const group = await prisma.bookingGroup.findUnique({
    where: { id: bookingGroupId },
    select: {
      customerEmail: true, lineUserId: true, projectTitle: true, memo: true, originatedFrom: true,
      timeSlots: { orderBy: { startTime: "asc" }, select: { startTime: true, endTime: true } },
      calendarEvents: { select: { summary: true, status: true } },
    },
  })
  const won = await settleBooking(bookingGroupId, "CONFIRMED", eventId, "PENDING_GCAL")
  if (!won || !group || !(group.customerEmail || group.lineUserId)) return won
  const input: ReceiptInput = {
    projectTitle: group.projectTitle,
    memo: group.originatedFrom === "chatbot" ? (group.memo ?? "").replace(/^希望日: [^\n]*\n?/u, "") : group.memo ?? "",
    selectedSlots: group.timeSlots.map(slot => ({ start: slot.startTime.toISOString(), end: slot.endTime.toISOString() })),
    requestedDates: [],
    meetingMethod: activeEvents(group).map(event => meetingMethodFromTitle(event.summary)).find(Boolean) ?? "",
  }
  await sendCustomerReceipt(input, group.customerEmail, bookingGroupId, getScheduleLabel(input), group.lineUserId)
  return true
}

/** The LINE user of a LINE-login account. The LINE login and Messaging API channels share one provider, so it is also the push target. */
async function findLineUserId(userId: string): Promise<string | null> {
  const account = await prisma.account.findFirst({
    where: { userId, provider: "line" },
    select: { providerAccountId: true },
  })
  return account?.providerAccountId ?? null
}

/**
 * Tells the owner about a booking sent from the web or LINE calendar, and about every meeting.
 * A chatbot work-day booking gets its own notice from the chatbot route.
 */
async function notifyOwner(
  input: BookingApiInput,
  bookingGroupId: string,
  contactEmail: string | null,
  originatedFrom: "web" | "line_liff" | "chatbot",
) {
  const source = originatedFrom === "chatbot"
    ? { tag: "チャットボット", place: "チャットボット" }
    : originatedFrom === "line_liff"
      ? { tag: "LINE", place: "公式LINEの予約カレンダー" }
      : { tag: "Web", place: "HPの予約カレンダー" }
  const meeting = Boolean(input.meetingMethod)
  try {
    await sendBookingOwnerNotification({
      subject: meeting
        ? `【${source.tag}打ち合わせ予約】${input.projectTitle}`
        : `【${source.tag}予約通知】${input.projectTitle}`,
      replyTo: contactEmail ?? undefined,
      lines: [
        `${source.place}から${meeting ? "打ち合わせの" : ""}申し込みがありました。`,
        "",
        createDescription({ ...input, sessionEmail: contactEmail ?? "" }),
        `予約番号: ${bookingGroupId}`,
      ],
    })
  } catch (error) {
    logPrivacySafeChatbotEvent({
      event: "booking_owner_notification_failed",
      errorCode: operationalErrorCode(error),
    })
  }
}

async function refreshStoredCalendarToken() {
  const storedToken = await prisma.calendarToken.findUnique({
    where: { userId: CALENDAR_TOKEN_USER_ID },
  })

  if (!storedToken) throw new Error("Google Calendar token is not connected")

  const refreshed = await refreshCalendarAccessToken(storedToken.refreshToken)
  await prisma.calendarToken.update({
    where: { userId: CALENDAR_TOKEN_USER_ID },
    data: {
      accessToken: refreshed.accessToken,
      expiresAt: refreshed.expiresAt,
      scope: refreshed.scope,
    },
  })

  return refreshed.accessToken
}

function sanitizeGcalEventId(id: string): string {
  return id.toLowerCase().replace(/[^a-v0-9]/g, "")
}

function operationalErrorCode(error: unknown): string {
  if (error && typeof error === "object" && "code" in error) {
    const code = error.code
    if (typeof code === "string" && /^[a-z0-9][a-z0-9_.:-]{0,119}$/i.test(code)) return code
  }
  if (error instanceof Error && /^[a-z0-9][a-z0-9_.:-]{0,119}$/i.test(error.name)) {
    return error.name
  }
  return "unknown_error"
}

export async function createBookingFromApiInput({
  input,
  notionTaskType,
  originatedFrom,
  idempotencyKey,
  userId,
  userEmail,
  requestedDateLabels,
}: CreateBookingFromApiInputArgs): Promise<CreateBookingResult> {
  if (!bookingExternalWritesEnabled()) {
    return { body: { error: BOOKING_EXTERNAL_WRITES_DISABLED }, status: 503 }
  }

  const slots = input.selectedSlots
  const primarySlot = slots[0]
  const hasSelectedSlots = slots.length > 0
  const scheduleLabel = getScheduleLabel(input)
  const calendarId = process.env.GOOGLE_CALENDAR_BUSY_SOURCE_ID
  const teamId = input.teamId ?? null
  const requestedDateSelection = hasSelectedSlots ? null : getRequestedDateSelection(input)
  const lineUserId = input.entryPoint === "line_liff" ? await findLineUserId(userId) : null
  const storedMemo = [originatedFrom === "chatbot" || !hasSelectedSlots ? `希望日: ${scheduleLabel}` : undefined, input.memo]
    .map((value) => value?.trim())
    .filter((value): value is string => Boolean(value))
    .join("\n")

  async function replay(key: string) {
    const existing = await prisma.bookingGroup.findUnique({
      where: { chatbotIdempotencyKey: key },
      include: { timeSlots: true, calendarEvents: true, customer: { select: { userId: true } } },
    })
    if (!existing) return null
    if (existing.customer.userId !== userId || existing.customerEmail?.trim().toLowerCase() !== userEmail?.trim().toLowerCase()
      || (existing.status.startsWith("PENDING") && existing.status !== "PENDING_GCAL")) {
      return { status: 409, body: { error: "booking_conflict" } }
    }
    return existingIdempotentBookingResult(existing, calendarId)
  }

  if (idempotencyKey) {
    const result = await replay(idempotencyKey)
    if (result) return result
  }
  // After the replay check: a retried meeting must get its own booking back, not "taken" by itself.
  if (input.meetingMethod && !isOfferedMeetingSlot(await findMeetingDays(), primarySlot)) {
    return { body: { error: "meeting_slot_unavailable" }, status: 409 }
  }

  const workDates = requestedDateSelection?.dates
    ?? slots.filter(slot => isJstAllDayInterval(slot.start, slot.end)).flatMap(dateKeysForSlot)
  if (await hasLockedDate(workDates, userId, teamId)) {
    return { body: { error: "slot_taken" }, status: 409 }
  }

  const customer = await prisma.customer.upsert({
    where: { userId },
    update: {
      displayName: input.contactName,
      phone: nullable(input.phone),
      companyName: nullable(input.companyName),
      notes: nullable(storedMemo),
    },
    create: {
      userId,
      displayName: input.contactName,
      phone: nullable(input.phone),
      companyName: nullable(input.companyName),
      notes: nullable(storedMemo),
    },
  })

  let bookingGroup: { id: string; timeSlots: Array<{ id: string }> }
  try {
    bookingGroup = await prisma.$transaction(async (tx) => {
      const conflictLists = []
      for (const slot of slots) {
        conflictLists.push(
          await findConflictingBookings(new Date(slot.start), new Date(slot.end), {}, tx),
        )
      }
      const conflicts = conflictLists.flat()
      const conflict = resolveConflictForFinalSubmit(conflicts)
      if (conflict) throw new BookingConflictError(conflict)

      const created = await tx.bookingGroup.create({
        data: {
          customerId: customer.id,
          teamId,
          status: hasSelectedSlots ? "PENDING_GCAL" : "NEEDS_SCHEDULE",
          pendingExpiresAt: hasSelectedSlots ? new Date(Date.now() + 60_000) : null,
          projectTitle: input.projectTitle,
          memo: nullable(storedMemo),
          contactName: input.contactName,
          companyName: nullable(input.companyName),
          customerEmail: userEmail,
          phone: nullable(input.phone),
          dueDate: nullable(input.dueDate),
          originatedFrom: originatedFrom ?? input.entryPoint ?? "web",
          lineUserId,
          chatbotIdempotencyKey: idempotencyKey ?? null,
          timeSlots: {
            create: slots.map((slot) => ({
              startTime: new Date(slot.start),
              endTime: new Date(slot.end),
              status: "PENDING_GCAL",
            })),
          },
        },
        include: { timeSlots: true },
      })
      const baseEventId = sanitizeGcalEventId(created.id)
      const calendarEventIntents: BookingCalendarEventIntent[] = hasSelectedSlots
        ? slots.map((slot, index) => ({
            eventId: index === 0 ? baseEventId : `${baseEventId}s${index}`,
            startValue: slot.start,
            endValue: slot.end,
            dateOnly: false,
            summary: createSummary(input),
            description: createDescription(input),
            colorId: "9",
            notionTaskType: notionTaskType ?? "仮押さえ",
          }))
        : (requestedDateSelection?.dates.length
            ? buildRequestedDateCalendarEventIntents({
                bookingGroupId: created.id,
                dates: requestedDateSelection.dates,
                summary: createSummary(input),
                description: createDescription(input),
                notionTaskType: notionTaskType ?? "仮押さえ",
                ...(requestedDateLabels ? { dateLabels: requestedDateLabels } : {}),
              })
            : [])
      await persistCalendarEventIntents(tx, created.id, calendarEventIntents)
      return created
    }, { maxWait: 5000, timeout: 10000 })
  } catch (error) {
    if (!idempotencyKey || !isUniqueConstraintViolation(error)) throw error
    const result = await replay(idempotencyKey)
    if (!result) throw error
    return result
  }

  const bookingIds = bookingGroup.timeSlots.map((slot) => slot.id)
  const source = originatedFrom ?? input.entryPoint ?? "web"
  if (source !== "chatbot" || input.meetingMethod) await notifyOwner(input, bookingGroup.id, userEmail, source)

  if (!hasSelectedSlots) {
    if (!calendarId || !requestedDateSelection?.dates.length) {
      await sendCustomerReceipt(input, userEmail, bookingGroup.id, scheduleLabel, lineUserId)
      return {
        body: {
          status: "schedule_unselected",
          bookingGroupId: bookingGroup.id,
          bookingIds,
          bookingStatus: "NEEDS_SCHEDULE",
          scheduleStatus: "unscheduled",
          scheduleLabel,
          ...(!calendarId ? { gcalError: "GOOGLE_CALENDAR_BUSY_SOURCE_ID is not set" } : {}),
        },
        status: calendarId ? 200 : 207,
      }
    }

    try {
      const accessToken = await refreshStoredCalendarToken()
      const results = await syncBookingGroupCalendarEvents({ bookingGroupId: bookingGroup.id, calendarId, accessToken })
      const primaryEventId = results.find((result) => result.ok)?.eventId ?? null
      await prisma.bookingGroup.update({
        where: { id: bookingGroup.id },
        data: {
          gcalEventId: primaryEventId,
          pendingExpiresAt: allCalendarEventSyncsSucceeded(results) ? null : new Date(Date.now() + 60_000),
        },
      })
      if (!allCalendarEventSyncsSucceeded(results)) {
        await sendCustomerReceipt(input, userEmail, bookingGroup.id, scheduleLabel, lineUserId)
        return {
          body: {
            status: "pending_reconcile",
            bookingGroupId: bookingGroup.id,
            bookingIds,
            bookingStatus: "NEEDS_SCHEDULE",
            scheduleStatus: "processing",
            scheduleLabel,
          },
          status: 202,
          headers: { "Retry-After": "60" },
        }
      }
    } catch (error) {
      logPrivacySafeChatbotEvent({
        event: "booking_calendar_write_failed",
        dateOnly: true,
        errorCode: operationalErrorCode(error),
      })
      await prisma.bookingGroup.update({
        where: { id: bookingGroup.id },
        data: { pendingExpiresAt: new Date(Date.now() + 60_000) },
      })

      return {
        body: {
          status: "pending_reconcile",
          bookingGroupId: bookingGroup.id,
          bookingIds,
          bookingStatus: "NEEDS_SCHEDULE",
          scheduleStatus: "processing",
          scheduleLabel,
        },
        status: 202,
        headers: { "Retry-After": "60" },
      }
    }

    await sendCustomerReceipt(input, userEmail, bookingGroup.id, scheduleLabel, lineUserId)
    return {
      body: {
        status: "schedule_unselected",
        bookingGroupId: bookingGroup.id,
        bookingIds,
        bookingStatus: "NEEDS_SCHEDULE",
        scheduleStatus: "unscheduled",
        scheduleLabel,
      },
      status: 200,
    }
  }

  if (!calendarId) {
    const won = await settleBooking(bookingGroup.id, "CONFIRMED", null, "PENDING_GCAL")
    invalidateCalendarFreeBusyCacheForUser(userId, teamId)
    if (won) await sendCustomerReceipt(input, userEmail, bookingGroup.id, scheduleLabel, lineUserId)
    logPrivacySafeChatbotEvent({
      event: "booking_calendar_write_skipped",
      reason: "missing_calendar_id",
    })
    return {
      body: {
        status: "ok_with_warning",
        bookingGroupId: bookingGroup.id,
        bookingIds,
        bookingStatus: "CONFIRMED",
        gcalError: "GOOGLE_CALENDAR_BUSY_SOURCE_ID is not set",
      },
      status: 207,
    }
  }

  let gcalEventId: string | null
  try {
    const accessToken = await refreshStoredCalendarToken()
    const results = await syncBookingGroupCalendarEvents({ bookingGroupId: bookingGroup.id, calendarId, accessToken })
    gcalEventId = results.find((result) => result.ok)?.eventId ?? null
    if (!allCalendarEventSyncsSucceeded(results)) {
      return {
        body: { status: "pending_reconcile", bookingGroupId: bookingGroup.id, gcalEventId },
        status: 202,
        headers: { "Retry-After": "60" },
      }
    }
  } catch (error) {
    logPrivacySafeChatbotEvent({
      event: "booking_calendar_write_failed",
      dateOnly: false,
      errorCode: operationalErrorCode(error),
    })
    return {
      body: { status: "pending_reconcile", bookingGroupId: bookingGroup.id, gcalEventId: null },
      status: 202,
      headers: { "Retry-After": "60" },
    }
  }

  let won: boolean
  try {
    won = await settleBooking(bookingGroup.id, "CONFIRMED", gcalEventId, "PENDING_GCAL")
  } catch (error) {
    const errorCode = operationalErrorCode(error)
    logPrivacySafeChatbotEvent({
      event: "booking_db_confirm_failed_after_calendar_success",
      errorCode,
    })
    try {
      await prisma.adminActionLog.create({
        data: {
          actorEmail: "system:booking-service",
          action: "GCAL_OK_DB_CONFIRM_FAILED",
          payload: JSON.stringify({
            bookingGroupId: bookingGroup.id,
            gcalEventId,
            errorCode,
          }),
        },
      })
    } catch (logError) {
      logPrivacySafeChatbotEvent({
        event: "booking_reconcile_marker_write_failed",
        errorCode: operationalErrorCode(logError),
      })
    }

    return {
      body: { status: "pending_reconcile", bookingGroupId: bookingGroup.id, gcalEventId },
      status: 202,
      headers: { "Retry-After": "60" },
    }
  }

  invalidateCalendarFreeBusyCacheForUser(userId, teamId)
  if (won) await sendCustomerReceipt(input, userEmail, bookingGroup.id, scheduleLabel, lineUserId)

  return {
    body: {
      status: "ok",
      bookingGroupId: bookingGroup.id,
      bookingIds,
      bookingStatus: "CONFIRMED",
    },
    status: 200,
  }
}

async function existingIdempotentBookingResult(existing: {
  id: string
  status: string
  timeSlots: Array<{ id: string; startTime?: Date; endTime?: Date }>
  calendarEvents?: Array<{ status: string }>
}, calendarId?: string): Promise<CreateBookingResult> {
  const bookingIds = existing.timeSlots.map((slot) => slot.id)
  let effectiveStatus = existing.status
  const scheduleLabel = existing.timeSlots.length > 0
    ? existing.timeSlots
        .map((slot) => slot.startTime && slot.endTime ? formatBookingSlot(slot.startTime, slot.endTime) : "")
        .filter(Boolean)
        .join(" / ")
    : "候補日未選択"

  if (effectiveStatus === "FAILED") {
    return {
      status: 502,
      body: { error: "calendar_unavailable", bookingGroupId: existing.id, idempotentReplay: true },
    }
  }
  if (effectiveStatus === "CANCELLED") {
    return {
      status: 409,
      body: { error: "booking_cancelled", bookingGroupId: existing.id, idempotentReplay: true },
    }
  }

  const hasPendingCalendarEvents = existing.calendarEvents?.some((event) =>
    event.status === "PENDING_CREATE" || event.status === "PENDING_UPDATE" || event.status === "PENDING_DELETE") ?? false
  if (hasPendingCalendarEvents && calendarId) {
    try {
      const accessToken = await refreshStoredCalendarToken()
      const results = await syncBookingGroupCalendarEvents({ bookingGroupId: existing.id, calendarId, accessToken })
      if (!allCalendarEventSyncsSucceeded(results)) {
        return {
          status: 202,
          headers: { "Retry-After": "60" },
          body: {
            status: "processing",
            bookingGroupId: existing.id,
            bookingIds,
            bookingStatus: effectiveStatus,
            scheduleLabel,
            idempotentReplay: true,
          },
        }
      }
      const primaryEventId = results[0]?.eventId ?? null
      if (existing.timeSlots.length > 0 && effectiveStatus === "PENDING_GCAL") {
        await confirmRecoveredBooking(existing.id, primaryEventId)
        effectiveStatus = "CONFIRMED"
      } else {
        await prisma.bookingGroup.update({
          where: { id: existing.id },
          data: { gcalEventId: primaryEventId, pendingExpiresAt: null },
        })
      }
    } catch {
      return {
        status: 202,
        headers: { "Retry-After": "60" },
        body: {
          status: "processing",
          bookingGroupId: existing.id,
          bookingIds,
          bookingStatus: effectiveStatus,
          scheduleLabel,
          idempotentReplay: true,
        },
      }
    }
  }

  if (effectiveStatus === "PENDING_GCAL") {
    return {
      status: 202,
      body: {
        status: "processing",
        bookingGroupId: existing.id,
        bookingIds,
        bookingStatus: effectiveStatus,
        scheduleLabel,
        idempotentReplay: true,
      },
    }
  }

  const needsSchedule = effectiveStatus === "NEEDS_SCHEDULE"
  return {
    status: 200,
    body: {
      status: needsSchedule ? "schedule_unselected" : "ok",
      bookingGroupId: existing.id,
      bookingIds,
      bookingStatus: effectiveStatus,
      ...(needsSchedule ? { scheduleStatus: "unscheduled" } : {}),
      scheduleLabel,
      idempotentReplay: true,
    },
  }
}

function isUniqueConstraintViolation(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "P2002")
}
