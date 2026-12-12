import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  freeBusy: vi.fn(),
  invalidate: vi.fn(),
  findUnique: vi.fn(),
  findMany: vi.fn(),
  groupUpdate: vi.fn(),
  slotUpdate: vi.fn(),
  slotDeleteMany: vi.fn(),
  replace: vi.fn(),
  cancel: vi.fn(),
  settle: vi.fn(),
  writesEnabled: vi.fn(),
  getCalendarEvent: vi.fn(),
  findMeetingDays: vi.fn(),
  notify: vi.fn(),
}))

vi.mock("@/lib/booking/server/calendar-free-busy/free-busy", () => ({
  getCalendarFreeBusyForUser: mocks.freeBusy,
  invalidateCalendarFreeBusyCache: mocks.invalidate,
}))
vi.mock("@/lib/prisma", () => {
  const prisma = {
    bookingGroup: { findUnique: mocks.findUnique, findMany: mocks.findMany, update: mocks.groupUpdate },
    bookingTimeSlot: { update: mocks.slotUpdate, deleteMany: mocks.slotDeleteMany },
    $transaction: (callback: (tx: unknown) => unknown) => callback(prisma),
  }
  return { prisma }
})
vi.mock("@/lib/booking/server/calendar-event-lifecycle", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/booking/server/calendar-event-lifecycle")>()),
  replaceBookingGroupCalendarEventIntents: mocks.replace,
  cancelBookingGroupCalendarEvents: mocks.cancel,
  settleBookingGroupCancellation: mocks.settle,
}))
vi.mock("@/lib/booking/server/external-write-policy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/booking/server/external-write-policy")>()),
  bookingExternalWritesEnabled: mocks.writesEnabled,
}))
vi.mock("@/lib/booking/server/calendar-free-busy/google-token-cache", () => ({
  getCachedCalendarAccessToken: async () => ({ token: "token" }),
}))
vi.mock("@/lib/google-calendar/server", () => ({
  CALENDAR_TOKEN_USER_ID: "calendar-owner",
  getCalendarEvent: mocks.getCalendarEvent,
}))
vi.mock("@/lib/booking/server/meeting-slots", () => ({ findMeetingDays: mocks.findMeetingDays }))
vi.mock("@/lib/booking/server/email", () => ({ sendBookingOwnerNotification: mocks.notify }))

import {
  cancelCustomerBooking,
  changeCustomerBooking,
  findCustomerBooking,
  listCustomerBookings,
} from "@/lib/booking/server/customer-booking"

const NOW = new Date("2099-06-01T00:00:00+09:00")
// 2099-06-10 14:00-14:30 JST
const SLOT = { start: "2099-06-10T05:00:00.000Z", end: "2099-06-10T05:30:00.000Z" }
const NEW_SLOT = { start: "2099-06-11T01:00:00.000Z", end: "2099-06-11T01:30:00.000Z" }

function event(overrides: Record<string, unknown>) {
  return {
    eventId: "group1",
    startValue: "2099-06-10",
    endValue: "2099-06-11",
    dateOnly: true,
    summary: "【仮キープ】MV / 山田",
    colorId: "4",
    notionTaskType: "仮押さえ",
    transparency: "transparent",
    status: "CONFIRMED",
    ...overrides,
  }
}

function group(overrides: Record<string, unknown> = {}) {
  return {
    id: "group_1",
    updatedAt: new Date(0),
    createdAt: new Date("2099-05-01T00:00:00Z"),
    status: "NEEDS_SCHEDULE",
    projectTitle: "MV",
    contactName: "山田",
    companyName: null,
    phone: null,
    memo: "希望日: 2099/06/10(水)\n素材は後日",
    dueDate: null,
    customerEmail: "client@example.com",
    originatedFrom: "line_liff",
    customer: { userId: "user_1" },
    timeSlots: [],
    calendarEvents: [event({})],
    ...overrides,
  }
}

const meetingGroup = () => group({
  status: "CONFIRMED",
  timeSlots: [{ id: "slot_1", startTime: new Date(SLOT.start), endTime: new Date(SLOT.end), status: "CONFIRMED" }],
  calendarEvents: [event({
    startValue: SLOT.start,
    endValue: SLOT.end,
    dateOnly: false,
    summary: "【仮キープ】【打ち合わせ】MV（Zoom） / 山田",
    colorId: "9",
    transparency: null,
  })],
})

const details = { projectTitle: "MV 本編", contactName: "山田", companyName: "", phone: "", memo: "素材は後日" }

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv("GOOGLE_CALENDAR_BUSY_SOURCE_ID", "calendar_1")
  mocks.freeBusy.mockResolvedValue({ status: 200, bookings: [], busy: [] })
  mocks.getCalendarEvent.mockResolvedValue({ id: "group1", privateProperties: {}, notionTaskType: "仮押さえ" })
  mocks.replace.mockImplementation(async ({ updateDetails }) => {
    await updateDetails?.({
      bookingGroup: { update: mocks.groupUpdate },
      bookingTimeSlot: { update: mocks.slotUpdate, deleteMany: mocks.slotDeleteMany },
    })
    return { complete: true, upsertResults: [], deleteResults: [] }
  })
  mocks.cancel.mockResolvedValue({ complete: true, results: [] })
  mocks.settle.mockResolvedValue({ complete: true, results: [] })
  mocks.writesEnabled.mockReturnValue(true)
  mocks.findMeetingDays.mockResolvedValue([{ date: "2099-06-11", slots: [NEW_SLOT] }])
})

describe("customer booking history", () => {
  it("shows a meeting with its time and method, and a date request with its days", async () => {
    mocks.findMany.mockResolvedValue([meetingGroup(), group()])
    const [meeting, dates] = await listCustomerBookings("user_1", NOW)

    expect(meeting).toMatchObject({ scheduleLabel: "2099/06/10(水) 14:00〜14:30・Zoom", statusLabel: "仮押さえ中", canChange: true })
    expect(dates).toMatchObject({ scheduleLabel: "2099/06/10(水)", memo: "素材は後日", canCancel: true })
    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { customer: { userId: "user_1" } } }))
  })

  it("marks a booking the owner confirmed (本予約) as confirmed and leaves changes to the owner", async () => {
    mocks.findUnique.mockResolvedValue(group())
    mocks.getCalendarEvent.mockResolvedValue({ id: "group1", privateProperties: {}, notionTaskType: "本予約" })

    await expect(findCustomerBooking("group_1", "user_1", false, NOW)).resolves.toMatchObject({
      statusLabel: "確定",
      canChange: false,
      canCancel: false,
    })
  })

  it("closes past bookings, and never shows a cancelled booking or another customer's booking", async () => {
    mocks.findUnique.mockResolvedValueOnce(group())
    await expect(findCustomerBooking("group_1", "user_1", false, new Date("2099-07-01T00:00:00+09:00")))
      .resolves.toMatchObject({ statusLabel: "終了", canChange: false })

    mocks.findUnique.mockResolvedValueOnce(group({ status: "CANCELLED", calendarEvents: [event({ status: "CANCELLED" })] }))
    await expect(findCustomerBooking("group_1", "user_1", false, NOW)).resolves.toBeNull()

    mocks.findUnique.mockResolvedValueOnce(group())
    await expect(findCustomerBooking("group_1", "user_2", false, NOW)).resolves.toBeNull()
  })

  it("leaves cancelled bookings, and ones being cancelled, out of the list", async () => {
    mocks.findMany.mockResolvedValue([
      meetingGroup(),
      group({ id: "group_2", status: "CANCELLED", calendarEvents: [event({ status: "CANCELLED" })] }),
      group({ id: "group_3", status: "PENDING_GCAL_DELETE", calendarEvents: [event({ status: "PENDING_DELETE" })] }),
    ])

    const bookings = await listCustomerBookings("user_1", NOW)

    expect(bookings.map((booking) => booking.id)).toEqual(["group_1"])
  })

  it("finishes a cancellation the calendar has acknowledged when the list is opened", async () => {
    mocks.findMany.mockResolvedValue([{ ...meetingGroup(), status: "PENDING_GCAL_DELETE" }])

    await expect(listCustomerBookings("user_1", NOW)).resolves.toEqual([])
    expect(mocks.settle).toHaveBeenCalledWith({ bookingGroupId: "group_1", calendarId: "calendar_1", accessToken: "token" })
  })

  it("leaves a pending cancellation alone where calendar writes are off", async () => {
    mocks.writesEnabled.mockReturnValue(false)
    mocks.findMany.mockResolvedValue([{ ...meetingGroup(), status: "PENDING_GCAL_DELETE" }])

    await expect(listCustomerBookings("user_1", NOW)).resolves.toEqual([])
    expect(mocks.settle).not.toHaveBeenCalled()
  })

  it("reads a chat booking's whole-day slots as its requested days", async () => {
    mocks.findUnique.mockResolvedValue(group({
      originatedFrom: "chatbot",
      timeSlots: [{ id: "s", startTime: new Date("2099-06-10T00:00:00+09:00"), endTime: new Date("2099-06-12T00:00:00+09:00"), status: "CONFIRMED" }],
      calendarEvents: [event({ dateOnly: false, startValue: "2099-06-09T15:00:00.000Z", endValue: "2099-06-11T15:00:00.000Z" })],
    }))
    await expect(findCustomerBooking("group_1", "user_1", false, NOW)).resolves.toMatchObject({
      schedule: { kind: "dates", dates: ["2099-06-10", "2099-06-11"] },
    })
  })
})

describe("changing a booking", () => {
  it("moves a meeting in place, keeps its calendar entry and tells the owner", async () => {
    mocks.findUnique.mockResolvedValue(meetingGroup())
    const result = await changeCustomerBooking({
      bookingGroupId: "group_1",
      userId: "user_1",
      isAdmin: false,
      now: NOW,
      change: { details, meeting: { ...NEW_SLOT, method: "Google Meet" } },
    })

    expect(result.status).toBe(200)
    expect(mocks.findMeetingDays).toHaveBeenCalledWith(NOW, new Set(["group1"]))
    expect(mocks.slotUpdate).toHaveBeenCalledWith({
      where: { id: "slot_1" },
      data: { startTime: new Date(NEW_SLOT.start), endTime: new Date(NEW_SLOT.end) },
    })
    const intent = mocks.replace.mock.calls[0][0].intents[0]
    expect(intent).toMatchObject({
      eventId: "group1",
      startValue: NEW_SLOT.start,
      endValue: NEW_SLOT.end,
      summary: "【仮キープ】【打ち合わせ】MV 本編（Google Meet） / 山田",
    })
    expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({
      subject: "【LINE打ち合わせ変更】MV 本編",
      lines: expect.arrayContaining(["変更前: 2099/06/10(水) 14:00〜14:30・Zoom", "変更後: 2099/06/11(木) 10:00〜10:30・Google Meet"]),
    }))
  })

  it("lengthens a meeting to 1 hour when the next 30 minutes are free too", async () => {
    mocks.findUnique.mockResolvedValue(meetingGroup())
    const nextStep = { start: "2099-06-11T01:30:00.000Z", end: "2099-06-11T02:00:00.000Z" }
    const hour = { start: NEW_SLOT.start, end: nextStep.end }
    const change = { details, meeting: { ...hour, method: "Zoom" as const } }

    mocks.findMeetingDays.mockResolvedValue([{ date: "2099-06-11", slots: [NEW_SLOT] }])
    await expect(changeCustomerBooking({ bookingGroupId: "group_1", userId: "user_1", isAdmin: false, now: NOW, change }))
      .resolves.toEqual({ status: 409, body: { error: "meeting_slot_unavailable" } })

    mocks.findMeetingDays.mockResolvedValue([{ date: "2099-06-11", slots: [NEW_SLOT, nextStep] }])
    const result = await changeCustomerBooking({ bookingGroupId: "group_1", userId: "user_1", isAdmin: false, now: NOW, change })
    expect(result.status).toBe(200)
    expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({
      lines: expect.arrayContaining(["変更後: 2099/06/11(木) 10:00〜11:00・Zoom"]),
    }))
  })

  it("refuses a meeting time that is no longer free", async () => {
    mocks.findUnique.mockResolvedValue(meetingGroup())
    mocks.findMeetingDays.mockResolvedValue([])
    const result = await changeCustomerBooking({
      bookingGroupId: "group_1", userId: "user_1", isAdmin: false, now: NOW,
      change: { details, meeting: { ...NEW_SLOT, method: "Zoom" } },
    })
    expect(result).toEqual({ status: 409, body: { error: "meeting_slot_unavailable" } })
    expect(mocks.replace).not.toHaveBeenCalled()
  })

  it("re-requests a chat booking's days as plain dates and keeps each day's label", async () => {
    mocks.findUnique.mockResolvedValue(group({
      originatedFrom: "chatbot",
      timeSlots: [{ id: "s", startTime: new Date("2099-06-10T00:00:00+09:00"), endTime: new Date("2099-06-11T00:00:00+09:00"), status: "CONFIRMED" }],
      calendarEvents: [event({ summary: "【仮キープ】MV / 山田（立ち会い）" })],
    }))
    const result = await changeCustomerBooking({
      bookingGroupId: "group_1", userId: "user_1", isAdmin: false, now: NOW,
      change: { details: { ...details, projectTitle: "MV" }, requestedDates: ["2099-06-10", "2099-06-15"] },
    })

    expect(result.status).toBe(200)
    expect(mocks.slotDeleteMany).toHaveBeenCalledWith({ where: { bookingGroupId: "group_1" } })
    expect(mocks.replace.mock.calls[0][0].intents.map((intent: { startValue: string; summary: string }) => [intent.startValue, intent.summary])).toEqual([
      ["2099-06-10", "【仮キープ】MV / 山田（立ち会い）"],
      ["2099-06-15", "【仮キープ】MV / 山田"],
    ])
    expect(mocks.notify.mock.calls[0][0].subject).toBe("【チャットボット予約変更】MV")
  })

  it("does not change a confirmed booking or another customer's booking", async () => {
    mocks.findUnique.mockResolvedValue(group())
    mocks.getCalendarEvent.mockResolvedValue({ id: "group1", privateProperties: {}, notionTaskType: "本予約" })
    await expect(changeCustomerBooking({
      bookingGroupId: "group_1", userId: "user_1", isAdmin: false, now: NOW,
      change: { details, requestedDates: ["2099-06-12"] },
    })).resolves.toEqual({ status: 409, body: { error: "booking_not_changeable" } })

    await expect(changeCustomerBooking({
      bookingGroupId: "group_1", userId: "user_2", isAdmin: false, now: NOW,
      change: { details, requestedDates: ["2099-06-12"] },
    })).resolves.toEqual({ status: 404, body: { error: "not_found" } })
    expect(mocks.replace).not.toHaveBeenCalled()
    expect(mocks.notify).not.toHaveBeenCalled()
  })
})

describe("cancelling a booking", () => {
  it("cancels the calendar entries and tells the owner", async () => {
    mocks.findUnique.mockResolvedValue(group())
    const result = await cancelCustomerBooking({ bookingGroupId: "group_1", userId: "user_1", isAdmin: false, now: NOW })

    expect(result.status).toBe(200)
    expect(mocks.cancel).toHaveBeenCalledWith({ expectedUpdatedAt: new Date(0), bookingGroupId: "group_1", calendarId: "calendar_1", accessToken: "token" })
    expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({
      subject: "【LINE予約キャンセル】MV",
      lines: expect.arrayContaining(["日程: 2099/06/10(水)", expect.stringContaining("補足: 素材は後日")]),
    }))
  })
})

it("does not change details or notify twice when another operation wins", async () => {
  mocks.replace.mockResolvedValueOnce({ conflict: true })
  mocks.cancel.mockResolvedValueOnce({ conflict: true })
  mocks.findUnique.mockResolvedValue(group())
  const request = { bookingGroupId: "group_1", userId: "user_1", isAdmin: false, now: NOW }
  expect((await changeCustomerBooking({
    ...request, change: { details, requestedDates: ["2099-06-11"] },
  })).status).toBe(409)
  expect((await cancelCustomerBooking(request)).status).toBe(409)
  expect(mocks.groupUpdate).not.toHaveBeenCalled()
  expect(mocks.notify).not.toHaveBeenCalled()
})

it("refuses a date locked since the customer opened history", async () => {
  mocks.findUnique.mockResolvedValue(group())
  mocks.freeBusy.mockResolvedValue({ status: 200, busy: [], bookings: [{ start: "2099-06-11", end: "2099-06-12" }] })
  expect(await changeCustomerBooking({
    bookingGroupId: "group_1", userId: "user_1", isAdmin: false, now: NOW,
    change: { details, requestedDates: ["2099-06-11"] },
  })).toEqual({ status: 409, body: { error: "slot_taken" } })
  expect(mocks.replace).not.toHaveBeenCalled()
})

it.each([true, false])("invalidates shared availability after history changes and cancellations (complete=%s)", async complete => {
  mocks.findUnique.mockResolvedValue(group())
  const request = { bookingGroupId: "group_1", userId: "user_1", isAdmin: false, now: NOW }
  mocks.replace.mockResolvedValueOnce({ complete })
  mocks.cancel.mockResolvedValueOnce({ complete })
  await changeCustomerBooking({ ...request, change: { details, requestedDates: ["2099-06-11"] } })
  expect(mocks.invalidate).toHaveBeenCalledTimes(1)
  await cancelCustomerBooking(request)
  expect(mocks.invalidate).toHaveBeenCalledTimes(2)
})
