import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  cancelled: vi.fn(),
  legacy: vi.fn(),
  getNotionClient: vi.fn(),
}))

vi.mock("@/lib/prisma", () => ({ prisma: {
  bookingCalendarEvent: { findMany: mocks.cancelled },
  bookingGroup: { findMany: mocks.legacy },
} }))

vi.mock("@/lib/notion/server/client", () => ({
  IB_WORK_DATA_SOURCE_ID: "ib_work",
  getNotionClient: mocks.getNotionClient,
}))

import {
  clearNotionWorkScheduleBusyCacheForTests,
  getNotionMeetingBlocks,
  getNotionWorkScheduleBusyIntervals,
  getNotionWorkTentativeDateKeys,
} from "./notion-work-schedule-busy"

function page(date: { start: string; end?: string | null }, taskType: string, title = "仕事", contexts: string[] = []) {
  return {
    object: "page",
    id: `${date.start}-${taskType}-${title}`,
    properties: {
      文脈: {
        type: "multi_select",
        multi_select: contexts.map((name) => ({ name })),
      },
      名前: {
        type: "title",
        title: [{ plain_text: title }],
      },
      実施予定日: {
        type: "date",
        date,
      },
      タスク種別: {
        type: "select",
        select: { name: taskType },
      },
    },
  }
}

describe("notion work schedule busy reader", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    clearNotionWorkScheduleBusyCacheForTests()
    mocks.getNotionClient.mockReturnValue({
      dataSources: {
        query: mocks.query,
      },
    })
    mocks.query.mockResolvedValue({
      results: [
        page({ start: "2026-07-15T10:00:00.000+09:00", end: "2026-07-15T11:00:00.000+09:00" }, "仮押さえ"),
        page({ start: "2026-07-16", end: "2026-07-17" }, "仮押さえ"),
        page({ start: "2026-07-18" }, "本予約"),
      ],
      has_more: false,
      next_cursor: null,
    })
  })

  it("rechecks cancellations on warm busy reads, tentative dates and meetings, counting rows on DB failure", async () => {
    const rows = ["busy", "hold", "legacy", "outside"].map((id, i) => {
      const row = page({ start: "2026-07-" + (15 + i) }, i === 1 ? "仮押さえ" : "本予約")
      return { ...row, properties: { ...row.properties, gcal_event_id: { type: "rich_text", rich_text: [{ plain_text: id }] } } }
    })
    mocks.query.mockResolvedValue({ results: rows })
    mocks.cancelled.mockResolvedValue([])
    mocks.legacy.mockResolvedValue([])
    const range = { from: "2026-07-01", to: "2026-08-01" }
    expect(await getNotionWorkScheduleBusyIntervals(range)).toHaveLength(3)
    mocks.cancelled.mockResolvedValue([{ eventId: "busy" }, { eventId: "hold" }])
    mocks.legacy.mockResolvedValue([{ gcalEventId: "legacy" }])
    const remaining = await getNotionWorkScheduleBusyIntervals(range)
    expect(remaining).toHaveLength(1)
    expect(remaining[0].start).toBe("2026-07-17T15:00:00.000Z")
    expect(await getNotionWorkTentativeDateKeys(range)).toEqual([])
    expect(await getNotionMeetingBlocks(range)).toEqual({ busy: remaining, tentativeDateKeys: [] })
    mocks.cancelled.mockRejectedValue(new Error("offline"))
    expect(await getNotionWorkScheduleBusyIntervals(range)).toHaveLength(3)
    expect(await getNotionWorkTentativeDateKeys(range)).toEqual(["2026-07-16"])
  })

  it("busies timed rows and date-only non-仮押さえ rows, exposing 仮押さえ as tentative keys", async () => {
    await expect(
      getNotionWorkScheduleBusyIntervals({
        from: "2026-07-01T00:00:00.000+09:00",
        to: "2026-08-01T00:00:00.000+09:00",
      }),
    ).resolves.toEqual([
      {
        start: "2026-07-15T01:00:00.000Z",
        end: "2026-07-15T02:00:00.000Z",
        source: "notion_work",
      },
      {
        // 実施時間を持たない本予約は終日 NG
        start: "2026-07-17T15:00:00.000Z",
        end: "2026-07-18T15:00:00.000Z",
        source: "notion_work",
      },
    ])

    await expect(
      getNotionWorkTentativeDateKeys({
        from: "2026-07-01T00:00:00.000+09:00",
        to: "2026-08-01T00:00:00.000+09:00",
      }),
    ).resolves.toEqual(["2026-07-16", "2026-07-17"])
  })

  it("never lets a meeting row (named 【打ち合わせ】…) lock or soft-lock a day", async () => {
    mocks.query.mockResolvedValue({
      results: [
        page({ start: "2026-12-13T14:00:00.000+09:00", end: "2026-12-13T14:30:00.000+09:00" }, "本予約", "【打ち合わせ】TELESA / 西田"),
        page({ start: "2026-12-14T10:00:00.000+09:00", end: "2026-12-14T10:30:00.000+09:00" }, "仮押さえ", "【仮キープ】【打ち合わせ】案件（Zoom） / 山田"),
        page({ start: "2026-12-15", end: null }, "仮押さえ", "【打ち合わせ】終日で入れた打ち合わせ"),
      ],
      has_more: false,
      next_cursor: null,
    })
    const range = { from: "2026-12-01T00:00:00.000+09:00", to: "2027-01-01T00:00:00.000+09:00" }

    await expect(getNotionWorkScheduleBusyIntervals(range)).resolves.toEqual([])
    await expect(getNotionWorkTentativeDateKeys(range)).resolves.toEqual([])
  })

  it("keeps home prep (文脈 ホーム + 仕込み) as NG for work but leaves its day open for meetings", async () => {
    mocks.query.mockResolvedValue({
      results: [
        page({ start: "2026-12-15T10:00:00.000+09:00", end: "2026-12-15T20:00:00.000+09:00" }, "本予約", "アケチコ！仕込み1", ["ホーム"]),
        page({ start: "2026-12-16" }, "仮押さえ", "仕込み（自宅）", ["ホーム"]),
        page({ start: "2026-12-17T10:00:00.000+09:00", end: "2026-12-17T11:00:00.000+09:00" }, "スケジュール", "来訪", ["ホーム"]),
        page({ start: "2026-12-18T10:00:00.000+09:00", end: "2026-12-18T20:00:00.000+09:00" }, "本予約", "スタジオ仕込み"),
      ],
      has_more: false,
      next_cursor: null,
    })
    const range = { from: "2026-12-14T00:00:00.000+09:00", to: "2026-12-20T00:00:00.000+09:00" }

    await expect(getNotionWorkScheduleBusyIntervals(range)).resolves.toHaveLength(3)
    await expect(getNotionWorkTentativeDateKeys(range)).resolves.toEqual(["2026-12-16"])
    await expect(getNotionMeetingBlocks(range)).resolves.toEqual({
      busy: [
        { start: "2026-12-17T01:00:00.000Z", end: "2026-12-17T02:00:00.000Z", source: "notion_work" },
        { start: "2026-12-18T01:00:00.000Z", end: "2026-12-18T11:00:00.000Z", source: "notion_work" },
      ],
      tentativeDateKeys: [],
    })
  })

  it("shares concurrent and sequential windows without leaking out-of-range rows or failed reads", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-07-01T00:00Z"))
    try {
      const range = { from: "2026-07-01", to: "2026-08-01" }
      mocks.query.mockRejectedValueOnce(new Error("offline"))
      await expect(getNotionMeetingBlocks(range)).rejects.toThrow("offline")
      const [busy, holds] = await Promise.all([
        getNotionWorkScheduleBusyIntervals({ ...range, to: "2026-07-16" }),
        getNotionWorkTentativeDateKeys({ ...range, from: "2026-07-17" }),
      ])
      expect(busy.map(row => row.start)).toEqual(["2026-07-15T01:00:00.000Z"])
      expect(holds).toEqual(["2026-07-17"])
      expect((await getNotionMeetingBlocks(range)).busy).toHaveLength(2)
      expect(mocks.query).toHaveBeenCalledTimes(2)
      mocks.query.mockResolvedValue({ results: [] })
      expect(await getNotionWorkScheduleBusyIntervals({ ...range, useCache: false })).toEqual([])
      expect(await getNotionWorkTentativeDateKeys(range)).toEqual([])
      expect(mocks.query).toHaveBeenCalledTimes(3)
    } finally {
      now.mockRestore()
    }
  })

  it("matches a cold read after a historical extension, deletion and new long booking", async () => {
    const now = Date.parse("2026-07-01T00:00Z")
    const clock = vi.spyOn(Date, "now").mockReturnValue(now)
    const range = { from: "2026-07-01T00:00+09:00", to: "2026-08-01T00:00+09:00" }
    const long = page({ start: "2022-02-01", end: "2026-07-02" }, "")
    const removed = page({ start: "2026-07-05" }, "本予約")
    const extended = page({ start: "2021-01-01", end: "2021-02-01" }, "仮押さえ")
    const rows = [extended, long, removed]
    const edits = new Set<string>()
    mocks.query.mockImplementation(({ filter }) => {
      // Model the conservative case where Notion compares only the start.
      const [date, edit] = filter.and?.[1].or ?? []
      return { results: rows.filter(row => !date ||
        Date.parse(row.properties.実施予定日.date.start) >= Date.parse(date.date.on_or_after) ||
        (edits.has(row.id) && now >= Date.parse(edit.last_edited_time.on_or_after))) }
    })
    try {
      expect((await getNotionMeetingBlocks(range)).busy).toHaveLength(2)
      extended.properties.実施予定日.date.end = "2026-07-03"
      const added = page({ start: "2020-01-01", end: "2026-07-04" }, "スケジュール")
      rows.splice(2, 1, added)
      edits.add(extended.id)
      edits.add(added.id)
      clock.mockReturnValue(now + 120_000)
      const refreshed = await getNotionMeetingBlocks(range)
      expect(mocks.query.mock.calls[1][0].filter.and[1].or).toHaveLength(2)
      expect(refreshed.busy.map(b => b.start)).toEqual(["2022-01-31T15:00:00.000Z", "2019-12-31T15:00:00.000Z"])
      expect(refreshed.tentativeDateKeys).toEqual(["2026-07-01", "2026-07-02", "2026-07-03"])
      edits.clear()
      clock.mockReturnValue(now + 240_000)
      expect(await getNotionMeetingBlocks(range)).toEqual(refreshed)
      clearNotionWorkScheduleBusyCacheForTests()
      expect(await getNotionMeetingBlocks(range)).toEqual(refreshed)
    } finally {
      clock.mockRestore()
    }
  })

  it("bounds distinct cached ranges and reclaims expired entries while retaining live results", async () => {
    const now = Date.parse("2026-07-01T00:00:00.000Z")
    const clock = vi.spyOn(Date, "now").mockReturnValue(now)
    const range = (index: number) => ({
      from: new Date(Date.UTC(2030 + index, 6, 1)).toISOString(),
      to: new Date(Date.UTC(2030 + index, 7, 1)).toISOString(),
    })

    try {
      for (let index = 0; index < 33; index += 1) {
        await getNotionWorkScheduleBusyIntervals(range(index))
      }
      expect(mocks.query).toHaveBeenCalledTimes(33)
      await getNotionWorkScheduleBusyIntervals(range(32))
      expect(mocks.query).toHaveBeenCalledTimes(33)
      await getNotionWorkScheduleBusyIntervals(range(0))
      expect(mocks.query).toHaveBeenCalledTimes(34)

      clearNotionWorkScheduleBusyCacheForTests()
      mocks.query.mockClear()
      await getNotionWorkScheduleBusyIntervals(range(0))
      clock.mockReturnValue(now + 30_000)
      await getNotionWorkScheduleBusyIntervals(range(1))
      clock.mockReturnValue(now + 120_000)
      await getNotionWorkScheduleBusyIntervals(range(0))
      expect(mocks.query).toHaveBeenCalledTimes(3)

      clock.mockReturnValue(now + 150_000)
      for (let index = 2; index < 33; index += 1) {
        await getNotionWorkScheduleBusyIntervals(range(index))
      }
      const queryCount = mocks.query.mock.calls.length
      await getNotionWorkScheduleBusyIntervals(range(0))
      expect(mocks.query).toHaveBeenCalledTimes(queryCount)
      await getNotionWorkScheduleBusyIntervals(range(1))
      expect(mocks.query).toHaveBeenCalledTimes(queryCount + 1)
    } finally {
      clock.mockRestore()
    }
  })
})
