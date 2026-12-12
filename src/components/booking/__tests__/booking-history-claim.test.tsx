// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest"
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { BookingHistoryClaim } from "@/components/booking/booking-history-claim"

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function sendTo(address: string) {
  fireEvent.click(screen.getByText("チャットで申し込んだ予約が見当たらないとき"))
  fireEvent.change(screen.getByLabelText("メール"), { target: { value: address } })
  fireEvent.click(screen.getByRole("button", { name: "確認メールを送る" }))
}

describe("BookingHistoryClaim", () => {
  it("asks for the link with the address used in the chat, then says what happens next", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 })
    vi.stubGlobal("fetch", fetchMock)
    render(<BookingHistoryClaim />)

    sendTo("client@example.com")

    expect(await screen.findByRole("status")).toHaveTextContent("確認のメールを送りました")
    expect(fetchMock).toHaveBeenCalledWith("/api/booking/history/claim", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ email: "client@example.com" }),
    }))
  })

  it("keeps the form and explains a limit", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 429 }))
    render(<BookingHistoryClaim />)

    sendTo("client@example.com")

    expect(await screen.findByRole("alert")).toHaveTextContent("しばらく時間をおいて")
    expect(screen.getByRole("button", { name: "確認メールを送る" })).toBeEnabled()
  })
})
