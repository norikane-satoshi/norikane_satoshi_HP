import { expect, it, vi } from "vitest"
import { getLockedDateKeys } from "@/components/booking/booking-calendar"
import { buildMeetingDays } from "@/lib/booking/domain/meeting"
import { buildPublicAvailabilityMonth } from "@/lib/booking/domain/public-availability"
import { findPreferredDateCalendar } from "@/lib/chatbot/server/availability-finder"
import {
  clearNotionWorkScheduleBusyCacheForTests,
  getNotionMeetingBlocks,
  getNotionWorkScheduleBusyIntervals,
  getNotionWorkTentativeDateKeys,
} from "@/lib/chatbot/server/notion-work-schedule-busy"

const query = vi.hoisted(() => vi.fn())
vi.mock("@/lib/notion/server/client", () => ({
  IB_WORK_DATA_SOURCE_ID: "work",
  getNotionClient: () => ({ dataSources: { query } }),
}))

function row(start: string, end: string | null, type: string, title = "仕事", home = false) {
  return { properties: {
    実施予定日: { type: "date", date: { start, end } },
    名前: { type: "title", title: [{ plain_text: title }] },
    タスク種別: { type: "select", select: { name: type } },
    文脈: { type: "multi_select", multi_select: home ? [{ name: "ホーム" }] : [] },
  } }
}

it("preserves locks, tentative days and meeting steps on the same schedule in all four readers", async () => {
  const now = new Date("2026-06-30T16:00:00+09:00")
  const clock = vi.spyOn(Date, "now").mockReturnValue(+now)
  clearNotionWorkScheduleBusyCacheForTests()
  try {
    query.mockResolvedValue({ results: [
      row("2025-03-01", "2026-07-01", ""),
      row("2026-07-02", "2026-07-03", "仮押さえ"),
      row("2026-07-04T00:00+09:00", "2026-07-05T00:00+09:00", "仮押さえ"),
      row("2026-07-05T12:00+09:00", "2026-07-05T13:00+09:00", "仮押さえ"),
      row("2026-07-06", null, "本予約", "仕込み", true),
      row("2026-07-07", null, "本予約", "【仮キープ】【打ち合わせ】"),
      row("2026-07-08", null, "スケジュール"),
    ] })
    const range = { from: "2026-07-01T00:00+09:00", to: "2026-07-09T00:00+09:00" }
    const busy = await getNotionWorkScheduleBusyIntervals(range)
    const tentativeDateKeys = await getNotionWorkTentativeDateKeys(range)
    const locked = ["2026-07-01", "2026-07-05", "2026-07-06", "2026-07-08"]
    const tentative = ["2026-07-02", "2026-07-03", "2026-07-04"]
    expect(getLockedDateKeys({
      busy: busy.map(slot => ({ ...slot, bufferHours: null, bufferBeforeHours: null, bufferAfterHours: null, summary: null })),
      bookings: [],
    }).filter(date => date.startsWith("2026-07"))).toEqual(locked)
    expect(tentativeDateKeys).toEqual(tentative)
    const calendar = buildPublicAvailabilityMonth({ month: "2026-07", now, busy, tentativeDateKeys })
    expect(calendar.days.filter(d => d.inMonth && d.isBusy).map(d => d.dateKey)).toEqual(locked)
    expect(calendar.tentativeDateKeys).toEqual(tentative)
    const chat = await findPreferredDateCalendar({ now, busyFrom: "2026-07-01", busyMode: "block", lookaheadWeeks: 9 })
    expect(chat.busyDateKeys).toEqual(locked)
    expect(chat.tentativeDateKeys).toEqual(tentative)
    const days = buildMeetingDays({
      now, from: "2026-07-01", to: "2026-07-08", ...await getNotionMeetingBlocks(range),
      meetings: [{ start: "2026-07-07T12:00+09:00", end: "2026-07-07T13:00+09:00" }],
    })
    expect(days.map(d => [d.date, d.slots.length])).toEqual([["2026-07-06", 24], ["2026-07-07", 22]])
  } finally {
    clock.mockRestore()
    clearNotionWorkScheduleBusyCacheForTests()
  }
})
