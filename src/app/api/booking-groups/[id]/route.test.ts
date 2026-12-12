import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  writesEnabled: vi.fn(),
  cancelCustomerBooking: vi.fn(),
  changeCustomerBooking: vi.fn(),
  cancelBookingGroupCalendarEvents: vi.fn(),
  bookingGroupFindUnique: vi.fn(),
  bookingGroupDelete: vi.fn(),
  isAdmin: vi.fn(),
}))

vi.mock("@/lib/booking/server/external-write-policy", async (original) => ({
  ...await original<typeof import("@/lib/booking/server/external-write-policy")>(),
  bookingExternalWritesEnabled: mocks.writesEnabled,
}))
vi.mock("@/auth", () => ({ auth: mocks.auth }))
vi.mock("@/lib/auth/server/is-admin", () => ({ isAdmin: mocks.isAdmin }))
vi.mock("@/lib/booking/server/customer-booking", async (importOriginal) => ({
  customerChangeSchema: (await importOriginal<typeof import("@/lib/booking/server/customer-booking")>()).customerChangeSchema,
  cancelCustomerBooking: mocks.cancelCustomerBooking,
  changeCustomerBooking: mocks.changeCustomerBooking,
}))
vi.mock("@/lib/booking/server/calendar-event-lifecycle", () => ({
  cancelBookingGroupCalendarEvents: mocks.cancelBookingGroupCalendarEvents,
}))
vi.mock("@/lib/booking/server/calendar-free-busy/google-token-cache", () => ({
  getCachedCalendarAccessToken: async () => ({ token: "token" }),
}))
vi.mock("@/lib/google-calendar/server", () => ({ CALENDAR_TOKEN_USER_ID: "calendar-owner" }))
vi.mock("@/lib/prisma", () => ({
  prisma: { bookingGroup: { findUnique: mocks.bookingGroupFindUnique, delete: mocks.bookingGroupDelete } },
}))

import { DELETE, PATCH } from "./route"

const context = { params: Promise.resolve({ id: "group_1" }) }
const change = {
  details: { projectTitle: "Project", contactName: "Client", companyName: "", phone: "", memo: "" },
  requestedDates: ["2099-11-01"],
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.writesEnabled.mockReturnValue(true)
  vi.stubEnv("GOOGLE_CALENDAR_BUSY_SOURCE_ID", "calendar_1")
  mocks.auth.mockResolvedValue({ user: { id: "user_1", email: "client@example.com" } })
  mocks.isAdmin.mockReturnValue(false)
  mocks.cancelCustomerBooking.mockResolvedValue({ status: 200, body: { status: "ok" } })
  mocks.changeCustomerBooking.mockResolvedValue({ status: 200, body: { status: "ok" } })
})

describe("/api/booking-groups/[id]", () => {
  it("does not modify bookings or send mail with external writes disabled", async () => {
    mocks.writesEnabled.mockReturnValue(false)
    const url = "http://localhost/api/booking-groups/group_1"
    expect((await DELETE(new NextRequest(url, { method: "DELETE" }), context)).status).toBe(503)
    expect((await PATCH(new NextRequest(url, { method: "PATCH", body: JSON.stringify(change) }), context)).status).toBe(503)
    expect(mocks.cancelCustomerBooking).not.toHaveBeenCalled()
    expect(mocks.changeCustomerBooking).not.toHaveBeenCalled()
  })

  it("cancels as the signed-in customer", async () => {
    const response = await DELETE(new NextRequest("http://localhost/api/booking-groups/group_1", { method: "DELETE" }), context)
    expect(response.status).toBe(200)
    expect(mocks.cancelCustomerBooking).toHaveBeenCalledWith({ bookingGroupId: "group_1", userId: "user_1", isAdmin: false })
  })

  it("keeps a retry hint while the calendar still has to catch up", async () => {
    mocks.cancelCustomerBooking.mockResolvedValue({ status: 202, body: { status: "pending_reconcile" } })
    const response = await DELETE(new NextRequest("http://localhost/api/booking-groups/group_1", { method: "DELETE" }), context)
    expect(response.status).toBe(202)
    expect(response.headers.get("Retry-After")).toBe("60")
  })

  it("passes a valid change through and rejects a malformed one", async () => {
    const ok = await PATCH(new NextRequest("http://localhost/api/booking-groups/group_1", { method: "PATCH", body: JSON.stringify(change) }), context)
    expect(ok.status).toBe(200)
    expect(mocks.changeCustomerBooking).toHaveBeenCalledWith({ bookingGroupId: "group_1", userId: "user_1", isAdmin: false, change })

    const bad = await PATCH(new NextRequest("http://localhost/api/booking-groups/group_1", { method: "PATCH", body: JSON.stringify({ requestedDates: ["2099-11-01"] }) }), context)
    expect(bad.status).toBe(400)
  })

  it("asks to sign in and keeps hard deletion to the owner", async () => {
    const hard = await DELETE(new NextRequest("http://localhost/api/booking-groups/group_1?mode=hard", { method: "DELETE" }), context)
    expect(hard.status).toBe(403)
    expect(mocks.bookingGroupDelete).not.toHaveBeenCalled()

    mocks.auth.mockResolvedValue(null)
    const anonymous = await DELETE(new NextRequest("http://localhost/api/booking-groups/group_1", { method: "DELETE" }), context)
    expect(anonymous.status).toBe(401)
    expect(mocks.cancelCustomerBooking).not.toHaveBeenCalled()
  })
})
