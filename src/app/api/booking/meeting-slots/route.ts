import { NextResponse, type NextRequest } from "next/server"

import { auth } from "@/auth"
import { respondInternalError } from "@/lib/api/server/error-response"
import { isAdmin } from "@/lib/auth/server/is-admin"
import { ownBookingEventIds } from "@/lib/booking/server/customer-booking"
import { findMeetingDays } from "@/lib/booking/server/meeting-slots"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * Free 30-minute meeting steps; a 1-hour meeting takes two in a row. Public: the LINE calendar and the chatbot both read it.
 * ?bookingGroupId= (the signed-in owner's own meeting being changed) keeps that meeting's time offered.
 */
export async function GET(request: NextRequest) {
  try {
    const bookingGroupId = request.nextUrl.searchParams.get("bookingGroupId")
    let excludeEventIds = new Set<string>()
    if (bookingGroupId) {
      const session = await auth()
      const userId = session?.user?.id
      if (userId) excludeEventIds = await ownBookingEventIds(bookingGroupId, userId, isAdmin(session?.user?.email))
    }
    const days = await findMeetingDays(new Date(), excludeEventIds, true)
    return NextResponse.json({ days }, { headers: { "Cache-Control": "no-store" } })
  } catch (error) {
    return respondInternalError(error, "meeting_slots_failed")
  }
}
