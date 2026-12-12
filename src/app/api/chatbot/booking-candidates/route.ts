import { NextResponse, type NextRequest } from "next/server"
import { z } from "zod"

import { jstDateKey } from "@/lib/booking/domain/meeting"
import { respondInternalError } from "@/lib/api/server/error-response"
import { findPreferredDateCalendar } from "@/lib/chatbot/server/availability-finder"
import { deadlineForScheduling, isValidDeadlineInput } from "@/lib/chatbot/domain/deadline"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const requestSchema = z.object({
  month: z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])$/),
  dueDate: z.string().refine((value) => isValidDeadlineInput(value)).optional(),
})

export async function POST(request: NextRequest) {
  let raw: unknown
  try {
    raw = await request.json()
  } catch {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 })
  }

  const parsed = requestSchema.safeParse(raw)
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "invalid_request",
        issues: parsed.error.issues,
      },
      { status: 400 },
    )
  }

  try {
    const now = new Date()
    const first = `${parsed.data.month}-01`
    const today = jstDateKey(now)
    const calendar = await findPreferredDateCalendar({
      desiredDeadline: deadlineForScheduling(parsed.data.dueDate),
      notBefore: first > today ? first : today,
      busyFrom: first,
      now,
      lookaheadWeeks: 9,
      candidateLimit: 31,
      busyMode: "block",
    })

    return NextResponse.json(calendar)
  } catch (error) {
    return respondInternalError(error, "chatbot.booking-candidates.POST")
  }
}
