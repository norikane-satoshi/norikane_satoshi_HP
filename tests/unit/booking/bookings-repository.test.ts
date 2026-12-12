import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    bookingTimeSlot: {
      findMany: mocks.findMany,
    },
  },
}))

import { listAllBookings } from "@/lib/booking/server/calendar-free-busy/bookings-repository"

describe("calendar booking repository", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("lists all confirmed bookings and applies default buffers", async () => {
    mocks.findMany.mockResolvedValue([{
      id: "slot_1",
      bookingGroupId: "group_1",
      startTime: new Date("2026-07-10T01:00:00.000Z"),
      endTime: new Date("2026-07-10T02:00:00.000Z"),
      status: "CONFIRMED",
      bookingGroup: {
        projectTitle: "Project",
        status: "CONFIRMED",
        bufferBeforeHours: null,
        bufferAfterHours: null,
        calendarEvents: [{ summary: "【仮キープ】Project / 山田" }],
        customer: { userId: "user_1" },
      },
    }])

    await expect(listAllBookings(
      "2026-07-01T00:00:00.000Z",
      "2026-08-01T00:00:00.000Z",
    )).resolves.toEqual([expect.objectContaining({
      id: "slot_1",
      customerUserId: "user_1",
      bufferBeforeHours: 1,
      bufferAfterHours: 1,
    })])
    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ bookingGroup: {} }),
    }))
  })

  it("leaves meetings out, so a customer's own meeting never locks their calendar day", async () => {
    const slot = (id: string, summary: string, status = "CONFIRMED") => ({
      id,
      bookingGroupId: `group_${id}`,
      startTime: new Date("2026-12-13T05:00:00.000Z"),
      endTime: new Date("2026-12-13T05:30:00.000Z"),
      status: "CONFIRMED",
      bookingGroup: {
        projectTitle: "Project",
        status,
        bufferBeforeHours: 1,
        bufferAfterHours: 1,
        calendarEvents: [{ summary }],
        customer: { userId: "user_1" },
      },
    })
    mocks.findMany.mockResolvedValue([
      slot("meeting", "【仮キープ】【打ち合わせ】Project（Zoom） / 山田"),
      slot("cancelling", "Project", "PENDING_GCAL_DELETE"),
      slot("cancelled", "Project", "CANCELLED"),
      slot("work", "【仮キープ】Project / 山田"),
    ])

    const bookings = await listAllBookings("2026-12-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z")
    expect(bookings.map((booking) => booking.id)).toEqual(["work"])
  })
})

it("keeps all-day chat holds selectable and confirmed work blocked", async () => {
  mocks.findMany.mockResolvedValue(["仮押さえ", "本予約"].map(notionTaskType => ({
    id: notionTaskType,
    startTime: new Date("2026-12-31T15:00:00Z"),
    endTime: new Date("2027-01-01T15:00:00Z"),
    bookingGroup: { status: "CONFIRMED", customer: {}, calendarEvents: [{ summary: "Work", status: "CONFIRMED", notionTaskType }] },
  })))
  const bookings = await listAllBookings("2026-12-31T15:00:00Z", "2027-01-01T15:00:00Z")
  expect(bookings.map(booking => booking.id)).toEqual(["本予約"])
})
