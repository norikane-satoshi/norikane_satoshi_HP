import { bookingDetailsMemo } from "@/lib/chatbot/domain/booking-details"

import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  Resend: vi.fn(),
  send: vi.fn(),
}))

vi.mock("resend", () => ({
  Resend: mocks.Resend,
}))

describe("booking email sender", () => {
  it("builds the exact owner notification without sending it", async () => {
    const { buildChatbotBookingOwnerNotification, sendChatbotBookingOwnerNotification } = await import("@/lib/booking/server/email")
    const args = {
      bookingGroupId: "test-preview", projectTitle: "表示確認", contactName: "テスト",
      contactEmail: "test@example.com", selectedSlots: [], submittedAt: "2026-10-05T12:00:00Z",
      memo: bookingDetailsMemo("", [{ label: "尺", value: "18分" }]),
    }
    const preview = buildChatbotBookingOwnerNotification(args)
    expect(mocks.send).not.toHaveBeenCalled()
    expect(preview.text).toContain("尺: 18分")
    process.env.RESEND_API_KEY = "resend_key"
    mocks.send.mockResolvedValue({ data: { id: "preview-match" }, error: null })
    await sendChatbotBookingOwnerNotification(args)
    expect(mocks.send.mock.calls[0][0]).toMatchObject({
      subject: preview.subject, text: preview.text, html: preview.html,
    })
  })

  it.each([
    ["Web公開", "未確認", false, false],
    ["劇場", "不要", true, false],
    ["劇場", "必要", true, true],
    ["劇場", "未確認", true, true],
  ])("applies the same conditional DCP rows and date labels to both recipients: %s / %s", async (medium, required, showRequired, showCreator) => {
    process.env.RESEND_API_KEY = "resend_key"
    mocks.send.mockResolvedValue({ data: { id: "display" }, error: null })
    const { buildBookingConfirmedEmail, sendChatbotBookingOwnerNotification } = await import("@/lib/booking/server/email")
    const memo = bookingDetailsMemo("都合の悪い日: 10/20は不可、週末も相談", [
      { label: "最終媒体", value: medium }, { label: "DCP必要性", value: required },
      { label: "DCP作成担当", value: "他社" }, { label: "納品希望日", value: "2026-10-25" },
      { label: "素材が揃う日", value: "2026-10-18" },
    ])
    const dates = { selectedSlots: [], requestedDates: ["2026-10-19", "2026-10-21"] }
    const receipt = buildBookingConfirmedEmail({ ...dates, to: "test@example.com", projectTitle: "テスト", workScopes: [], memo })
    await sendChatbotBookingOwnerNotification({ ...dates, bookingGroupId: "test", projectTitle: "テスト", contactName: "テスト", contactEmail: "test@example.com", memo })
    const owner = mocks.send.mock.calls[0][0]
    for (const mail of [receipt, owner]) {
      for (const body of [mail.text, mail.html]) {
        expect(body.includes("DCP必要性:")).toBe(showRequired)
        expect(body.includes("DCP作成担当:")).toBe(showCreator)
        expect(body).toContain("希望日: 2026/10/19(月)、2026/10/21(水)")
        expect(body).toContain("納品希望日: 2026/10/25(日)")
        expect(body).toContain("素材が揃う日: 2026/10/18(日)")
        expect(body).toContain("都合の悪い日: 10/20は不可、週末も相談")
        expect(body).not.toMatch(/\d+日間/u)
      }
    }
    expect(receipt.subject).toContain("2026/10/19(月)、2026/10/21(水)")
    expect(receipt.subject).not.toMatch(/\d+日間/u)
  })

  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    delete process.env.RESEND_API_KEY
    delete process.env.RESEND_FROM_EMAIL
    mocks.Resend.mockImplementation(function Resend() {
      return {
        emails: { send: mocks.send },
      }
    })
  })

  it("skips sending when Resend is not configured", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const { sendBookingConfirmedEmail } = await import("@/lib/booking/server/email")

    await expect(sendBookingConfirmedEmail({
      to: "satoshi@example.com",
      projectTitle: "Project",
      start: "2026-06-10T01:00:00.000Z",
      end: "2026-06-10T02:00:00.000Z",
      workScopes: [],
      otherWorkDetail: "",
      estimatedDuration: "consult",
    })).resolves.toEqual({ skipped: true })

    expect(warn).toHaveBeenCalledWith("[email skipped] tag=tentative_hold to=satoshi@example.com")
    expect(mocks.Resend).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it("sends tentative hold customer mail with custom sender and escaped HTML", async () => {
    process.env.RESEND_API_KEY = "resend_key"
    process.env.RESEND_FROM_EMAIL = "booking@norikane.studio"
    mocks.send.mockResolvedValue({ data: { id: "email_1" }, error: null })
    const { sendBookingConfirmedEmail, getResendClient } = await import("@/lib/booking/server/email")

    await expect(sendBookingConfirmedEmail({
      to: "client@example.com",
      projectTitle: "<Project>",
      selectedSlots: [
        {
          start: new Date("2026-06-10T01:00:00.000Z"),
          end: new Date("2026-06-10T02:00:00.000Z"),
        },
      ],
      bookingGroupId: "group_1",
      workScopes: ["grading", "online"],
      otherWorkDetail: "detail & note",
      estimatedDuration: "consult",
    })).resolves.toEqual({ skipped: false, id: "email_1" })

    expect(getResendClient()).toBe(getResendClient())
    expect(mocks.Resend).toHaveBeenCalledTimes(1)
    expect(mocks.Resend).toHaveBeenCalledWith("resend_key")
    expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({
      from: "のりかね映像設計室 <booking@norikane.studio>",
      to: "client@example.com",
      subject: expect.stringContaining("【仮キープ受付】<Project>"),
      text: expect.stringContaining("grading / online\ndetail & note"),
      html: expect.stringContaining("&lt;Project&gt;"),
    }))
    const message = mocks.send.mock.calls[0][0]
    expect(message.text).toEqual(expect.stringContaining("仮キープ受付として内容をお預かりしました"))
    expect(message.text).toEqual(expect.stringContaining("後ほど則兼本人から直接ご連絡します"))
    expect(message.text).toEqual(expect.stringContaining("希望日:"))
    expect(message.text).toEqual(expect.stringContaining("予約番号: group_1"))
    expect(message.subject).not.toMatch(/予約確定|本予約として確定|確定しました/)
    expect(message.text).not.toMatch(/予約確定|本予約として確定|確定しました/)
  })

  it("marks zero selected dates as an unscheduled tentative consultation in customer mail", async () => {
    process.env.RESEND_API_KEY = "resend_key"
    mocks.send.mockResolvedValue({ data: { id: "email_zero_1" }, error: null })
    const { sendBookingConfirmedEmail } = await import("@/lib/booking/server/email")

    await sendBookingConfirmedEmail({
      to: "client@example.com",
      projectTitle: "Schedule later",
      selectedSlots: [],
      bookingGroupId: "group_zero",
      workScopes: [],
      otherWorkDetail: "",
      estimatedDuration: "consult",
    })

    const message = mocks.send.mock.calls[0][0]
    expect(message.subject).toContain("【ご相談受付】Schedule later")
    expect(message.subject).toContain("未定（日程は則兼と相談）")
    expect(message.text).toContain("希望日: 未定（日程は則兼と相談）")
    expect(message.text).toContain("日程は後ほど相談させてください")
    expect(message.text).toContain("後ほど則兼本人から直接ご連絡します")
    expect(message.subject).not.toMatch(/予約確定|本予約として確定|確定しました/)
    expect(message.text).not.toMatch(/予約確定|本予約として確定|確定しました/)
  })

  it("summarizes requested date arrays as consultation dates in customer mail", async () => {
    process.env.RESEND_API_KEY = "resend_key"
    mocks.send.mockResolvedValue({ data: { id: "email_date_array_1" }, error: null })
    const { sendBookingConfirmedEmail } = await import("@/lib/booking/server/email")

    await sendBookingConfirmedEmail({
      to: "client@example.com",
      projectTitle: "Date request",
      selectedSlots: [],
      requestedDates: ["2026-07-10", "2026-07-12", "2026-07-15"],
      bookingGroupId: "group_date_range",
      workScopes: [],
      otherWorkDetail: "",
      estimatedDuration: "consult",
    })

    const message = mocks.send.mock.calls[0][0]
    expect(message.subject).toContain("【仮キープ受付】Date request")
    expect(message.subject).not.toMatch(/\d+日間/u)
    expect(message.text).toContain("希望日:")
    expect(message.text).toContain("2026/07/10")
    expect(message.text).not.toContain("2026/07/11")
    expect(message.text).toContain("2026/07/12")
    expect(message.text).toContain("2026/07/15")
    expect(message.text).toContain("確定予約ではなく、希望日としてお預かりしています")
    expect(message.subject).not.toMatch(/予約確定|本予約として確定|確定しました/)
    expect(message.text).not.toMatch(/予約確定|本予約として確定|確定しました/)
  })

  it("summarizes single, ranged, and invalid requested date ranges", async () => {
    process.env.RESEND_API_KEY = "resend_key"
    mocks.send.mockResolvedValue({ data: { id: "email_date_range_1" }, error: null })
    const { sendBookingConfirmedEmail } = await import("@/lib/booking/server/email")
    const base = {
      to: "client@example.com",
      projectTitle: "Date range",
      selectedSlots: [],
      workScopes: [],
    }

    await sendBookingConfirmedEmail({
      ...base,
      requestedDateRange: { startDate: "2026-07-10", endDate: "2026-07-10" },
    })
    expect(mocks.send.mock.calls.at(-1)?.[0].text).toContain("希望日: 2026/07/10")

    await sendBookingConfirmedEmail({
      ...base,
      requestedDateRange: { startDate: "2026-07-10", endDate: "2026-07-12" },
    })
    expect(mocks.send.mock.calls.at(-1)?.[0].text).toContain("2026/07/10(金)〜2026/07/12(日)")
    expect(mocks.send.mock.calls.at(-1)?.[0].text).not.toMatch(/\d+日間/u)

    await sendBookingConfirmedEmail({
      ...base,
      requestedDateRange: { startDate: "invalid", endDate: "also-invalid" },
    })
    expect(mocks.send.mock.calls.at(-1)?.[0].text).toContain("invalid〜also-invalid")
  })

  it("summarizes multiple non-contiguous selected dates as tentative candidates in customer mail", async () => {
    process.env.RESEND_API_KEY = "resend_key"
    mocks.send.mockResolvedValue({ data: { id: "email_multi_1" }, error: null })
    const { sendBookingConfirmedEmail } = await import("@/lib/booking/server/email")

    await sendBookingConfirmedEmail({
      to: "client@example.com",
      projectTitle: "Multi dates",
      selectedSlots: [
        { start: "2026-06-10T01:00:00.000Z", end: "2026-06-10T02:00:00.000Z" },
        { start: "2026-06-17T03:00:00.000Z", end: "2026-06-17T04:00:00.000Z" },
        { start: "2026-06-25T05:00:00.000Z", end: "2026-06-25T06:00:00.000Z" },
      ],
      bookingGroupId: "group_multi",
      workScopes: [],
      otherWorkDetail: "memo",
      estimatedDuration: "consult",
    })

    const message = mocks.send.mock.calls[0][0]
    expect(message.subject).toContain("3件の仮キープ候補")
    expect(message.text).toContain("希望日:")
    expect(message.text).toContain("2026/06/10")
    expect(message.text).toContain("2026/06/17")
    expect(message.text).toContain("2026/06/25")
    expect(message.text).toContain("選択された日程は実施日ではなく、仮キープ候補としてお預かりしています。")
    expect(message.text).toContain("後ほど則兼本人から直接ご連絡します")
    expect(message.subject).not.toMatch(/予約確定|本予約として確定|確定しました/)
    expect(message.text).not.toMatch(/予約確定|本予約として確定|確定しました/)
  })

  it("sends chatbot booking owner notification to the default owner with selected slots", async () => {
    process.env.RESEND_API_KEY = "resend_key"
    process.env.RESEND_FROM_EMAIL = "booking@norikane.studio"
    mocks.send.mockResolvedValue({ data: { id: "email_owner_1" }, error: null })
    const { sendChatbotBookingOwnerNotification } = await import("@/lib/booking/server/email")

    await expect(sendChatbotBookingOwnerNotification({
      bookingGroupId: "group_1",
      projectTitle: "<Color grading>",
      contactName: "田中",
      contactEmail: "client@example.com",
      companyName: "Example Inc.",
      memo: "補足 & note",
      selectedSlots: [
        {
          start: "2026-06-10T01:00:00.000Z",
          end: "2026-06-10T02:00:00.000Z",
        },
        {
          start: "2026-06-12T01:00:00.000Z",
          end: "2026-06-12T02:00:00.000Z",
        },
      ],
      submittedAt: "2026-06-21T12:00:00.000Z",
    })).resolves.toEqual({ skipped: false, id: "email_owner_1" })

    expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({
      from: "のりかね映像設計室 <booking@norikane.studio>",
      to: "norikane.satoshi@gmail.com",
      replyTo: "client@example.com",
      subject: "【チャットボット予約通知】<Color grading>",
      text: expect.stringContaining("経由: HPチャットボット Booking Order"),
      html: expect.stringContaining("&lt;Color grading&gt;"),
    }))
    expect(mocks.send.mock.calls[0][0].text).toEqual(expect.stringContaining("予約番号: group_1"))
    expect(mocks.send.mock.calls[0][0].text).toEqual(expect.stringContaining("希望日: 2026/06/10"))
    expect(mocks.send.mock.calls[0][0].text).toEqual(expect.stringContaining("2026/06/12"))
  })

  it("sends related booking details in the same order as the review list and sync memo", async () => {
    process.env.RESEND_API_KEY = "resend_key"
    mocks.send.mockResolvedValue({ data: { id: "email_order" }, error: null })
    const { sendChatbotBookingOwnerNotification } = await import("@/lib/booking/server/email")
    await sendChatbotBookingOwnerNotification({
      bookingGroupId: "group_order", projectTitle: "短編", contactName: "テスト", contactEmail: "client@example.com", selectedSlots: [],
      memo: bookingDetailsMemo("都合の悪い日: 10月20日", [
        { label: "納品希望日の理由", value: "映画祭応募" }, { label: "素材が揃う日", value: "2026-10-18" },
        { label: "DCP作成担当", value: "他社" }, { label: "納品希望日", value: "2026-10-25" },
        { label: "DCP必要性", value: "必要" }, { label: "納品形式", value: "ProRes 422 HQ、Rec.709" }, { label: "最終媒体", value: "劇場" },
      ]),
    })
    const message = mocks.send.mock.calls[0][0]
    for (const body of [message.text, message.html]) {
      const labels = ["案件種別:", "作品構成:", "尺:", "最終媒体:", "納品形式:", "DCP必要性:", "DCP作成担当:", "納品希望日:", "納品希望日の理由:", "素材が揃う日:", "希望日:", "都合の悪い日:"]
      const positions = labels.map((label) => body.indexOf(body === message.html ? `<p>${label}` : `\n${label}`))
      expect(positions.every((position) => position >= 0)).toBe(true)
      expect(positions).toEqual([...positions].sort((a, b) => a - b))
    }
  })

  it("marks chatbot booking owner notification as unscheduled when no slots are selected", async () => {
    process.env.RESEND_API_KEY = "resend_key"
    process.env.CHATBOT_BOOKING_OWNER_EMAIL = "owner@example.com"
    mocks.send.mockResolvedValue({ data: { id: "email_owner_2" }, error: null })
    const { sendChatbotBookingOwnerNotification } = await import("@/lib/booking/server/email")

    await sendChatbotBookingOwnerNotification({
      bookingGroupId: "group_2",
      projectTitle: "Schedule later",
      contactName: "田中",
      contactEmail: "client@example.com",
      selectedSlots: [],
    })

    expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({
      to: "owner@example.com",
      text: expect.stringContaining("希望日: 未定（日程は則兼と相談）"),
    }))
    delete process.env.CHATBOT_BOOKING_OWNER_EMAIL
  })

  it("summarizes requested date arrays in owner notification", async () => {
    process.env.RESEND_API_KEY = "resend_key"
    process.env.CHATBOT_BOOKING_OWNER_EMAIL = "owner@example.com"
    mocks.send.mockResolvedValue({ data: { id: "email_owner_3" }, error: null })
    const { sendChatbotBookingOwnerNotification } = await import("@/lib/booking/server/email")

    await sendChatbotBookingOwnerNotification({
      bookingGroupId: "group_3",
      projectTitle: "Date range",
      contactName: "田中",
      contactEmail: "client@example.com",
      selectedSlots: [],
      requestedDates: ["2026-07-10", "2026-07-12", "2026-07-15"],
    })

    expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({
      to: "owner@example.com",
      text: expect.stringContaining("希望日: 2026/07/10"),
    }))
    expect(mocks.send.mock.calls[0][0].text).not.toContain("2026/07/11")
    expect(mocks.send.mock.calls[0][0].text).toContain("2026/07/12")
    expect(mocks.send.mock.calls[0][0].text).toContain("2026/07/15")
    delete process.env.CHATBOT_BOOKING_OWNER_EMAIL
  })

  it("gives customer and owner identical complete conditions without inferred schedule phases", async () => {
    process.env.RESEND_API_KEY = "resend_key"
    mocks.send.mockResolvedValue({ data: { id: "receipt" }, error: null })
    const { sendBookingConfirmedEmail, sendChatbotBookingOwnerNotification } = await import("@/lib/booking/server/email")
    const memo = bookingDetailsMemo("都合の悪い日: 10月20日\n補足: 確認用 <test>", [
      { label: "尺", value: "0時間18分" }, { label: "案件種別", value: "短編ドキュメンタリー" },
      { label: "最終媒体", value: "劇場" }, { label: "DCP必要性", value: "不要" },
      { label: "納品形式", value: "ProRes 422 HQ、Rec.709" },
      { label: "納品希望日", value: "2026-10-25" }, { label: "納品希望日の理由", value: "映画祭応募" },
    ])
    const schedule = { selectedSlots: [], requestedDates: ["2026-10-19", "2026-10-21"] }
    const customer = { to: "client@example.com", projectTitle: "確認用短編", bookingGroupId: "test_receipt", workScopes: [], memo, ...schedule }
    // A stale caller cannot reintroduce the retired estimate-based schedule.
    await sendBookingConfirmedEmail({ ...customer, ...{ scheduleLines: ["仕込み: 2026-10-18"] } })
    await sendChatbotBookingOwnerNotification({ ...schedule, bookingGroupId: "test_receipt", projectTitle: "確認用短編", contactName: "テスト", contactEmail: "client@example.com", memo, submittedAt: "2026-07-01T00:00:00.000Z", ...{ scheduleLines: ["仕込み: 2026-10-18"] } })
    const [receipt, owner] = mocks.send.mock.calls.map(([message]) => message)
    expect(receipt.replyTo).toBe("norikane.satoshi@gmail.com")
    const customerConditions = receipt.text.slice(receipt.text.indexOf("案件種別:"), receipt.text.indexOf("\n\nこのメールは"))
    const ownerConditions = owner.text.slice(owner.text.indexOf("案件種別:"), owner.text.indexOf("\n予約番号:"))
    expect(customerConditions).toBe(ownerConditions)
    expect(receipt.text).toContain("尺: 18分")
    expect(receipt.text).toContain("素材が揃う日: 未確認")
    expect(receipt.text).not.toContain("DCP作成担当")
    expect(receipt.text).toContain("作業場所/立ち会い: 未確認")
    expect(receipt.text).toContain("内容に誤りがあれば、このメールへの返信でお知らせください\n案件種別:")
    expect(receipt.text.indexOf("納品希望日:")).toBeLessThan(receipt.text.indexOf("納品希望日の理由:"))
    for (const mail of [receipt, owner]) {
      expect(mail.text).not.toMatch(/工程|仕込み|2026-10-18/)
      expect(mail.html).toContain("&lt;test&gt;")
      expect(mail.text).not.toContain("2026/10/20")
    }
  })

  it("shows every unanswered condition as unconfirmed without inventing a hold", async () => {
    const { buildBookingConfirmedEmail } = await import("@/lib/booking/server/email")
    const mail = buildBookingConfirmedEmail({ to: "client@example.com", projectTitle: "未定", selectedSlots: [], workScopes: [] })
    expect(mail.subject).toContain("【ご相談受付】")
    expect(mail.text).not.toContain("仮キープ受付")
    const { bookingDetailLabels, displayBookingDetails } = await import("@/lib/chatbot/domain/booking-details")
    const visible = displayBookingDetails(bookingDetailLabels.map((label) => ({ label, value: "未確認" })))
    for (const detail of visible.filter((detail) => detail.label !== "希望日")) expect(mail.text).toContain(`${detail.label}: 未確認`)
    expect(mail.text).toContain("希望日: 未定（日程は則兼と相談）")
    expect(mail.text).not.toContain("修正カット数:")
    expect(mail.text).not.toContain("DCP")
    expect(mail.text).toContain("都合の悪い日: 未確認")
  })

  it("raises Resend errors", async () => {
    process.env.RESEND_API_KEY = "resend_key"
    mocks.send.mockResolvedValue({ data: null, error: { message: "rate limited" } })
    const { sendBookingConfirmedEmail } = await import("@/lib/booking/server/email")

    await expect(sendBookingConfirmedEmail({
      to: "client@example.com",
      projectTitle: "Project",
      start: "2026-06-10T01:00:00.000Z",
      end: "2026-06-10T02:00:00.000Z",
      workScopes: ["grading"],
    })).rejects.toThrow("Resend send failed: rate limited")
  })

  it("sends booking time change mail", async () => {
    process.env.RESEND_API_KEY = "resend_key"
    mocks.send.mockResolvedValue({ data: { id: "email_changed_1" }, error: null })
    const { sendBookingTimeChangedEmail } = await import("@/lib/booking/server/email")

    await expect(sendBookingTimeChangedEmail({
      to: "client@example.com",
      projectTitle: "Project",
      oldStart: "2026-07-10T01:00:00.000Z",
      oldEnd: "2026-07-10T02:00:00.000Z",
      newStart: "2026-07-10T03:00:00.000Z",
      newEnd: "2026-07-10T04:00:00.000Z",
    })).resolves.toEqual({ skipped: false, id: "email_changed_1" })
    expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({
      subject: "【予約時間変更】Project のご予約時間を変更しました",
      text: expect.stringContaining("変更前:"),
    }))
    expect(mocks.send.mock.calls[0][0].text).toContain("変更後:")
  })
})

describe("meeting request email", () => {
  it("states the meeting time and method, and that the connection details follow", async () => {
    const { buildMeetingRequestEmail } = await import("@/lib/booking/server/email")
    const mail = buildMeetingRequestEmail({
      to: "client@example.com",
      projectTitle: "YouTube番組",
      scheduleLabel: "2026/12/13(日) 14:00〜14:30",
      meetingMethod: "Google Meet",
      bookingGroupId: "group_1",
      memo: "継続案件の相談",
    })

    expect(mail.subject).toBe("【打ち合わせ受付】YouTube番組（2026/12/13(日) 14:00〜14:30）")
    expect(mail.text).toContain("則兼本人から接続方法をご連絡します")
    expect(mail.text).toContain("日時: 2026/12/13(日) 14:00〜14:30")
    expect(mail.text).toContain("方法: Google Meet")
    expect(mail.text).toContain("補足: 継続案件の相談")
    expect(mail.text).not.toContain("仮キープ")
  })
})
