import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  writesEnabled: vi.fn(),
  claimChatBookingsForEmail: vi.fn(),
}))

vi.mock("@/lib/booking/server/external-write-policy", async (original) => ({
  ...await original<typeof import("@/lib/booking/server/external-write-policy")>(),
  bookingExternalWritesEnabled: mocks.writesEnabled,
}))
vi.mock("@/auth", () => ({ auth: mocks.auth }))
vi.mock("@/lib/booking/server/claim-chat-bookings", () => ({ claimChatBookingsForEmail: mocks.claimChatBookingsForEmail }))

import { createChatClaimToken } from "@/lib/booking/server/chat-claim-token"
import { GET } from "./route"

function open(token: string) {
  const request = new NextRequest(`https://norikane.studio/api/booking/history/claim/${token}`)
  return GET(request, { params: Promise.resolve({ token }) })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.writesEnabled.mockReturnValue(true)
  vi.stubEnv("AUTH_SECRET", "secret")
  mocks.auth.mockResolvedValue({ user: { id: "line_user" } })
  mocks.claimChatBookingsForEmail.mockResolvedValue(1)
})

describe("GET /api/booking/history/claim/[token]", () => {
  it("does not modify bookings or send mail with external writes disabled", async () => {
    mocks.writesEnabled.mockReturnValue(false)
    await open(createChatClaimToken({ userId: "line_user", email: "client@example.com" }))
    expect(mocks.claimChatBookingsForEmail).not.toHaveBeenCalled()
  })

  it("adds the address's chat bookings to the account that asked, then shows the list", async () => {
    const response = await open(createChatClaimToken({ userId: "line_user", email: "client@example.com" }))
    expect(mocks.claimChatBookingsForEmail).toHaveBeenCalledWith("line_user", "client@example.com", expect.any(Date))
    expect(response.status).toBe(303)
    expect(response.headers.get("location")).toBe("https://norikane.studio/booking/history?claim=done")
  })

  it("sends a signed-out visitor to sign in and back to the same link", async () => {
    mocks.auth.mockResolvedValue(null)
    const token = createChatClaimToken({ userId: "line_user", email: "client@example.com" })
    const location = new URL((await open(token)).headers.get("location")!)
    expect(location.pathname).toBe("/login")
    expect(location.searchParams.get("callbackUrl")).toBe(`/api/booking/history/claim/${token}`)
    expect(mocks.claimChatBookingsForEmail).not.toHaveBeenCalled()
  })

  it("does nothing for another account or a bad link", async () => {
    const theirs = await open(createChatClaimToken({ userId: "someone_else", email: "client@example.com" }))
    expect(theirs.headers.get("location")).toBe("https://norikane.studio/booking/history?claim=other_account")
    const bad = await open("not-a-token")
    expect(bad.headers.get("location")).toBe("https://norikane.studio/booking/history?claim=invalid")
    expect(mocks.claimChatBookingsForEmail).not.toHaveBeenCalled()
  })
})
