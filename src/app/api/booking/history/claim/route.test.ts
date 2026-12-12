import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  after: vi.fn(),
  auth: vi.fn(),
  writesEnabled: vi.fn(),
  hasClaimableChatBookings: vi.fn(),
  sendChatBookingClaimEmail: vi.fn(),
  limitByIp: vi.fn(),
  rateLimited: vi.fn(),
}))

vi.mock("@/lib/booking/server/external-write-policy", async (original) => ({
  ...await original<typeof import("@/lib/booking/server/external-write-policy")>(),
  bookingExternalWritesEnabled: mocks.writesEnabled,
}))
vi.mock("@/auth", () => ({ auth: mocks.auth }))
vi.mock("@/lib/booking/server/claim-chat-bookings", () => ({ hasClaimableChatBookings: mocks.hasClaimableChatBookings }))
vi.mock("@/lib/booking/server/email", () => ({ sendChatBookingClaimEmail: mocks.sendChatBookingClaimEmail }))
vi.mock("next/server", async (original) => ({
  ...await original<typeof import("next/server")>(),
  after: mocks.after,
}))

async function finishResponse() {
  expect(mocks.after).toHaveBeenCalledTimes(1)
  await mocks.after.mock.calls[0]![0]()
}
vi.mock("@/lib/rate-limit/server", () => ({
  limitByIp: mocks.limitByIp,
  rateLimited: mocks.rateLimited,
  rateLimitEmailIdentifier: (email: string) => `id:${email}`,
}))

import { readChatClaimToken } from "@/lib/booking/server/chat-claim-token"
import { POST } from "./route"

function request(body: unknown) {
  return new NextRequest("https://evil.example/api/booking/history/claim", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.writesEnabled.mockReturnValue(true)
  vi.stubEnv("AUTH_SECRET", "secret")
  vi.stubEnv("AUTH_URL", "https://norikane.studio")
  mocks.auth.mockResolvedValue({ user: { id: "line_user" } })
  mocks.hasClaimableChatBookings.mockResolvedValue(true)
  mocks.limitByIp.mockResolvedValue({ limited: false })
  mocks.rateLimited.mockResolvedValue({ limited: false })
})

describe("POST /api/booking/history/claim", () => {
  it("does not modify bookings or send mail with external writes disabled", async () => {
    mocks.writesEnabled.mockReturnValue(false)
    expect((await POST(request({ email: "client@example.com" }))).status).toBe(503)
    expect(mocks.after).not.toHaveBeenCalled()
  })

  it("mails a link on the site's own address for this account and address", async () => {
    const response = await POST(request({ email: " Client@Example.com " }))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
    expect(mocks.rateLimited).toHaveBeenCalledWith("chatClaimEmail", "id:client@example.com")
    expect(mocks.hasClaimableChatBookings).not.toHaveBeenCalled()
    await finishResponse()
    const { to, link } = mocks.sendChatBookingClaimEmail.mock.calls[0]![0] as { to: string; link: string }
    expect(to).toBe("client@example.com")
    expect(link.startsWith("https://norikane.studio/api/booking/history/claim/")).toBe(true)
    expect(readChatClaimToken(link.split("/").pop()!)).toEqual({ issuedAt: expect.any(Number), userId: "line_user", email: "client@example.com" })
  })

  it("answers the same way and sends nothing when the address has no waiting chat bookings", async () => {
    mocks.hasClaimableChatBookings.mockResolvedValue(false)
    const response = await POST(request({ email: "nobody@example.com" }))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
    await finishResponse()
    expect(mocks.sendChatBookingClaimEmail).not.toHaveBeenCalled()
  })

  it("never derives a claim link from the request when the site URL is missing", async () => {
    vi.stubEnv("AUTH_URL", undefined)
    expect((await POST(request({ email: "client@example.com" }))).status).toBe(500)
    expect(mocks.sendChatBookingClaimEmail).not.toHaveBeenCalled()
  })

  it("keeps delivery failure out of the response", async () => {
    mocks.sendChatBookingClaimEmail.mockRejectedValueOnce(new Error("unavailable"))
    const response = await POST(request({ email: "client@example.com" }))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
    await finishResponse()
  })

  it("needs a signed-in account and a valid address", async () => {
    mocks.auth.mockResolvedValueOnce(null)
    expect((await POST(request({ email: "client@example.com" }))).status).toBe(401)
    expect((await POST(request({ email: "not an address" }))).status).toBe(400)
    expect(mocks.sendChatBookingClaimEmail).not.toHaveBeenCalled()
  })

  it.each(["limitByIp", "rateLimited"] as const)("does not schedule mail when %s is unavailable", async limit => {
    mocks[limit].mockResolvedValue({ limited: true, response: new Response(null, { status: 503 }) })
    expect((await POST(request({ email: "client@example.com" }))).status).toBe(503)
    expect(mocks.after).not.toHaveBeenCalled()
    expect(mocks.sendChatBookingClaimEmail).not.toHaveBeenCalled()
  })

  it("stops at the rate limits", async () => {
    const limited = new Response(null, { status: 429 })
    mocks.rateLimited.mockResolvedValue({ limited: true, response: limited })
    expect((await POST(request({ email: "client@example.com" }))).status).toBe(429)
    expect(mocks.sendChatBookingClaimEmail).not.toHaveBeenCalled()
  })
})
