import { isChatbotDiagnosticRequest } from "@/lib/chatbot/server/diagnostic-request"
import { bookingExternalWritesEnabled, BOOKING_EXTERNAL_WRITES_DISABLED } from "@/lib/booking/server/external-write-policy"

import { NextResponse, type NextRequest } from "next/server"

import { auth } from "@/auth"
import { enforceBodyLimit } from "@/lib/api/server/body-limit"
import { isAdmin } from "@/lib/auth/server/is-admin"
import { findConflictingBookings } from "@/lib/booking/server/conflicts"
import { activeEvents } from "@/lib/booking/server/calendar-event-rules"
import { readConfirmed } from "@/lib/booking/server/customer-booking"
import { findAccessibleSlot, type AccessibleBooking } from "@/lib/booking/server/edit-access"
import { cancelBookingGroupCalendarEvents } from "@/lib/booking/server/calendar-event-lifecycle"
import { sendBookingTimeChangedEmail } from "@/lib/booking/server/email"
import { invalidateCalendarFreeBusyCacheForUser } from "@/lib/booking/server/calendar-free-busy/free-busy"
import { getCachedCalendarAccessToken } from "@/lib/booking/server/calendar-free-busy/google-token-cache"
import {
  CALENDAR_TOKEN_USER_ID,
  updateCalendarEvent,
} from "@/lib/google-calendar/server"
import { prisma } from "@/lib/prisma"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

function isPastBooking(booking: AccessibleBooking): boolean {
  const currentSlot = booking.timeSlots.find((slot) => slot.id === booking.bookingId)
  if (!currentSlot) return false
  return Date.now() > new Date(currentSlot.startTime).getTime()
}

function canMutateBooking(booking: AccessibleBooking): boolean {
  return booking.scope === "owner" || booking.scope === "admin"
}

function isValidDateRange(start: unknown, end: unknown): start is string {
  return (
    typeof start === "string" &&
    typeof end === "string" &&
    !Number.isNaN(Date.parse(start)) &&
    !Number.isNaN(Date.parse(end)) &&
    new Date(start) < new Date(end)
  )
}

function nullable(value: string): string | null {
  const trimmed = value.trim()
  return trimmed === "" ? null : trimmed
}

function invalidateBookingFreeBusyCaches(booking: AccessibleBooking, viewerUserId: string): void {
  invalidateCalendarFreeBusyCacheForUser(viewerUserId, booking.details.teamId)
  if (booking.details.customerUserId !== viewerUserId) {
    invalidateCalendarFreeBusyCacheForUser(booking.details.customerUserId, booking.details.teamId)
  }
}

async function cancelCalendarProjection(booking: AccessibleBooking) {
  const calendarId = process.env.GOOGLE_CALENDAR_BUSY_SOURCE_ID
  if (!calendarId) return { complete: false, unavailable: true, conflict: false }
  const { token } = await getCachedCalendarAccessToken(CALENDAR_TOKEN_USER_ID)
  const result = await cancelBookingGroupCalendarEvents({
    bookingGroupId: booking.bookingGroupId,
    calendarId,
    accessToken: token,
  })
  return { ...result, unavailable: false }
}

type AccessibleBookingResult =
  | { response: NextResponse; booking?: undefined; userId?: undefined }
  | { response?: undefined; booking: AccessibleBooking; userId: string }

async function getAccessibleBooking(id: string): Promise<AccessibleBookingResult> {
  const session = await auth()
  const userId = session?.user?.id
  if (!userId) {
    return { response: NextResponse.json({ error: "unauthorized" }, { status: 401 }) }
  }

  const booking = await findAccessibleSlot(id, userId, isAdmin(session.user?.email))
  if (!booking) {
    return { response: NextResponse.json({ error: "not_found" }, { status: 404 }) }
  }

  return { booking, userId }
}

async function assertMutable(booking: AccessibleBooking) {
  if (booking.scope !== "admin" && isPastBooking(booking)) {
    return NextResponse.json({ error: "past_booking_locked" }, { status: 403 })
  }
  if (!canMutateBooking(booking)) {
    return NextResponse.json({ error: "not_found" }, { status: 404 })
  }
  if (booking.scope !== "admin" && (booking.details.status !== "CONFIRMED" || await readConfirmed(booking) !== false)) {
    return NextResponse.json({ error: "booking_not_changeable" }, { status: 409 })
  }
  return null
}

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params
  const result = await getAccessibleBooking(id)
  if (result.response) return result.response

  const booking = result.booking
  return NextResponse.json({
    bookingId: booking.bookingId,
    bookingGroupId: booking.bookingGroupId,
    scope: booking.scope,
    details: booking.details,
    timeSlots: booking.timeSlots,
  })
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  if (!bookingExternalWritesEnabled() || isChatbotDiagnosticRequest(request.headers)) {
    return NextResponse.json({ error: BOOKING_EXTERNAL_WRITES_DISABLED }, { status: 503 })
  }

  const { id } = await context.params
  const result = await getAccessibleBooking(id)
  if (result.response) return result.response

  const booking = result.booking
  const mode = request.nextUrl.searchParams.get("mode") ?? "cancel"
  if (mode !== "cancel" && mode !== "hard") {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 })
  }
  const mutableResponse = await assertMutable(booking)
  if (mutableResponse) return mutableResponse

  if (mode === "hard") {
    if (booking.scope !== "admin") {
      return NextResponse.json({ error: "forbidden" }, { status: 403 })
    }
    const cancellation = await cancelCalendarProjection(booking)
    if (cancellation.unavailable) {
      return NextResponse.json({ error: "calendar_unavailable" }, { status: 503 })
    }
    if (cancellation.conflict) return NextResponse.json({ error: "booking_not_changeable" }, { status: 409 })
    if (!cancellation.complete) {
      return NextResponse.json(
        { status: "pending_reconcile", bookingGroupId: booking.bookingGroupId },
        { status: 202, headers: { "Retry-After": "60" } },
      )
    }
    await prisma.bookingGroup.delete({
      where: { id: booking.bookingGroupId },
    })
    return NextResponse.json({ status: "ok", mode: "hard", bookingGroupId: booking.bookingGroupId })
  }

  const cancellation = await cancelCalendarProjection(booking)
  if (cancellation.unavailable) {
    return NextResponse.json({ error: "calendar_unavailable" }, { status: 503 })
  }
  if (cancellation.conflict) return NextResponse.json({ error: "booking_not_changeable" }, { status: 409 })
  if (!cancellation.complete) {
    return NextResponse.json(
      { status: "pending_reconcile", bookingGroupId: booking.bookingGroupId },
      { status: 202, headers: { "Retry-After": "60" } },
    )
  }

  invalidateBookingFreeBusyCaches(booking, result.userId)
  return NextResponse.json({ status: "ok", mode: "cancel", bookingId: id })
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  if (!bookingExternalWritesEnabled() || isChatbotDiagnosticRequest(request.headers)) {
    return NextResponse.json({ error: BOOKING_EXTERNAL_WRITES_DISABLED }, { status: 503 })
  }

  const bodyLimit = enforceBodyLimit(request)
  if (bodyLimit) return bodyLimit

  const { id } = await context.params
  const result = await getAccessibleBooking(id)
  if (result.response) return result.response

  const booking = result.booking
  const userId = result.userId
  const mutableResponse = await assertMutable(booking)
  if (mutableResponse) return mutableResponse

  const raw = (await request.json().catch(() => null)) as {
    action?: unknown
    start?: unknown
    end?: unknown
    side?: unknown
    hours?: unknown
    projectTitle?: unknown
    contactName?: unknown
    phone?: unknown
    companyName?: unknown
    memo?: unknown
    dueDate?: unknown
  } | null

  if (!raw || (raw.action !== "move" && raw.action !== "update_details" && raw.action !== "resize_buffer")) {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 })
  }

  if (raw.action === "update_details") {
    const data: {
      projectTitle?: string
      contactName?: string
      phone?: string | null
      companyName?: string | null
      memo?: string | null
      dueDate?: string | null
    } = {}

    if (raw.projectTitle !== undefined) {
      if (typeof raw.projectTitle !== "string" || raw.projectTitle.trim() === "") {
        return NextResponse.json({ error: "invalid_request" }, { status: 400 })
      }
      data.projectTitle = raw.projectTitle.trim()
    }
    if (raw.contactName !== undefined) {
      if (typeof raw.contactName !== "string" || raw.contactName.trim() === "") {
        return NextResponse.json({ error: "invalid_request" }, { status: 400 })
      }
      data.contactName = raw.contactName.trim()
    }
    for (const key of ["phone", "companyName", "memo", "dueDate"] as const) {
      const value = raw[key]
      if (value !== undefined) {
        if (typeof value !== "string") return NextResponse.json({ error: "invalid_request" }, { status: 400 })
        data[key] = nullable(value)
      }
    }

    const updated = await prisma.bookingGroup.update({
      where: { id: booking.bookingGroupId },
      data,
    })
    return NextResponse.json({
      status: "ok",
      action: "update_details",
      bookingGroupId: updated.id,
    })
  }

  if (raw.action === "resize_buffer") {
    if (booking.scope !== "admin") {
      return NextResponse.json({ error: "forbidden" }, { status: 403 })
    }
    if (raw.side !== "before" && raw.side !== "after") {
      return NextResponse.json({ error: "invalid_request" }, { status: 400 })
    }
    if (!Number.isFinite(raw.hours) || typeof raw.hours !== "number" || raw.hours < 0) {
      return NextResponse.json({ error: "invalid_request" }, { status: 400 })
    }
    const currentSlot = booking.timeSlots.find((slot) => slot.id === booking.bookingId)
    if (!currentSlot) {
      return NextResponse.json({ error: "invalid_request" }, { status: 400 })
    }
    const slotStart = new Date(currentSlot.startTime)
    const slotEnd = new Date(currentSlot.endTime)
    const bufferMs = raw.hours * 60 * 60 * 1000
    const bufferStart = raw.side === "before" ? new Date(slotStart.getTime() - bufferMs) : slotEnd
    const bufferEnd = raw.side === "before" ? slotStart : new Date(slotEnd.getTime() + bufferMs)
    const conflicts = await findConflictingBookings(bufferStart, bufferEnd, { excludeBookingId: booking.bookingId })
    if (conflicts.length > 0) {
      return NextResponse.json({ error: "slot_taken" }, { status: 409 })
    }

    const updatedGroup = await prisma.bookingGroup.update({
      where: { id: booking.bookingGroupId },
      data: raw.side === "before"
        ? { bufferBeforeHours: raw.hours }
        : { bufferAfterHours: raw.hours },
    })

    const calendarId = process.env.GOOGLE_CALENDAR_BUSY_SOURCE_ID
    if (calendarId && booking.gcalEventId) {
      try {
        const { token } = await getCachedCalendarAccessToken(CALENDAR_TOKEN_USER_ID)
        await updateCalendarEvent({
          calendarId,
          eventId: booking.gcalEventId,
          bookingGroupId: booking.bookingGroupId,
          customerName: booking.details.contactName,
          customerCompany: booking.details.companyName ?? "",
          accessToken: token,
          start: currentSlot.startTime,
          end: currentSlot.endTime,
          bufferBeforeHours: updatedGroup.bufferBeforeHours,
          bufferAfterHours: updatedGroup.bufferAfterHours,
        })
      } catch (error) {
        console.error(
          `[booking resize buffer gcal update failed] bookingId=${id} eventId=${booking.gcalEventId} error=${error instanceof Error ? error.message : String(error)}`,
        )
        return NextResponse.json({ error: "calendar_update_failed" }, { status: 502 })
      }
    }

    invalidateBookingFreeBusyCaches(booking, userId)

    return NextResponse.json({
      status: "ok",
      action: "resize_buffer",
      bookingGroupId: booking.bookingGroupId,
      side: raw.side,
      hours: raw.hours,
    })
  }

  if (!isValidDateRange(raw.start, raw.end)) {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 })
  }
  const start = raw.start
  const end = raw.end as string

  const conflicts = await findConflictingBookings(new Date(start), new Date(end), { excludeBookingId: id })
  if (conflicts.length) return NextResponse.json({ error: "slot_taken" }, { status: 409 })

  const oldSlot = booking.timeSlots.find((slot) => slot.id === id)
  const matches = activeEvents(booking).filter(event => oldSlot
    && Date.parse(event.startValue) === Date.parse(oldSlot.startTime)
    && Date.parse(event.endValue) === Date.parse(oldSlot.endTime))
  if (booking.calendarEvents.length && matches.length !== 1) {
    return NextResponse.json({ error: "booking_not_changeable" }, { status: 409 })
  }
  const eventId = matches[0]?.eventId ?? booking.gcalEventId
  const calendarId = process.env.GOOGLE_CALENDAR_BUSY_SOURCE_ID
  if (eventId && calendarId) {
    try {
      const { token } = await getCachedCalendarAccessToken(CALENDAR_TOKEN_USER_ID)
      await updateCalendarEvent({
        calendarId,
        eventId,
        bookingGroupId: booking.bookingGroupId,
        customerName: booking.details.contactName,
        customerCompany: booking.details.companyName ?? "",
        accessToken: token,
        start,
        end,
      })
    } catch (error) {
      console.error(
        `[booking move gcal update failed] bookingId=${id} eventId=${eventId} error=${error instanceof Error ? error.message : String(error)}`,
      )
      return NextResponse.json({ error: "calendar_update_failed" }, { status: 502 })
    }
  }

  const moveSlot = prisma.bookingTimeSlot.update({
    where: { id },
    data: {
      startTime: new Date(start),
      endTime: new Date(end),
    },
  })

  const updated = matches.length
    ? (await prisma.$transaction([
        moveSlot,
        prisma.bookingCalendarEvent.update({
          where: { eventId: matches[0].eventId },
          data: { startValue: start, endValue: end },
        }),
      ]))[0]
    : await moveSlot

  if (booking.scope === "admin" && booking.details.customerUserId !== userId && booking.details.customerEmail) {
    if (oldSlot) {
      try {
        await sendBookingTimeChangedEmail({
          to: booking.details.customerEmail,
          projectTitle: booking.details.projectTitle,
          oldStart: oldSlot.startTime,
          oldEnd: oldSlot.endTime,
          newStart: start,
          newEnd: end,
        })
      } catch (error) {
        console.warn(
          `[booking move email failed] bookingId=${id} error=${error instanceof Error ? error.message : String(error)}`,
        )
      }
    } else {
      console.warn(`[booking move email skipped] bookingId=${id} error=old_slot_not_found`)
    }
  }

  invalidateBookingFreeBusyCaches(booking, userId)

  return NextResponse.json({
    status: "ok",
    action: "move",
    bookingId: updated.id,
    bookingGroupId: updated.bookingGroupId,
  })
}
