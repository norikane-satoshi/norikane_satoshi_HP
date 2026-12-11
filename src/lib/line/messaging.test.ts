import { afterEach, describe, expect, it, vi } from "vitest"

import { replyLineText, sendLineBookingReceipt } from "./messaging"

const ORIGINAL_ENV = { ...process.env }

afterEach(() => {
  process.env = { ...ORIGINAL_ENV }
  vi.unstubAllGlobals()
})

describe("sendLineBookingReceipt", () => {
  it("pushes the receipt to the LINE user", async () => {
    process.env.LINE_MESSAGING_CHANNEL_ACCESS_TOKEN = "test-token"
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)

    const result = await sendLineBookingReceipt({
      lineUserId: "Uline123",
      projectTitle: "Color grading",
      scheduleLabel: "2099年6月10日",
    })

    expect(result).toEqual({ ok: true })
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.line.me/v2/bot/message/push",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ Authorization: "Bearer test-token" }),
      }),
    )
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string)
    expect(body.to).toBe("Uline123")
    expect(body.messages[0].text).toContain("日程相談を受け付けました。")
    expect(body.messages[0].text).toContain("希望日: 2099年6月10日")
  })

  it("links the receipt to the booking history inside LINE", async () => {
    process.env.LINE_MESSAGING_CHANNEL_ACCESS_TOKEN = "test-token"
    process.env.NEXT_PUBLIC_LINE_LIFF_URL = "https://liff.line.me/123-abc"
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)

    await sendLineBookingReceipt({ lineUserId: "Uline123", projectTitle: "MV", scheduleLabel: "2099/06/10(水)" })

    const text = JSON.parse(fetchMock.mock.calls[0][1].body as string).messages[0].text
    expect(text.split("\n").slice(-2)).toEqual(["", "予約の確認・変更: https://liff.line.me/123-abc?to=history"])
  })

  it("words the receipt for a meeting-only booking", async () => {
    process.env.LINE_MESSAGING_CHANNEL_ACCESS_TOKEN = "test-token"
    delete process.env.NEXT_PUBLIC_LINE_LIFF_URL
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)

    await sendLineBookingReceipt({
      lineUserId: "Uline123",
      projectTitle: "YouTube番組",
      scheduleLabel: "2026/12/13(日) 14:00〜14:30",
      meetingMethod: "Google Meet",
    })

    const text = JSON.parse(fetchMock.mock.calls[0][1].body as string).messages[0].text
    expect(text).toBe([
      "打ち合わせの申し込みを受け付けました。",
      "",
      "案件名: YouTube番組",
      "日時: 2026/12/13(日) 14:00〜14:30",
      "方法: Google Meet",
      "",
      "内容を確認し、オーナーから接続方法をご連絡します。",
    ].join("\n"))
  })

  it("returns a non-throwing failure when the token is missing", async () => {
    delete process.env.LINE_MESSAGING_CHANNEL_ACCESS_TOKEN
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)

    const result = await sendLineBookingReceipt({
      lineUserId: "Uline123",
      projectTitle: "Color grading",
      scheduleLabel: "2099年6月10日",
    })

    expect(result).toEqual({ ok: false, error: "missing_line_access_token" })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("returns the LINE status on an API error", async () => {
    process.env.LINE_MESSAGING_CHANNEL_ACCESS_TOKEN = "test-token"
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("bad", { status: 400 })))

    await expect(sendLineBookingReceipt({ lineUserId: "U1", projectTitle: "", scheduleLabel: "" }))
      .resolves.toEqual({ ok: false, status: 400, error: "bad" })
  })
})

describe("replyLineText", () => {
  it("replies with the given reply token", async () => {
    process.env.LINE_MESSAGING_CHANNEL_ACCESS_TOKEN = "test-token"
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)

    await expect(replyLineText("reply-token", "hello")).resolves.toEqual({ ok: true })
    expect(fetchMock.mock.calls[0][0]).toBe("https://api.line.me/v2/bot/message/reply")
    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toEqual({
      replyToken: "reply-token",
      messages: [{ type: "text", text: "hello" }],
    })
  })
})
