import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  prisma: {
    $transaction: vi.fn(),
    user: { findUnique: vi.fn() },
    customer: { findFirst: vi.fn(), upsert: vi.fn() },
    bookingGroup: {
      findMany: vi.fn(),
      updateMany: vi.fn(),
    },
  },
}))

vi.mock("@/auth", () => ({ auth: mocks.auth }))
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }))
vi.mock("@/lib/booking/server/calendar-free-busy/google-token-cache", () => ({
  getCachedCalendarAccessToken: async () => ({ token: "token" }),
}))
vi.mock("@/lib/google-calendar/server", () => ({
  CALENDAR_TOKEN_USER_ID: "calendar-owner",
  getCalendarEvent: async () => ({ id: "group1", privateProperties: {}, notionTaskType: "仮押さえ" }),
}))

import { GET } from "@/app/api/booking/history/route"

describe("GET /api/booking/history", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv("GOOGLE_CALENDAR_BUSY_SOURCE_ID", "calendar_1")
    mocks.prisma.$transaction.mockImplementation((fn) => fn(mocks.prisma))
    mocks.prisma.user.findUnique.mockResolvedValue({ email: "satoshi@example.com", emailVerified: null })
    mocks.prisma.bookingGroup.updateMany.mockResolvedValue({ count: 0 })
  })

  it("returns 401 when unauthenticated", async () => {
    mocks.auth.mockResolvedValue(null)

    const response = await GET()

    expect(response.status).toBe(401)
    await expect(response.json()).resolves.toEqual({ error: "unauthorized" })
    expect(mocks.prisma.bookingGroup.findMany).not.toHaveBeenCalled()
  })

  it("returns the authenticated user's own bookings with their schedule and status", async () => {
    mocks.auth.mockResolvedValue({ user: { id: "user_1", email: "satoshi@example.com" } })
    const base = {
      contactName: "Satoshi",
      companyName: null,
      phone: null,
      dueDate: null,
      customerEmail: "satoshi@example.com",
      originatedFrom: "web",
      customer: { userId: "user_1" },
      memo: null,
      timeSlots: [],
      calendarEvents: [],
    }
    mocks.prisma.bookingGroup.findMany.mockResolvedValue([
      {
        ...base,
        id: "group_1",
        createdAt: new Date("2099-07-02T10:00:00.000Z"),
        status: "NEEDS_SCHEDULE",
        projectTitle: "Long consultation",
        companyName: "NCS",
        memo: "共有事項\n希望日: 7/10(金)、1日間",
        calendarEvents: [{
          eventId: "group1",
          startValue: "2099-07-10",
          endValue: "2099-07-11",
          dateOnly: true,
          summary: "【仮キープ】Long consultation / Satoshi",
          colorId: "4",
          notionTaskType: "仮押さえ",
          transparency: "transparent",
          status: "CONFIRMED",
        }],
      },
      {
        ...base,
        id: "group_2",
        createdAt: new Date("2099-07-02T11:00:00.000Z"),
        status: "CONFIRMED",
        projectTitle: "Timed booking",
        timeSlots: [{ id: "slot_2", startTime: new Date("2099-07-12T01:00:00.000Z"), endTime: new Date("2099-07-12T03:00:00.000Z"), status: "CONFIRMED" }],
      },
      ...["PENDING_GCAL", "FAILED", "CANCELLED"].map((status, index) => ({
        ...base,
        id: `group_${index + 3}`,
        createdAt: new Date("2099-07-03T10:00:00.000Z"),
        status,
        projectTitle: status,
      })),
    ])

    const response = await GET()
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(mocks.prisma.bookingGroup.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { customer: { userId: "user_1" } },
    }))
    expect(body.bookings.slice(0, 2)).toMatchObject([
      { id: "group_1", statusLabel: "仮押さえ中", scheduleLabel: "2099/07/10(金)", memo: "共有事項", canChange: true, canCancel: true },
      { id: "group_2", statusLabel: "受付済み", schedule: { kind: "timed" }, canChange: false },
    ])
    // A cancelled booking is left out of the list.
    expect(body.bookings.slice(2).map((booking: { statusLabel: string }) => booking.statusLabel)).toEqual([
      "手続き中",
      "要確認",
    ])
  })
})

  it("ignores unverified session email and never searches anonymous bookings", async () => {
    mocks.auth.mockResolvedValue({ user: { id: "unverified", email: "victim@example.com" } })
    mocks.prisma.$transaction.mockImplementation((fn) => fn(mocks.prisma))
    mocks.prisma.user.findUnique.mockResolvedValue({ email: "victim@example.com", emailVerified: null })
    mocks.prisma.bookingGroup.findMany.mockResolvedValue([])
    const response = await GET()
    expect(response.status).toBe(200)
    expect(mocks.prisma.customer.findFirst).not.toHaveBeenCalled()
    expect(mocks.prisma.bookingGroup.updateMany).not.toHaveBeenCalled()
  })

it("claims by database-verified email before listing only the authenticated customer's rows", async () => {
  vi.clearAllMocks()
  mocks.auth.mockResolvedValue({ user: { id: "owner", email: "ignored-session@example.com" } })
  mocks.prisma.$transaction.mockImplementation((fn) => fn(mocks.prisma))
  mocks.prisma.user.findUnique.mockResolvedValue({ email: "owner@example.com", emailVerified: new Date(), name: "Owner" })
  mocks.prisma.customer.findFirst.mockResolvedValue({ id: "anonymous" })
  mocks.prisma.customer.upsert.mockResolvedValue({ id: "customer-owner" })
  mocks.prisma.bookingGroup.findMany.mockResolvedValueOnce([
    { id: "mine", customerEmail: "owner@example.com" }, { id: "other", customerEmail: "someone@example.com" },
  ]).mockResolvedValueOnce([])
  expect((await GET()).status).toBe(200)
  expect(mocks.prisma.bookingGroup.updateMany).toHaveBeenCalledWith({
    where: { id: { in: ["mine"] }, customerId: "anonymous", originatedFrom: "chatbot", teamId: null },
    data: { customerId: "customer-owner" },
  })
  expect(mocks.prisma.bookingGroup.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ where: { customer: { userId: "owner" } } }))
})
