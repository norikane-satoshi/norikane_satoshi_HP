import { NextResponse } from "next/server"

import { respondInternalError } from "@/lib/api/server/error-response"
import { findMeetingDays } from "@/lib/booking/server/meeting-slots"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** Free 30-minute meeting slots. Public: the LINE calendar and the chatbot both read it. */
export async function GET() {
  try {
    const days = await findMeetingDays()
    return NextResponse.json({ days }, { headers: { "Cache-Control": "no-store" } })
  } catch (error) {
    return respondInternalError(error, "meeting_slots_failed")
  }
}
