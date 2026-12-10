import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  getNotionClient: vi.fn(),
}))

vi.mock("@/lib/notion/server/client", () => ({
  IB_WORK_DATA_SOURCE_ID: "ib_work",
  getNotionClient: mocks.getNotionClient,
}))

import {
  clearNotionWorkScheduleBusyCacheForTests,
  getNotionWorkScheduleBusyIntervals,
  getNotionWorkTentativeDateKeys,
} from "./notion-work-schedule-busy"

function page(date: { start: string; end?: string | null }, taskType: string, title = "仕事") {
  return {
    object: "page",
    id: `${date.start}-${taskType}-${title}`,
    properties: {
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

  it("bounds distinct cached ranges and reclaims expired entries while retaining live results", async () => {
    const now = Date.parse("2026-07-01T00:00:00.000Z")
    const clock = vi.spyOn(Date, "now").mockReturnValue(now)
    const range = (index: number) => ({
      from: "2026-07-01T00:00:00.000Z",
      to: new Date(Date.parse("2026-08-01T00:00:00.000Z") + index).toISOString(),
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
