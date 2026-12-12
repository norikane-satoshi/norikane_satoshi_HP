import { after, NextResponse, type NextRequest } from "next/server"
import { z } from "zod"

import { auth } from "@/auth"
import { bookingExternalWritesEnabled, BOOKING_EXTERNAL_WRITES_DISABLED } from "@/lib/booking/server/external-write-policy"
import { isChatbotDiagnosticRequest } from "@/lib/chatbot/server/diagnostic-request"
import { enforceBodyLimit } from "@/lib/api/server/body-limit"
import { respondInternalError } from "@/lib/api/server/error-response"
import { createChatClaimToken } from "@/lib/booking/server/chat-claim-token"
import { hasClaimableChatBookings } from "@/lib/booking/server/claim-chat-bookings"
import { sendChatBookingClaimEmail } from "@/lib/booking/server/email"
import { limitByIp, rateLimitEmailIdentifier, rateLimited } from "@/lib/rate-limit/server"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const claimRequestSchema = z.object({
  email: z.string().trim().email().max(254),
})

/**
 * Mails a link to the address a signed-in customer used in the chat. The answer is the same whether or not
 * anything was sent, so it can't be used to learn which addresses have bookings.
 */
export async function POST(request: NextRequest) {
  const bodyLimit = enforceBodyLimit(request)
  if (bodyLimit) return bodyLimit

  if (!bookingExternalWritesEnabled() || isChatbotDiagnosticRequest(request.headers)) {
    return NextResponse.json({ error: BOOKING_EXTERNAL_WRITES_DISABLED }, { status: 503 })
  }
  const session = await auth()
  const userId = session?.user?.id
  if (!userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 })

  let raw: unknown
  try {
    raw = await request.json()
  } catch {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 })
  }
  const parsed = claimRequestSchema.safeParse(raw)
  if (!parsed.success) return NextResponse.json({ error: "invalid_email" }, { status: 400 })
  const email = parsed.data.email.toLowerCase()

  try {
    const ipLimit = await limitByIp("chatClaimIp", request)
    if (ipLimit.limited) return ipLimit.response
    const emailLimit = await rateLimited("chatClaimEmail", rateLimitEmailIdentifier(email))
    if (emailLimit.limited) return emailLimit.response

    const site = process.env.AUTH_URL?.trim().replace(/\/+$/, "")
    if (!site) throw new Error("AUTH_URL is not set")
    // Lookup and delivery latency must not reveal which addresses have bookings.
    after(async () => {
      try {
        if (!await hasClaimableChatBookings(email)) return
        const token = createChatClaimToken({ userId, email })
        await sendChatBookingClaimEmail({ to: email, link: `${site}/api/booking/history/claim/${token}` })
      } catch {
        console.error("[booking.history.claim] could not process claim email")
      }
    })
    return NextResponse.json({ ok: true })
  } catch (error) {
    return respondInternalError(error, "booking.history.claim.POST")
  }
}
