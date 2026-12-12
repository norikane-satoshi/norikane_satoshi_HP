import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  insert: vi.fn(),
  patch: vi.fn(),
  delete: vi.fn(),
  getAccessToken: vi.fn(),
  getToken: vi.fn(),
  generateAuthUrl: vi.fn(),
  setCredentials: vi.fn(),
}))

vi.mock("googleapis", () => ({
  google: {
    auth: {
      OAuth2: vi.fn(function OAuth2() {
        return {
          credentials: {
            expiry_date: new Date("2026-06-10T00:00:00.000Z").getTime(),
            scope: "scope",
          },
          generateAuthUrl: mocks.generateAuthUrl,
          getAccessToken: mocks.getAccessToken,
          getToken: mocks.getToken,
          setCredentials: mocks.setCredentials,
        }
      }),
    },
    calendar: vi.fn(() => ({
      events: {
        delete: mocks.delete,
        insert: mocks.insert,
        list: mocks.list,
        patch: mocks.patch,
      },
    })),
  },
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    calendarToken: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
  },
}))

import {
  CalendarOAuthEnvMissingError,
  CalendarTokenRevokedError,
  exchangeCalendarCode,
  getCalendarAuthUrl,
  listBusyEventsWithBuffer,
  listMeetingCalendarBlocks,
  listTentativeHoldEvents,
  refreshCalendarAccessToken,
} from "@/lib/google-calendar/server"

function setOAuthEnv() {
  process.env.GOOGLE_CALENDAR_OAUTH_CLIENT_ID = "client_id"
  process.env.GOOGLE_CALENDAR_OAUTH_CLIENT_SECRET = "client_secret"
  process.env.GOOGLE_CALENDAR_REDIRECT_URI = "http://localhost/callback"
}

describe("google-calendar helpers", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setOAuthEnv()
  })

  it("builds the Google Calendar consent URL", () => {
    mocks.generateAuthUrl.mockReturnValue("https://accounts.google.com/o/oauth2/v2/auth")

    expect(getCalendarAuthUrl("state_token_value")).toBe("https://accounts.google.com/o/oauth2/v2/auth")
    expect(mocks.generateAuthUrl).toHaveBeenCalledWith(expect.objectContaining({
      access_type: "offline",
      prompt: "consent",
      state: "state_token_value",
      scope: expect.arrayContaining([
        "https://www.googleapis.com/auth/calendar.freebusy",
        "https://www.googleapis.com/auth/calendar.events",
      ]),
    }))
  })

  it("lists opaque events with parsed buffer hours and skips transparent or incomplete events", async () => {
    mocks.list
      .mockResolvedValueOnce({
        data: {
          nextPageToken: "page_2",
          items: [
            {
              transparency: "transparent",
              start: { dateTime: "2026-06-10T00:00:00.000Z" },
              end: { dateTime: "2026-06-10T01:00:00.000Z" },
              extendedProperties: { private: { bufferHours: "2" } },
            },
            {
              start: { dateTime: "2026-06-10T01:00:00.000Z" },
              end: { dateTime: "2026-06-10T02:00:00.000Z" },
              extendedProperties: { private: { bufferHours: "bad" } },
            },
            {
              start: {},
              end: { dateTime: "2026-06-10T03:00:00.000Z" },
            },
          ],
        },
      })
      .mockResolvedValueOnce({
        data: {
          items: [
            {
              start: { date: "2026-06-11" },
              end: { date: "2026-06-12" },
            },
            {
              // IB_仕事 のミラー。終日イベントは仮押さえか本予約かを GCal 側から判別できない
              // ので、Notion 経路に任せて busy からは落とす。
              start: { date: "2026-06-20" },
              end: { date: "2026-06-25" },
              extendedProperties: { private: { notion_page_id: "f891a8fa-9c60-4e02-b997-0711c1248401" } },
            },
            {
              // 時間指定のミラーは意味が一意なのでそのまま busy に載せる。
              start: { dateTime: "2026-06-21T01:00:00.000Z" },
              end: { dateTime: "2026-06-21T02:00:00.000Z" },
              extendedProperties: { private: { notion_page_id: "b56f93d2-80bc-4fe6-8365-a63b1f2ab732" } },
            },
            {
              // JST 0:00 → 0:00 の dateTime ミラーも実質終日なので Notion 経路に任せる。
              start: { dateTime: "2026-06-22T00:00:00+09:00" },
              end: { dateTime: "2026-06-23T00:00:00+09:00" },
              extendedProperties: { private: { notion_page_id: "3b413ee3-141a-8114-a4ec-c6223d41d186" } },
            },
          ],
        },
      })

    await expect(
      listBusyEventsWithBuffer(
        "calendar_1",
        "2026-06-01T00:00:00.000Z",
        "2026-06-30T00:00:00.000Z",
        "access_token",
      ),
    ).resolves.toEqual([
      {
        start: "2026-06-10T01:00:00.000Z",
        end: "2026-06-10T02:00:00.000Z",
        source: "google_calendar",
        bufferHours: null,
        bufferBeforeHours: null,
        bufferAfterHours: null,
        summary: null,
      },
      {
        // 終日イベントは JST 0:00 起点の ISO へ正規化する（UTC 解釈による 9 時間ずれ防止）
        start: "2026-06-10T15:00:00.000Z",
        end: "2026-06-11T15:00:00.000Z",
        source: "google_calendar",
        bufferHours: null,
        bufferBeforeHours: null,
        bufferAfterHours: null,
        summary: null,
      },
      {
        start: "2026-06-21T01:00:00.000Z",
        end: "2026-06-21T02:00:00.000Z",
        source: "google_calendar",
        bufferHours: null,
        bufferBeforeHours: null,
        bufferAfterHours: null,
        summary: null,
      },
    ])
    expect(mocks.list).toHaveBeenNthCalledWith(2, expect.objectContaining({ pageToken: "page_2" }))
  })

  it("propagates Google events.list failures", async () => {
    mocks.list.mockRejectedValue(new Error("events failed"))

    await expect(
      listBusyEventsWithBuffer(
        "calendar_1",
        "2026-06-01T00:00:00.000Z",
        "2026-06-30T00:00:00.000Z",
        "access_token",
      ),
    ).rejects.toThrow("events failed")
  })

  it("lists tentative hold events by private marker without exposing event details", async () => {
    mocks.list.mockResolvedValue({
      data: {
        items: [
          {
            summary: "Hidden project",
            transparency: "transparent",
            start: { date: "2026-07-10" },
            end: { date: "2026-07-11" },
            extendedProperties: { private: { source: "hp-booking", notion_task_type: "仮押さえ" } },
          },
          {
            start: { dateTime: "2026-07-12T10:00:00+09:00" },
            end: { dateTime: "2026-07-12T11:00:00+09:00" },
            extendedProperties: { private: { source: "hp-booking", notion_task_type: "本予約" } },
          },
          {
            start: { date: "2026-07-13" },
            end: { date: "2026-07-14" },
            extendedProperties: { private: { source: "manual", notion_task_type: "仮押さえ" } },
          },
          {
            start: {},
            end: { date: "2026-07-15" },
            extendedProperties: { private: { source: "hp-booking", notion_task_type: "仮押さえ" } },
          },
        ],
      },
    })

    await expect(
      listTentativeHoldEvents(
        "calendar_1",
        "2026-07-01T00:00:00.000Z",
        "2026-08-01T00:00:00.000Z",
        "access_token",
      ),
    ).resolves.toEqual([{ start: "2026-07-10", end: "2026-07-11" }])
    expect(mocks.list).toHaveBeenCalledWith(expect.objectContaining({
      privateExtendedProperty: ["source=hp-booking", "notion_task_type=仮押さえ"],
    }))
  })

  it("keeps meetings (【打ち合わせ】…) out of busy days and 仮キープ days, and lists them on their own", async () => {
    const hold = { private: { source: "hp-booking", notion_task_type: "仮押さえ" } }
    mocks.list.mockResolvedValue({
      data: {
        items: [
          {
            summary: "【仮キープ】【打ち合わせ】案件（Zoom） / 山田",
            start: { dateTime: "2026-12-14T10:00:00+09:00" },
            end: { dateTime: "2026-12-14T10:30:00+09:00" },
            extendedProperties: hold,
          },
          {
            summary: "【打ち合わせ】TELESA / 西田",
            start: { dateTime: "2026-12-13T14:00:00+09:00" },
            end: { dateTime: "2026-12-13T14:30:00+09:00" },
          },
          {
            summary: "【仮キープ】作業 / 鈴木",
            start: { dateTime: "2026-12-15T10:00:00+09:00" },
            end: { dateTime: "2026-12-15T18:00:00+09:00" },
            extendedProperties: hold,
          },
        ],
      },
    })
    const range = ["calendar_1", "2026-12-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z", "access_token"] as const

    const busy = await listBusyEventsWithBuffer(...range)
    expect(busy.map((slot) => slot.summary)).toEqual(["【仮キープ】作業 / 鈴木"])
    await expect(listTentativeHoldEvents(...range)).resolves.toEqual([])
    await expect(listMeetingCalendarBlocks(...range)).resolves.toEqual({
      busy: [{ start: "2026-12-15T10:00:00+09:00", end: "2026-12-15T18:00:00+09:00" }],
      meetings: [
        { start: "2026-12-14T10:00:00+09:00", end: "2026-12-14T10:30:00+09:00" },
        { start: "2026-12-13T14:00:00+09:00", end: "2026-12-13T14:30:00+09:00" },
      ],
    })
  })

  it("frees the time of a cancelled booking before the daily cleanup deletes its event", async () => {
    const cancelled = {
      private: {
        source: "hp-booking",
        notion_task_type: "仮押さえ",
        booking_group_id: "group_1",
        hp_booking_cancel_requested: "1",
        hp_booking_cancel_acknowledged: "1",
      },
    }
    mocks.list.mockResolvedValue({
      data: {
        items: [
          {
            summary: "【仮キープ】【打ち合わせ】案件（Google Meet） / 試験",
            transparency: "transparent",
            start: { dateTime: "2027-01-09T21:30:00+09:00" },
            end: { dateTime: "2027-01-09T22:00:00+09:00" },
            extendedProperties: cancelled,
          },
          {
            summary: "【仮キープ】作業 / 試験",
            transparency: "transparent",
            start: { date: "2027-01-12" },
            end: { date: "2027-01-13" },
            extendedProperties: cancelled,
          },
        ],
      },
    })
    const range = ["calendar_1", "2027-01-01T00:00:00.000Z", "2027-02-01T00:00:00.000Z", "access_token"] as const

    await expect(listMeetingCalendarBlocks(...range)).resolves.toEqual({ busy: [], meetings: [] })
    await expect(listTentativeHoldEvents(...range)).resolves.toEqual([])
    await expect(listBusyEventsWithBuffer(...range)).resolves.toEqual([])
  })

  it("skips cancelled opaque entries and JST all-day mirrors even in UTC", async () => {
    const times = { start: { dateTime: "2026-12-30T15:00:00Z" }, end: { dateTime: "2026-12-31T15:00:00Z" } }
    mocks.list.mockResolvedValue({ data: { items: [
      { ...times, extendedProperties: { private: { notion_page_id: "mirror" } } },
      { ...times, extendedProperties: { private: { hp_booking_cancel_requested: "1" } } },
    ] } })
    await expect(listBusyEventsWithBuffer("calendar_1", "2026-12-01T00:00:00Z", "2027-01-01T00:00:00Z", "token")).resolves.toEqual([])
  })

  it("leaves copies of IB_仕事 rows to the Notion reader when listing meeting blocks", async () => {
    mocks.list.mockResolvedValue({
      data: {
        items: [
          {
            summary: "仕込み（自宅）",
            start: { dateTime: "2026-12-16T10:00:00+09:00" },
            end: { dateTime: "2026-12-16T20:00:00+09:00" },
            extendedProperties: { private: { notion_page_id: "page_1" } },
          },
          {
            summary: "通院",
            start: { date: "2026-12-17" },
            end: { date: "2026-12-18" },
          },
          {
            summary: "メモ",
            transparency: "transparent",
            start: { date: "2026-12-18" },
            end: { date: "2026-12-19" },
          },
        ],
      },
    })

    await expect(
      listMeetingCalendarBlocks("calendar_1", "2026-12-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z", "access_token"),
    ).resolves.toEqual({
      busy: [{ start: "2026-12-16T15:00:00.000Z", end: "2026-12-17T15:00:00.000Z" }],
      meetings: [],
    })
  })

  it("maps missing oauth env and invalid_grant refresh errors", async () => {
    delete process.env.GOOGLE_CALENDAR_OAUTH_CLIENT_SECRET

    await expect(
      listBusyEventsWithBuffer(
        "calendar_1",
        "2026-06-01T00:00:00.000Z",
        "2026-06-30T00:00:00.000Z",
        "access_token",
      ),
    ).rejects.toBeInstanceOf(CalendarOAuthEnvMissingError)

    setOAuthEnv()
    mocks.getAccessToken.mockRejectedValue({ response: { data: { error: "invalid_grant" } } })

    await expect(refreshCalendarAccessToken("refresh_token")).rejects.toBeInstanceOf(CalendarTokenRevokedError)
  })

  it("requires access and refresh tokens during code exchange", async () => {
    mocks.getToken.mockResolvedValueOnce({ tokens: { access_token: "access_token" } })
    await expect(exchangeCalendarCode("code_1")).rejects.toThrow("refresh_token")

    mocks.getToken.mockResolvedValueOnce({
      tokens: {
        access_token: "access_token",
        refresh_token: "refresh_token",
        expiry_date: new Date("2026-06-10T00:00:00.000Z").getTime(),
      },
    })

    await expect(exchangeCalendarCode("code_2")).resolves.toMatchObject({
      accessToken: "access_token",
      refreshToken: "refresh_token",
    })
  })
})

it("classifies HP holds before the Notion mirror exists by JST duration", async () => {
  const extendedProperties = { private: { source: "hp-booking", notion_task_type: "仮押さえ" } }
  const start = { dateTime: "2026-12-31T15:00:00Z" }
  const end = { dateTime: "2027-01-01T15:00:00Z" }
  mocks.list.mockResolvedValue({ data: { items: [
    { start, end, summary: "all-day", extendedProperties },
    { start, end: { dateTime: "2026-12-31T16:00:00Z" }, transparency: "transparent", summary: "timed", extendedProperties },
  ] } })
  const range = ["calendar_1", start.dateTime, end.dateTime, "token"] as const
  expect((await listBusyEventsWithBuffer(...range)).map(slot => slot.summary)).toEqual(["timed"])
  expect(await listTentativeHoldEvents(...range)).toEqual([{ start: start.dateTime, end: end.dateTime }])
})
