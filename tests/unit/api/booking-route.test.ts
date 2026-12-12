import { NextRequest } from "next/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

afterEach(() => vi.unstubAllEnvs())

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  evaluateConflicts: vi.fn(),
  findConflictingBookings: vi.fn(),
  resolveConflictForFinalSubmit: vi.fn(),
  isTeamMember: vi.fn(),
  invalidateCalendarFreeBusyCacheForUser: vi.fn(),
  sendBookingConfirmedEmail: vi.fn(),
  sendBookingOwnerNotification: vi.fn(),
  sendMeetingRequestEmail: vi.fn(),
  sendLineBookingReceipt: vi.fn(),
  findMeetingDays: vi.fn(),
  refreshCalendarAccessToken: vi.fn(),
  createCalendarEvent: vi.fn(),
  getCalendarEvent: vi.fn(),
  cancelBookingGroupCalendarEvents: vi.fn(),
  getCachedCalendarAccessToken: vi.fn(),
  calendarEventRows: [] as Array<Record<string, unknown>>,
  prisma: {
    $transaction: vi.fn(),
    account: {
      findFirst: vi.fn(),
    },
    customer: {
      upsert: vi.fn(),
    },
    bookingGroup: {
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    bookingCalendarEvent: {
      createMany: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
    },
    bookingTimeSlot: {
      findUnique: vi.fn(),
      update: vi.fn(),
      create: vi.fn(),
      updateMany: vi.fn(),
    },
    calendarToken: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    adminActionLog: {
      create: vi.fn(),
    },
  },
}))

vi.mock("@/auth", () => ({ auth: mocks.auth }))
vi.mock("@/lib/booking/domain/conflicts", () => ({
  evaluateConflicts: mocks.evaluateConflicts,
  resolveConflictForFinalSubmit: mocks.resolveConflictForFinalSubmit,
}))
vi.mock("@/lib/booking/server/conflicts", () => ({
  findConflictingBookings: mocks.findConflictingBookings,
}))
vi.mock("@/lib/booking/server/team-access", () => ({ isTeamMember: mocks.isTeamMember }))
vi.mock("@/lib/booking/server/calendar-free-busy/free-busy", () => ({
  invalidateCalendarFreeBusyCacheForUser: mocks.invalidateCalendarFreeBusyCacheForUser,
}))
vi.mock("@/lib/booking/server/calendar-free-busy/google-token-cache", () => ({
  getCachedCalendarAccessToken: mocks.getCachedCalendarAccessToken,
}))
vi.mock("@/lib/booking/server/calendar-event-lifecycle", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/booking/server/calendar-event-lifecycle")>()
  return {
    ...original,
    cancelBookingGroupCalendarEvents: mocks.cancelBookingGroupCalendarEvents,
  }
})
vi.mock("@/lib/booking/server/email", () => ({
  sendBookingConfirmedEmail: mocks.sendBookingConfirmedEmail,
  sendBookingOwnerNotification: mocks.sendBookingOwnerNotification,
  sendMeetingRequestEmail: mocks.sendMeetingRequestEmail,
}))
vi.mock("@/lib/booking/server/meeting-slots", () => ({ findMeetingDays: mocks.findMeetingDays }))
vi.mock("@/lib/line/messaging", () => ({ sendLineBookingReceipt: mocks.sendLineBookingReceipt }))
vi.mock("@/lib/google-calendar/server", () => ({
  CALENDAR_TOKEN_USER_ID: "satoshi-calendar-owner",
  createCalendarEvent: mocks.createCalendarEvent,
  getCalendarEvent: mocks.getCalendarEvent,
  refreshCalendarAccessToken: mocks.refreshCalendarAccessToken,
}))
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }))

import { POST } from "@/app/api/booking/route"
import { DELETE, PATCH } from "@/app/api/booking/[id]/route"
import { POST as POSTConflicts } from "@/app/api/booking/conflicts/route"

function request(body: unknown) {
  return new NextRequest("http://localhost/api/booking", {
    method: "POST",
    body: JSON.stringify(body),
  })
}

const MEETING_SLOT = { start: "2099-06-10T05:00:00.000Z", end: "2099-06-10T05:30:00.000Z" }

function validBooking(overrides: Record<string, unknown> = {}) {
  return {
    projectTitle: "Color grading",
    dueDate: "2026-06-30",
    companyName: "NCS",
    contactName: "Satoshi",
    sessionEmail: "satoshi@example.com",
    phone: "",
    memo: "",
    agreed: true,
    selectedSlots: [
      {
        start: "2099-06-10T01:00:00.000Z",
        end: "2099-06-10T02:00:00.000Z",
      },
    ],
    ...overrides,
  }
}

function mockHappyPath() {
  mocks.calendarEventRows.length = 0
  mocks.auth.mockResolvedValue({
    user: { id: "user_1", email: "satoshi@example.com" },
  })
  mocks.prisma.customer.upsert.mockResolvedValue({ id: "customer_1" })
  mocks.findConflictingBookings.mockResolvedValue([])
  mocks.resolveConflictForFinalSubmit.mockReturnValue(null)
  mocks.prisma.$transaction.mockImplementation((callback) => callback(mocks.prisma))
  mocks.prisma.bookingGroup.findUnique.mockResolvedValue(null)
  mocks.prisma.bookingCalendarEvent.createMany.mockImplementation(({ data }) => {
    mocks.calendarEventRows.push(...data.map((row: Record<string, unknown>, index: number) => ({
      id: `intent_${mocks.calendarEventRows.length + index + 1}`,
      attemptCount: 0,
      lastErrorCode: null,
      lastAttemptAt: null,
      lastVerifiedAt: null,
      createdAt: new Date("2099-01-01T00:00:00.000Z"),
      updatedAt: new Date("2099-01-01T00:00:00.000Z"),
      ...row,
    })))
    return { count: data.length }
  })
  mocks.prisma.bookingCalendarEvent.findMany.mockImplementation(({ where }) => mocks.calendarEventRows.filter((row) => {
    if (row.bookingGroupId !== where.bookingGroupId) return false
    if (where.status?.in && !where.status.in.includes(row.status)) return false
    return true
  }))
  mocks.prisma.bookingCalendarEvent.update.mockImplementation(({ where, data }) => {
    const row = mocks.calendarEventRows.find((candidate) => candidate.eventId === where.eventId)
    if (row) Object.assign(row, data)
    return row ?? {}
  })
  mocks.sendBookingConfirmedEmail.mockResolvedValue({ skipped: true })
  mocks.sendLineBookingReceipt.mockResolvedValue({ ok: true })
  mocks.sendBookingOwnerNotification.mockResolvedValue({ skipped: true })
  mocks.sendMeetingRequestEmail.mockResolvedValue({ skipped: true })
  mocks.findMeetingDays.mockResolvedValue([{ date: "2099-06-10", slots: [MEETING_SLOT] }])
  mocks.prisma.account.findFirst.mockResolvedValue(null)
  mocks.prisma.calendarToken.findUnique.mockResolvedValue({
    refreshToken: "refresh_token",
  })
  mocks.refreshCalendarAccessToken.mockResolvedValue({
    accessToken: "access_token",
    expiresAt: new Date("2099-06-10T00:00:00.000Z"),
    scope: "scope",
  })
  mocks.createCalendarEvent.mockResolvedValue({ id: "gcal_1" })
  mocks.getCachedCalendarAccessToken.mockResolvedValue({ token: "access_token", refreshMs: 0 })
  mocks.cancelBookingGroupCalendarEvents.mockResolvedValue({ complete: true, results: [] })
  mocks.prisma.bookingGroup.create.mockResolvedValue({
    id: "group_1",
    timeSlots: [{ id: "slot_1" }],
  })
  mocks.prisma.bookingGroup.updateMany.mockResolvedValue({ count: 1 })
  mocks.prisma.bookingGroup.update.mockResolvedValue({})
  mocks.prisma.bookingTimeSlot.updateMany.mockResolvedValue({ count: 1 })
  process.env.GOOGLE_CALENDAR_BUSY_SOURCE_ID = "calendar_1"
}

describe("POST /api/booking", () => {
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "production")
    vi.stubEnv("VERCEL", "1")
    vi.stubEnv("VERCEL_ENV", "production")
    vi.stubEnv("VITEST", "")
    vi.stubEnv("BOOKING_EXTERNAL_WRITES", "")
    vi.clearAllMocks()
    delete process.env.GOOGLE_CALENDAR_BUSY_SOURCE_ID
  })

  it("returns 401 when unauthenticated", async () => {
    mocks.auth.mockResolvedValue(null)

    const response = await POST(request(validBooking()))

    expect(response.status).toBe(401)
    await expect(response.json()).resolves.toEqual({ error: "unauthorized" })
  })

  it("returns invalid_request for malformed JSON", async () => {
    mocks.auth.mockResolvedValue({
      user: { id: "user_1", email: "satoshi@example.com" },
    })

    const response = await POST(new NextRequest("http://localhost/api/booking", {
      method: "POST",
      body: "{",
    }))

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({ error: "invalid_request" })
  })

  it("creates a personal booking with teamId null", async () => {
    mockHappyPath()

    const response = await POST(request(validBooking({ teamId: null })))
    const json = await response.json()

    expect(response.status).toBe(200)
    expect(json).toEqual({
      status: "ok",
      bookingGroupId: "group_1",
      bookingIds: ["slot_1"],
      bookingStatus: "CONFIRMED",
    })
    expect(mocks.isTeamMember).not.toHaveBeenCalled()
    expect(mocks.prisma.bookingGroup.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ teamId: null }),
      }),
    )
    expect(mocks.invalidateCalendarFreeBusyCacheForUser).toHaveBeenCalledWith("user_1", null)
  })

  it("rejects team bookings when the user is not a member", async () => {
    mockHappyPath()
    mocks.isTeamMember.mockResolvedValue(false)

    const response = await POST(request(validBooking({ teamId: "team_1" })))

    expect(response.status).toBe(401)
    await expect(response.json()).resolves.toEqual({ error: "unauthorized" })
  })

  it("creates a team booking when the user is a member", async () => {
    mockHappyPath()
    mocks.isTeamMember.mockResolvedValue(true)

    const response = await POST(request(validBooking({ teamId: "team_1" })))

    expect(response.status).toBe(200)
    expect(mocks.isTeamMember).toHaveBeenCalledWith("user_1", "team_1")
    expect(mocks.prisma.bookingGroup.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ teamId: "team_1" }),
      }),
    )
    expect(mocks.invalidateCalendarFreeBusyCacheForUser).toHaveBeenCalledWith("user_1", "team_1")
  })

  it("persists the authenticated user email on bookingGroup creation", async () => {
    mockHappyPath()

    const response = await POST(request(validBooking()))

    expect(response.status).toBe(200)
    expect(mocks.prisma.bookingGroup.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ customerEmail: "satoshi@example.com" }),
      }),
    )
  })

  it("returns invalid_request for malformed input", async () => {
    mockHappyPath()

    const response = await POST(request({ projectTitle: "" }))

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({ error: "invalid_request" })
  })

  it("returns slot_taken when conflict resolution blocks the slot", async () => {
    mockHappyPath()
    mocks.findConflictingBookings.mockResolvedValue([{ id: "slot_busy" }])
    mocks.resolveConflictForFinalSubmit.mockReturnValue("slot_taken")

    const response = await POST(request(validBooking()))

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toEqual({ error: "slot_taken" })
  })

  it("returns unauthorized when session email differs from the submitted email", async () => {
    mockHappyPath()
    mocks.auth.mockResolvedValue({
      user: { id: "user_1", email: "other@example.com" },
    })

    const response = await POST(request(validBooking()))

    expect(response.status).toBe(401)
    await expect(response.json()).resolves.toEqual({ error: "unauthorized" })
  })

  it("allows LINE LIFF bookings with a session user id and contact email input when the provider has no email", async () => {
    mockHappyPath()
    mocks.auth.mockResolvedValue({
      user: { id: "line_user_1", email: null },
    })
    mocks.prisma.account.findFirst.mockResolvedValue({ providerAccountId: "Uline123" })

    const response = await POST(request(validBooking({
      entryPoint: "line_liff",
      sessionEmail: "client@example.com",
    })))

    expect(response.status).toBe(200)
    expect(mocks.prisma.bookingGroup.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          customerEmail: "client@example.com",
          originatedFrom: "line_liff",
          lineUserId: "Uline123",
        }),
      }),
    )
    expect(mocks.sendLineBookingReceipt).toHaveBeenCalledWith(expect.objectContaining({
      lineUserId: "Uline123",
      scheduleLabel: "2099/06/10(水) 10:00 - 2099/06/10(水) 11:00",
    }))
    expect(mocks.sendBookingConfirmedEmail).not.toHaveBeenCalled()
    expect(mocks.invalidateCalendarFreeBusyCacheForUser).toHaveBeenCalledWith("line_user_1", null)
  })

  it("allows LINE LIFF date requests without email when the LINE session has a user id", async () => {
    mockHappyPath()
    mocks.auth.mockResolvedValue({
      user: { id: "line_user_1", email: null },
    })
    mocks.prisma.account.findFirst.mockResolvedValue({ providerAccountId: "Uline123" })
    mocks.prisma.bookingGroup.create.mockResolvedValue({
      id: "group_1",
      timeSlots: [],
    })

    const response = await POST(request(validBooking({
      entryPoint: "line_liff",
      sessionEmail: "",
      selectedSlots: [],
      requestedDates: ["2099-06-10"],
    })))

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      bookingStatus: "NEEDS_SCHEDULE",
      scheduleStatus: "unscheduled",
    })
    expect(mocks.prisma.bookingGroup.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          customerEmail: null,
          originatedFrom: "line_liff",
          lineUserId: "Uline123",
          status: "NEEDS_SCHEDULE",
        }),
      }),
    )
    expect(mocks.sendLineBookingReceipt).toHaveBeenCalledWith(expect.objectContaining({
      lineUserId: "Uline123",
      scheduleLabel: "2099/06/10(水)",
    }))
    expect(mocks.sendBookingConfirmedEmail).not.toHaveBeenCalled()
    expect(mocks.invalidateCalendarFreeBusyCacheForUser).not.toHaveBeenCalled()
  })

  it("keeps LINE receipt failures non-fatal and logs the failed method", async () => {
    vi.stubEnv("NODE_ENV", "production")
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined)
    mockHappyPath()
    mocks.auth.mockResolvedValue({
      user: { id: "line_user_1", email: null },
    })
    mocks.prisma.account.findFirst.mockResolvedValue({ providerAccountId: "Uline123" })
    mocks.prisma.bookingGroup.create.mockResolvedValue({
      id: "group_1",
      timeSlots: [],
    })
    mocks.sendLineBookingReceipt.mockResolvedValue({ ok: false, status: 401, error: "invalid token" })

    const response = await POST(request(validBooking({
      entryPoint: "line_liff",
      sessionEmail: "",
      selectedSlots: [],
      requestedDates: ["2099-06-10"],
    })))

    expect(response.status).toBe(200)
    const log = JSON.parse(String(info.mock.calls[0]?.[0]))
    expect(log).toEqual({
      event: "booking_line_receipt_failed",
      status: 401,
      errorCode: "line_receipt_failed",
    })
    expect(JSON.stringify(log)).not.toContain("group_1")
    expect(JSON.stringify(log)).not.toContain("invalid token")
    info.mockRestore()
    vi.unstubAllEnvs()
  })

  it("ignores a LINE user id sent by the browser and uses only the signed-in LINE account", async () => {
    mockHappyPath()
    mocks.auth.mockResolvedValue({
      user: { id: "google_user_1", email: null },
    })

    const response = await POST(request(validBooking({
      entryPoint: "line_liff",
      lineUserId: "Uattacker",
      sessionEmail: "client@example.com",
    })))

    expect(response.status).toBe(200)
    expect(mocks.prisma.account.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { userId: "google_user_1", provider: "line" },
    }))
    expect(mocks.prisma.bookingGroup.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ lineUserId: null }) }),
    )
    expect(mocks.sendLineBookingReceipt).not.toHaveBeenCalled()
    expect(mocks.sendBookingConfirmedEmail).toHaveBeenCalled()
  })

  it.each([
    { name: "web", body: {}, subject: "【Web予約通知】Color grading", first: "HPの予約カレンダーから申し込みがありました。" },
    { name: "LINE", body: { entryPoint: "line_liff" }, subject: "【LINE予約通知】Color grading", first: "公式LINEの予約カレンダーから申し込みがありました。" },
  ])("notifies the owner of a $name booking", async ({ body, subject, first }) => {
    mockHappyPath()

    const response = await POST(request(validBooking(body)))

    expect(response.status).toBe(200)
    expect(mocks.sendBookingOwnerNotification).toHaveBeenCalledTimes(1)
    const args = mocks.sendBookingOwnerNotification.mock.calls[0][0]
    expect(args.subject).toBe(subject)
    expect(args.replyTo).toBe("satoshi@example.com")
    expect(args.lines[0]).toBe(first)
    expect(args.lines.join("\n")).toContain("案件名: Color grading")
    expect(args.lines.join("\n")).toContain("予約番号: group_1")
  })

  it("keeps the booking when the owner notification fails", async () => {
    mockHappyPath()
    mocks.sendBookingOwnerNotification.mockRejectedValue(new Error("resend down"))

    const response = await POST(request(validBooking()))

    expect(response.status).toBe(200)
    expect(mocks.prisma.bookingGroup.create).toHaveBeenCalled()
  })

  describe("meeting-only booking", () => {
    const meeting = (overrides: Record<string, unknown> = {}) => validBooking({
      selectedSlots: [MEETING_SLOT],
      meetingMethod: "Google Meet",
      dueDate: "",
      ...overrides,
    })

    it("holds the 30-minute slot as a meeting and tells the owner and the customer", async () => {
      mockHappyPath()

      const response = await POST(request(meeting()))

      expect(response.status).toBe(200)
      expect(mocks.createCalendarEvent).toHaveBeenCalledWith(expect.objectContaining({
        summary: "【仮キープ】【打ち合わせ】Color grading（Google Meet） / Satoshi",
        start: MEETING_SLOT.start,
        end: MEETING_SLOT.end,
      }))
      const owner = mocks.sendBookingOwnerNotification.mock.calls[0][0]
      expect(owner.subject).toBe("【Web打ち合わせ予約】Color grading")
      expect(owner.lines[0]).toBe("HPの予約カレンダーから打ち合わせの申し込みがありました。")
      expect(owner.lines.join("\n")).toContain("打ち合わせ: 2099/06/10(水) 14:00〜14:30")
      expect(owner.lines.join("\n")).toContain("方法: Google Meet")
      expect(mocks.sendMeetingRequestEmail).toHaveBeenCalledWith(expect.objectContaining({
        to: "satoshi@example.com",
        scheduleLabel: "2099/06/10(水) 14:00〜14:30",
        meetingMethod: "Google Meet",
      }))
      expect(mocks.sendBookingConfirmedEmail).not.toHaveBeenCalled()
    })

    it("sends the LINE receipt with the meeting time and method", async () => {
      mockHappyPath()
      mocks.auth.mockResolvedValue({ user: { id: "line_user_1", email: null } })
      mocks.prisma.account.findFirst.mockResolvedValue({ providerAccountId: "Uline123" })

      const response = await POST(request(meeting({ entryPoint: "line_liff", sessionEmail: "", meetingMethod: "Zoom" })))

      expect(response.status).toBe(200)
      expect(mocks.sendLineBookingReceipt).toHaveBeenCalledWith({
        lineUserId: "Uline123",
        projectTitle: "Color grading",
        scheduleLabel: "2099/06/10(水) 14:00〜14:30",
        meetingMethod: "Zoom",
      })
      expect(mocks.sendBookingOwnerNotification.mock.calls[0][0].subject).toBe("【LINE打ち合わせ予約】Color grading")
    })

    it("refuses a slot that is no longer free, before saving anything", async () => {
      mockHappyPath()
      mocks.findMeetingDays.mockResolvedValue([{ date: "2099-06-10", slots: [] }])

      const response = await POST(request(meeting()))

      expect(response.status).toBe(409)
      await expect(response.json()).resolves.toEqual({ error: "meeting_slot_unavailable" })
      expect(mocks.prisma.bookingGroup.create).not.toHaveBeenCalled()
      expect(mocks.createCalendarEvent).not.toHaveBeenCalled()
    })

    it.each([
      ["a slot that is not 30 minutes or 1 hour", { selectedSlots: [{ start: MEETING_SLOT.start, end: "2099-06-10T06:30:00.000Z" }] }],
      ["two slots", { selectedSlots: [MEETING_SLOT, MEETING_SLOT] }],
      ["a phone meeting without a phone number", { meetingMethod: "電話", phone: "" }],
    ])("rejects %s", async (_name, overrides) => {
      mockHappyPath()

      const response = await POST(request(meeting(overrides)))

      expect(response.status).toBe(400)
      expect(mocks.prisma.bookingGroup.create).not.toHaveBeenCalled()
    })
  })

  it("keeps normal web bookings blocked when the authenticated session has no email", async () => {
    mockHappyPath()
    mocks.auth.mockResolvedValue({
      user: { id: "line_user_1", email: null },
    })
    mocks.prisma.account.findFirst.mockResolvedValue({ providerAccountId: "Uline123" })

    const response = await POST(request(validBooking()))

    expect(response.status).toBe(401)
    await expect(response.json()).resolves.toEqual({ error: "unauthorized" })
    expect(mocks.prisma.bookingGroup.create).not.toHaveBeenCalled()
  })

  it("does not let LINE LIFF override an existing authenticated email", async () => {
    mockHappyPath()
    mocks.auth.mockResolvedValue({
      user: { id: "user_1", email: "session@example.com" },
    })

    const response = await POST(request(validBooking({
      entryPoint: "line_liff",
      sessionEmail: "client@example.com",
    })))

    expect(response.status).toBe(401)
    await expect(response.json()).resolves.toEqual({ error: "unauthorized" })
    expect(mocks.prisma.bookingGroup.create).not.toHaveBeenCalled()
  })

  it("creates the booking and returns 207 when GOOGLE_CALENDAR_BUSY_SOURCE_ID is missing", async () => {
    mockHappyPath()
    delete process.env.GOOGLE_CALENDAR_BUSY_SOURCE_ID

    const response = await POST(request(validBooking()))
    const json = await response.json()

    expect(response.status).toBe(207)
    expect(json).toMatchObject({
      status: "ok_with_warning",
      bookingGroupId: "group_1",
      bookingIds: ["slot_1"],
      bookingStatus: "CONFIRMED",
      gcalError: "GOOGLE_CALENDAR_BUSY_SOURCE_ID is not set",
    })
    expect(mocks.createCalendarEvent).not.toHaveBeenCalled()
    expect(mocks.invalidateCalendarFreeBusyCacheForUser).toHaveBeenCalledWith("user_1", null)
  })

  it("keeps the booking when confirmation email fails", async () => {
    vi.stubEnv("NODE_ENV", "production")
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined)
    mockHappyPath()
    mocks.sendBookingConfirmedEmail.mockRejectedValue(new Error("resend down"))

    const response = await POST(request(validBooking()))

    expect(response.status).toBe(200)
    const logged = String(info.mock.calls[0]?.[0])
    expect(JSON.parse(logged)).toEqual({
      event: "booking_customer_email_failed",
      tag: "tentative_hold",
      errorCode: "Error",
    })
    expect(logged).not.toContain("satoshi@example.com")
    expect(logged).not.toContain("resend down")
    info.mockRestore()
    vi.unstubAllEnvs()
  })

  it("logs non-Error confirmation email failures without failing the booking", async () => {
    vi.stubEnv("NODE_ENV", "production")
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined)
    mockHappyPath()
    mocks.sendBookingConfirmedEmail.mockRejectedValue("down")

    const response = await POST(request(validBooking()))

    expect(response.status).toBe(200)
    expect(JSON.parse(String(info.mock.calls[0]?.[0]))).toEqual({
      event: "booking_customer_email_failed",
      tag: "tentative_hold",
      errorCode: "unknown_error",
    })
    info.mockRestore()
    vi.unstubAllEnvs()
  })

  it("skips the initial receipt if reconciliation already won confirmation", async () => {
    mockHappyPath()
    mocks.prisma.bookingGroup.updateMany.mockResolvedValueOnce({ count: 0 })
    await POST(request(validBooking()))
    expect(mocks.sendBookingConfirmedEmail).not.toHaveBeenCalled()
  })

  it("does not persist a confirmed group if its slots fail to commit", async () => {
    mockHappyPath()
    let status = "PENDING_GCAL"
    mocks.prisma.bookingGroup.updateMany.mockImplementationOnce(async ({ data }) => { status = data.status; return { count: 1 } })
    mocks.prisma.bookingTimeSlot.updateMany.mockRejectedValueOnce(new Error("slot update failed"))
    mocks.prisma.$transaction.mockImplementation(async callback => {
      const before = status
      try {
        return await callback(mocks.prisma)
      } catch (error) {
        status = before
        throw error
      }
    })
    const response = await POST(request(validBooking()))
    expect(response.status).toBe(202)
    expect(status).toBe("PENDING_GCAL")
    expect(mocks.sendBookingConfirmedEmail).not.toHaveBeenCalled()
  })

  it("keeps a durable pending hold when the Google Calendar write fails", async () => {
    vi.stubEnv("NODE_ENV", "production")
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined)
    mockHappyPath()
    mocks.createCalendarEvent.mockRejectedValue(new Error("gcal down"))

    const response = await POST(request(validBooking()))
    const json = await response.json()

    expect(response.status).toBe(202)
    expect(json).toEqual({
      status: "pending_reconcile",
      bookingGroupId: "group_1",
      gcalEventId: null,
    })
    expect(String(info.mock.calls[0]?.[0])).not.toContain("group_1")
    expect(String(info.mock.calls[0]?.[0])).not.toContain("gcal down")
    info.mockRestore()
    vi.unstubAllEnvs()
  })

  it("keeps a durable pending hold when the shared Google Calendar token is missing", async () => {
    vi.stubEnv("NODE_ENV", "production")
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined)
    mockHappyPath()
    mocks.prisma.calendarToken.findUnique.mockResolvedValue(null)

    const response = await POST(request(validBooking()))
    const json = await response.json()

    expect(response.status).toBe(202)
    expect(json).toEqual({
      status: "pending_reconcile",
      bookingGroupId: "group_1",
      gcalEventId: null,
    })
    expect(mocks.refreshCalendarAccessToken).not.toHaveBeenCalled()
    expect(String(info.mock.calls[0]?.[0])).not.toContain("group_1")
    info.mockRestore()
    vi.unstubAllEnvs()
  })

  it("returns normalized internal errors for unexpected persistence failures", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    mockHappyPath()
    mocks.prisma.bookingGroup.create.mockRejectedValue(new Error("db down"))

    const response = await POST(request(validBooking()))

    expect(response.status).toBe(500)
    await expect(response.json()).resolves.toEqual({ error: "INTERNAL_ERROR" })
    error.mockRestore()
  })
})

describe("POST /api/booking/conflicts", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("returns 401 for unauthenticated conflict checks", async () => {
    mocks.auth.mockResolvedValue(null)

    const response = await POSTConflicts(request({
      start: "2099-06-10T01:00:00.000Z",
      end: "2099-06-10T02:00:00.000Z",
    }))

    expect(response.status).toBe(401)
  })

  it("returns invalid_request for reversed conflict checks", async () => {
    mocks.auth.mockResolvedValue({ user: { id: "user_1" } })

    const response = await POSTConflicts(request({
      start: "2099-06-10T02:00:00.000Z",
      end: "2099-06-10T01:00:00.000Z",
    }))

    expect(response.status).toBe(400)
  })

  it("returns ok when no conflict exists", async () => {
    mocks.auth.mockResolvedValue({ user: { id: "user_1" } })
    mocks.findConflictingBookings.mockResolvedValue([])
    mocks.evaluateConflicts.mockReturnValue({ kind: "ok" })
    mocks.resolveConflictForFinalSubmit.mockReturnValue(null)

    const response = await POSTConflicts(request({
      start: "2099-06-10T01:00:00.000Z",
      end: "2099-06-10T02:00:00.000Z",
      excludeBookingId: "slot_1",
    }))

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ verdict: "ok" })
  })

  it("returns block when a confirmed conflict exists", async () => {
    mocks.auth.mockResolvedValue({ user: { id: "user_1" } })
    mocks.findConflictingBookings.mockResolvedValue([{ id: "slot_busy" }])
    mocks.evaluateConflicts.mockReturnValue({ kind: "block", code: "slot_taken" })
    mocks.resolveConflictForFinalSubmit.mockReturnValue("slot_taken")

    const response = await POSTConflicts(request({
      start: "2099-06-10T01:00:00.000Z",
      end: "2099-06-10T02:00:00.000Z",
    }))

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      verdict: "block",
      reason: "slot_taken",
      message: "この時間枠は既に予約が確定しています",
    })
  })
})

describe("/api/booking/[id]", () => {
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "production")
    vi.stubEnv("VERCEL", "1")
    vi.stubEnv("VERCEL_ENV", "production")
    vi.stubEnv("VITEST", "")
    vi.stubEnv("BOOKING_EXTERNAL_WRITES", "")
    vi.clearAllMocks()
    process.env.GOOGLE_CALENDAR_BUSY_SOURCE_ID = "calendar_1"
    mocks.findConflictingBookings.mockResolvedValue([])
    mocks.getCachedCalendarAccessToken.mockResolvedValue({ token: "access_token", refreshMs: 0 })
    mocks.getCalendarEvent.mockResolvedValue({ notionTaskType: "仮押さえ" })
    mocks.cancelBookingGroupCalendarEvents.mockResolvedValue({ complete: true, results: [] })
  })

  function context(id = "slot_1") {
    return { params: Promise.resolve({ id }) }
  }

  function ownedSlot(overrides: Record<string, unknown> = {}) {
    const bookingGroupOverrides = (overrides.bookingGroup ?? {}) as Record<string, unknown>
    return {
      id: "slot_1",
      bookingGroupId: "group_1",
      status: "CONFIRMED",
      ...overrides,
      bookingGroup: {
        id: "group_1",
        projectTitle: "Color grading",
        contactName: "Satoshi",
        customerEmail: "satoshi@example.com",
        phone: null,
        companyName: null,
        memo: null,
        dueDate: null,
        teamId: null,
        status: "CONFIRMED",
        gcalEventId: null,
        calendarEvents: [],
        bufferBeforeHours: 1,
        bufferAfterHours: 1,
        customer: { userId: "user_1" },
        team: { members: [] },
        timeSlots: [
          {
            id: "slot_1",
            startTime: new Date("2099-06-10T01:00:00.000Z"),
            endTime: new Date("2099-06-10T02:00:00.000Z"),
            status: "CONFIRMED",
          },
        ],
        ...bookingGroupOverrides,
      },
    }
  }

  it.each(["PENDING_GCAL_DELETE", "CANCELLED", "PENDING_GCAL_REPLACE", "CONFIRMED"])(
    "protects a %s slot during a transition or after owner confirmation", async (status) => {
      mocks.auth.mockResolvedValue({ user: { id: "user_1" } })
      mocks.prisma.bookingTimeSlot.findUnique.mockResolvedValue(ownedSlot({ bookingGroup: {
        status, calendarEvents: [{ eventId: "event1", status: "CONFIRMED", notionTaskType: "仮押さえ" }],
      } }))
      mocks.getCalendarEvent.mockResolvedValue({ notionTaskType: "本予約" })
      expect((await DELETE(new NextRequest("http://localhost/api/booking/slot_1"), context())).status).toBe(409)
      expect((await PATCH(request({ action: "update_details", memo: "test" }), context())).status).toBe(409)
      expect(mocks.cancelBookingGroupCalendarEvents).not.toHaveBeenCalled()
      expect(mocks.prisma.bookingGroup.update).not.toHaveBeenCalled()
    },
  )

  it("deletes an owned slot and clears its Google Calendar event", async () => {
    mocks.auth.mockResolvedValue({ user: { id: "user_1" } })
    mocks.prisma.bookingTimeSlot.findUnique.mockResolvedValue(
      ownedSlot({ bookingGroup: { status: "CONFIRMED", gcalEventId: "gcal_1", customer: { userId: "user_1" } } }),
    )
    mocks.prisma.bookingTimeSlot.update.mockResolvedValue({})
    mocks.prisma.bookingGroup.update.mockResolvedValue({})

    const response = await DELETE(new NextRequest("http://localhost/api/booking/slot_1"), context())

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ status: "ok", mode: "cancel", bookingId: "slot_1" })
    expect(mocks.cancelBookingGroupCalendarEvents).toHaveBeenCalledWith({
      bookingGroupId: "group_1",
      calendarId: "calendar_1",
      accessToken: "access_token",
    })
  })

  it("returns 401 for unauthenticated slot deletion", async () => {
    mocks.auth.mockResolvedValue(null)

    const response = await DELETE(new NextRequest("http://localhost/api/booking/slot_1"), context())

    expect(response.status).toBe(401)
    expect(mocks.prisma.bookingTimeSlot.findUnique).not.toHaveBeenCalled()
  })

  it("rejects missing or unowned slots", async () => {
    mocks.auth.mockResolvedValue({ user: { id: "user_1" } })
    mocks.prisma.bookingTimeSlot.findUnique.mockResolvedValue(
      ownedSlot({ bookingGroup: { status: "CONFIRMED", gcalEventId: null, customer: { userId: "other" } } }),
    )

    const response = await DELETE(new NextRequest("http://localhost/api/booking/slot_1"), context())

    expect(response.status).toBe(404)
  })

  it("moves an owned slot", async () => {
    mocks.auth.mockResolvedValue({ user: { id: "user_1" } })
    mocks.prisma.bookingTimeSlot.findUnique.mockResolvedValue(ownedSlot())
    mocks.prisma.bookingTimeSlot.update.mockResolvedValue({ id: "slot_1", bookingGroupId: "group_1" })

    const response = await PATCH(
      request({
        action: "move",
        start: "2099-06-10T03:00:00.000Z",
        end: "2099-06-10T04:00:00.000Z",
      }),
      context(),
    )

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      status: "ok",
      action: "move",
      bookingId: "slot_1",
      bookingGroupId: "group_1",
    })
  })

  it("returns 401 for unauthenticated slot patching", async () => {
    mocks.auth.mockResolvedValue(null)

    const response = await PATCH(
      request({
        action: "move",
        start: "2099-06-10T03:00:00.000Z",
        end: "2099-06-10T04:00:00.000Z",
      }),
      context(),
    )

    expect(response.status).toBe(401)
    expect(mocks.prisma.bookingTimeSlot.findUnique).not.toHaveBeenCalled()
  })

  it("returns 404 for missing slots during patching", async () => {
    mocks.auth.mockResolvedValue({ user: { id: "user_1" } })
    mocks.prisma.bookingTimeSlot.findUnique.mockResolvedValue(null)

    const response = await PATCH(
      request({
        action: "move",
        start: "2099-06-10T03:00:00.000Z",
        end: "2099-06-10T04:00:00.000Z",
      }),
      context(),
    )

    expect(response.status).toBe(404)
  })

  it("rejects invalid move payloads", async () => {
    mocks.auth.mockResolvedValue({ user: { id: "user_1" } })
    mocks.prisma.bookingTimeSlot.findUnique.mockResolvedValue(ownedSlot())

    const response = await PATCH(
      request({
        action: "move",
        start: "2099-06-10T04:00:00.000Z",
        end: "2099-06-10T03:00:00.000Z",
      }),
      context(),
    )

    expect(response.status).toBe(400)
  })
})
