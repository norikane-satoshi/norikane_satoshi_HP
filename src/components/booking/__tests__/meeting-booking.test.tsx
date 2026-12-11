// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest"
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { BookingConfirm } from "@/components/booking/booking-confirm"
import { BookingDone } from "@/components/booking/booking-done"
import { BookingFooter } from "@/components/booking/booking-footer"
import { BookingForm } from "@/components/booking/booking-form"
import { MeetingSlotPicker } from "@/components/booking/meeting-slot-picker"
import { createDefaultBookingFormData } from "@/lib/booking/domain/form-schema"

// 2099-06-10 14:00-14:30 JST
const SLOT = { start: "2099-06-10T05:00:00.000Z", end: "2099-06-10T05:30:00.000Z" }
const LATER_SLOT = { start: "2099-06-11T01:00:00.000Z", end: "2099-06-11T01:30:00.000Z" }
const DAYS = [
  { date: "2099-06-10", slots: [SLOT] },
  { date: "2099-06-11", slots: [LATER_SLOT] },
]

function mockSlotsResponse(response: Partial<Response> & { json?: () => Promise<unknown> }) {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ days: DAYS }), ...response }))
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe("MeetingSlotPicker", () => {
  it("shows the free days, then the times of the chosen day", async () => {
    mockSlotsResponse({})
    const onSelect = vi.fn()
    render(<MeetingSlotPicker selected={null} onSelect={onSelect} />)

    expect(await screen.findByRole("button", { name: "06/10(水)" })).toHaveAttribute("aria-pressed", "true")
    fireEvent.click(screen.getByRole("button", { name: "14:00" }))
    expect(onSelect).toHaveBeenCalledWith(SLOT)

    fireEvent.click(screen.getByRole("button", { name: "06/11(木)" }))
    expect(screen.getByRole("button", { name: "10:00" })).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "14:00" })).not.toBeInTheDocument()
  })

  it("says so when no time is free", async () => {
    mockSlotsResponse({ json: async () => ({ days: [] }) })
    render(<MeetingSlotPicker selected={null} onSelect={vi.fn()} />)

    expect(await screen.findByText(/空いている打ち合わせの時間がありません/)).toBeInTheDocument()
  })

  it("offers a retry when the slots cannot be read", async () => {
    mockSlotsResponse({ ok: false, status: 500 })
    render(<MeetingSlotPicker selected={null} onSelect={vi.fn()} />)

    expect(await screen.findByRole("button", { name: "もう一度読み込む" })).toBeInTheDocument()
  })
})

describe("meeting-only booking screens", () => {
  const meetingForm = { ...createDefaultBookingFormData("customer@example.com"), meetingMethod: "電話" as const }

  it("asks for the method and a phone number, and drops the work-only fields", () => {
    render(
      <BookingForm
        formData={meetingForm}
        selectedSlots={[SLOT]}
        onChange={vi.fn()}
        onValidityChange={vi.fn()}
        onReselectDate={vi.fn()}
      />,
    )

    expect(screen.getByRole("button", { name: /2099\/06\/10\(水\) 14:00〜14:30/ })).toBeInTheDocument()
    expect(screen.getByRole("radio", { name: "電話" })).toBeChecked()
    expect(screen.getByText("電話での打ち合わせには電話番号が必要です")).toBeInTheDocument()
    expect(screen.queryByText("納期")).not.toBeInTheDocument()
    expect(screen.queryByText("想定作業時間合計")).not.toBeInTheDocument()
  })

  it("confirms the meeting time and method instead of work dates", () => {
    render(<BookingConfirm formData={{ ...meetingForm, phone: "090-0000-0000" }} selectedSlots={[SLOT]} />)

    expect(screen.getByRole("heading", { name: "打ち合わせ内容の確認" })).toBeInTheDocument()
    expect(screen.getByText("方法")).toBeInTheDocument()
    expect(screen.getAllByText("2099/06/10(水) 14:00〜14:30")).toHaveLength(2)
    expect(screen.queryByText("納期(任意)")).not.toBeInTheDocument()
  })

  it("labels the send button as a meeting request", () => {
    render(<BookingFooter step="confirm" canGoNext meeting onBack={vi.fn()} onNext={vi.fn()} onReset={vi.fn()} />)

    expect(screen.getByRole("button", { name: "打ち合わせを申し込む" })).toBeInTheDocument()
  })

  it("tells the customer the meeting was received and how they will hear back", () => {
    const { container } = render(<BookingDone selectedSlots={[SLOT]} entryPoint="line_liff" meetingMethod="Zoom" />)

    expect(screen.getByRole("heading", { name: "打ち合わせの申し込みを受け付けました" })).toBeInTheDocument()
    expect(screen.getByText("公式LINEに受付のお知らせを送ります。内容を確認後、接続方法をご連絡します。")).toBeInTheDocument()
    expect(container.querySelector(".booking-done__slot")).toHaveTextContent("2099/06/10(水) 14:00〜14:30（Zoom）")
  })
})
