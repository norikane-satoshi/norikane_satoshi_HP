import { NextResponse, type NextRequest } from "next/server"

import { auth } from "@/auth"
import { bookingExternalWritesEnabled, BOOKING_EXTERNAL_WRITES_DISABLED } from "@/lib/booking/server/external-write-policy"
import { isChatbotDiagnosticRequest } from "@/lib/chatbot/server/diagnostic-request"
import { enforceBodyLimit } from "@/lib/api/server/body-limit"
import { isAdmin } from "@/lib/auth/server/is-admin"
import { cancelBookingGroupCalendarEvents } from "@/lib/booking/server/calendar-event-lifecycle"
import { invalidateCalendarFreeBusyCache } from "@/lib/booking/server/calendar-free-busy/free-busy"
import { getCachedCalendarAccessToken } from "@/lib/booking/server/calendar-free-busy/google-token-cache"
import {
  cancelCustomerBooking,
  changeCustomerBooking,
  customerChangeSchema,
} from "@/lib/booking/server/customer-booking"
import { CALENDAR_TOKEN_USER_ID } from "@/lib/google-calendar/server"
import { prisma } from "@/lib/prisma"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

async function sessionUser() {
  const session = await auth()
  const userId = session?.user?.id
  return userId ? { userId, isAdmin: isAdmin(session?.user?.email) } : null
}

function respond(result: { status: number; body: Record<string, unknown> }) {
  return NextResponse.json(result.body, {
    status: result.status,
    ...(result.status === 202 ? { headers: { "Retry-After": "60" } } : {}),
  })
}

/** Cancel a booking (customer or owner); ?mode=hard also removes it from the database (owner only). */
export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  if (!bookingExternalWritesEnabled() || isChatbotDiagnosticRequest(request.headers)) {
    return NextResponse.json({ error: BOOKING_EXTERNAL_WRITES_DISABLED }, { status: 503 })
  }
  const user = await sessionUser()
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 })
  const { id } = await context.params
  const mode = request.nextUrl.searchParams.get("mode") ?? "cancel"
  if (mode === "cancel") return respond(await cancelCustomerBooking({ bookingGroupId: id, ...user }))
  if (mode !== "hard") return NextResponse.json({ error: "invalid_request" }, { status: 400 })
  if (!user.isAdmin) return NextResponse.json({ error: "forbidden" }, { status: 403 })

  const group = await prisma.bookingGroup.findUnique({ where: { id }, select: { id: true } })
  if (!group) return NextResponse.json({ error: "not_found" }, { status: 404 })
  const calendarId = process.env.GOOGLE_CALENDAR_BUSY_SOURCE_ID
  if (!calendarId) return NextResponse.json({ error: "calendar_unavailable" }, { status: 503 })
  const { token } = await getCachedCalendarAccessToken(CALENDAR_TOKEN_USER_ID)
  const cancellation = await cancelBookingGroupCalendarEvents({ bookingGroupId: id, calendarId, accessToken: token })
  if (cancellation.conflict) return NextResponse.json({ error: "booking_not_changeable" }, { status: 409 })
  invalidateCalendarFreeBusyCache()
  if (!cancellation.complete) {
    return respond({ status: 202, body: { status: "pending_reconcile", bookingGroupId: id } })
  }
  await prisma.bookingGroup.delete({ where: { id } })
  return NextResponse.json({ status: "ok", mode, bookingGroupId: id })
}

/** Change a booking's details and schedule from the booking history. */
export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const bodyLimit = enforceBodyLimit(request)
  if (bodyLimit) return bodyLimit
  if (!bookingExternalWritesEnabled() || isChatbotDiagnosticRequest(request.headers)) {
    return NextResponse.json({ error: BOOKING_EXTERNAL_WRITES_DISABLED }, { status: 503 })
  }
  const user = await sessionUser()
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 })
  const { id } = await context.params
  const parsed = customerChangeSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: "invalid_request" }, { status: 400 })
  return respond(await changeCustomerBooking({ bookingGroupId: id, ...user, change: parsed.data }))
}
