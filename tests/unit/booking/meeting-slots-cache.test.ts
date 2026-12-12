import { expect, it, vi } from "vitest"
import { NextRequest } from "next/server"
import { GET } from "@/app/api/booking/meeting-slots/route"
import { findMeetingDays } from "@/lib/booking/server/meeting-slots"
import { getNotionMeetingBlocks } from "@/lib/chatbot/server/notion-work-schedule-busy"

vi.mock("@/auth", () => ({ auth: vi.fn() }))
vi.mock("@/lib/booking/server/customer-booking", () => ({ ownBookingEventIds: vi.fn() }))
vi.mock("@/lib/booking/server/calendar-free-busy/google-token-cache", () => ({
  getCachedCalendarAccessToken: async () => ({ token: "test" }),
}))
vi.mock("@/lib/google-calendar/server", () => ({
  CALENDAR_TOKEN_USER_ID: "test",
  listMeetingCalendarBlocks: async () => ({ busy: [], meetings: [] }),
}))
vi.mock("@/lib/chatbot/server/notion-work-schedule-busy", () => ({
  getNotionMeetingBlocks: vi.fn(async () => ({ busy: [], tentativeDateKeys: [] })),
}))

it("shares picker reads but rechecks Notion for meeting creation and changes", async () => {
  vi.stubEnv("GOOGLE_CALENDAR_BUSY_SOURCE_ID", "test")
  try {
    expect((await GET(new NextRequest("http://localhost/api/booking/meeting-slots"))).status).toBe(200)
    await findMeetingDays()
    await findMeetingDays(new Date(), new Set(["existing"]))
    expect(vi.mocked(getNotionMeetingBlocks).mock.calls.map(([args]) => args.useCache)).toEqual([true, false, false])
  } finally {
    vi.unstubAllEnvs()
  }
})
