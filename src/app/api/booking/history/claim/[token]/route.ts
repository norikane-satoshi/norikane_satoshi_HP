import { NextResponse, type NextRequest } from "next/server"

import { auth } from "@/auth"
import { bookingExternalWritesEnabled, BOOKING_EXTERNAL_WRITES_DISABLED } from "@/lib/booking/server/external-write-policy"
import { isChatbotDiagnosticRequest } from "@/lib/chatbot/server/diagnostic-request"
import { respondInternalError } from "@/lib/api/server/error-response"
import { readChatClaimToken } from "@/lib/booking/server/chat-claim-token"
import { claimChatBookingsForEmail } from "@/lib/booking/server/claim-chat-bookings"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

type RouteContext = { params: Promise<{ token: string }> }

function toHistory(request: NextRequest, result: "done" | "invalid" | "other_account") {
  return NextResponse.redirect(new URL(`/booking/history?claim=${result}`, request.url), 303)
}

/**
 * The link in the claim email. It only works for the account that asked for it, so a person who receives
 * a link they didn't ask for can't hand their bookings to someone else by opening it.
 */
export async function GET(request: NextRequest, ctx: RouteContext) {
  if (!bookingExternalWritesEnabled() || isChatbotDiagnosticRequest(request.headers)) {
    return NextResponse.json({ error: BOOKING_EXTERNAL_WRITES_DISABLED }, { status: 503 })
  }
  const { token } = await ctx.params
  const claim = readChatClaimToken(token)
  if (!claim) return toHistory(request, "invalid")

  const session = await auth()
  const userId = session?.user?.id
  if (!userId) {
    const signIn = new URL("/login", request.url)
    signIn.searchParams.set("callbackUrl", request.nextUrl.pathname)
    return NextResponse.redirect(signIn, 303)
  }
  if (userId !== claim.userId) return toHistory(request, "other_account")

  try {
    await claimChatBookingsForEmail(userId, claim.email, new Date(claim.issuedAt))
    return toHistory(request, "done")
  } catch (error) {
    return respondInternalError(error, "booking.history.claim.GET")
  }
}
