// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { ChatbotMeetingCard } from "@/components/chatbot/widget/ChatbotMeetingCard"
import { WidgetShell } from "@/components/chatbot/widget/WidgetShell"

vi.mock("next-auth/react", () => ({ signIn: vi.fn() }))

// 2099-06-10 14:00-14:30 and 14:30-15:00 JST (a Wednesday)
const SLOT = { start: "2099-06-10T05:00:00.000Z", end: "2099-06-10T05:30:00.000Z" }
const NEXT_STEP = { start: "2099-06-10T05:30:00.000Z", end: "2099-06-10T06:00:00.000Z" }

function jsonResponse(body: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: vi.fn().mockResolvedValue(body) }
}

function mockFetch(bookingResponse = jsonResponse({ bookingGroupId: "group_meeting" })) {
  const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<unknown>>((url) => {
    if (url === "/api/booking/meeting-slots") return Promise.resolve(jsonResponse({ days: [{ date: "2099-06-10", slots: [SLOT, NEXT_STEP] }] }))
    if (url === "/api/chatbot/create-booking-from-chat") return Promise.resolve(bookingResponse)
    return Promise.resolve(jsonResponse({}))
  })
  vi.stubGlobal("fetch", fetchMock)
  return fetchMock
}

async function fillMeeting() {
  fireEvent.click(await screen.findByRole("button", { name: "14:00" }))
  fireEvent.click(screen.getByRole("radio", { name: "Zoom" }))
  fireEvent.change(screen.getByLabelText("案件名"), { target: { value: "MV カラー" } })
  fireEvent.change(screen.getByLabelText("氏名"), { target: { value: "山田" } })
  fireEvent.change(screen.getByLabelText("メール"), { target: { value: "client@example.com" } })
  fireEvent.click(screen.getByRole("checkbox"))
}

function bookingRequests(fetchMock: ReturnType<typeof mockFetch>) {
  return fetchMock.mock.calls.filter(([url]) => url === "/api/chatbot/create-booking-from-chat")
}

beforeEach(() => {
  const values = new Map<string, string>()
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: {
      get length() {
        return values.size
      },
      clear: () => values.clear(),
      getItem: (key: string) => values.get(key) ?? null,
      key: (index: number) => Array.from(values.keys())[index] ?? null,
      removeItem: (key: string) => values.delete(key),
      setItem: (key: string, value: string) => values.set(key, String(value)),
    } satisfies Storage,
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe("ChatbotMeetingCard", () => {
  it("sends the chosen 30 minutes and method as a meeting-only booking", async () => {
    const fetchMock = mockFetch()
    const onBooked = vi.fn()
    render(<ChatbotMeetingCard conversationId="conv_1" onBooked={onBooked} onClose={vi.fn()} />)

    await fillMeeting()
    fireEvent.click(screen.getByRole("button", { name: "2099/06/10(水) 14:00〜14:30 で申し込む" }))

    await waitFor(() => expect(onBooked).toHaveBeenCalledWith(expect.stringContaining("2099/06/10(水) 14:00〜14:30・Zoom")))
    const body = JSON.parse(String(bookingRequests(fetchMock)[0][1]?.body))
    expect(body).toMatchObject({
      conversationId: "conv_1",
      meetingMethod: "Zoom",
      selectedSlots: [SLOT],
      projectTitle: "MV カラー",
      contactEmail: "client@example.com",
      agreed: true,
    })
  })

  it("books a 1-hour meeting when 1時間 is chosen, keeping the chosen start time", async () => {
    const fetchMock = mockFetch()
    render(<ChatbotMeetingCard onBooked={vi.fn()} onClose={vi.fn()} />)

    await fillMeeting()
    fireEvent.click(screen.getByRole("button", { name: "1時間" }))
    expect(screen.queryByRole("button", { name: "14:30" })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "2099/06/10(水) 14:00〜15:00 で申し込む" }))

    await waitFor(() => expect(bookingRequests(fetchMock)).toHaveLength(1))
    const body = JSON.parse(String(bookingRequests(fetchMock)[0][1]?.body))
    expect(body.selectedSlots).toEqual([{ start: SLOT.start, end: NEXT_STEP.end }])
  })

  it("needs a phone number for a phone meeting", async () => {
    mockFetch()
    render(<ChatbotMeetingCard onBooked={vi.fn()} onClose={vi.fn()} />)

    await fillMeeting()
    fireEvent.click(screen.getByRole("radio", { name: "電話" }))

    expect(screen.getByText("電話での打ち合わせには電話番号が必要です")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: /で申し込む/ })).toBeDisabled()
  })

  it("asks for another time and reloads the free times when the slot was just taken", async () => {
    const fetchMock = mockFetch(jsonResponse({ error: "meeting_slot_unavailable" }, 409))
    render(<ChatbotMeetingCard onBooked={vi.fn()} onClose={vi.fn()} />)

    await fillMeeting()
    fireEvent.click(screen.getByRole("button", { name: /で申し込む/ }))

    expect(await screen.findByRole("alert")).toHaveTextContent("その時間は先に埋まりました")
    await waitFor(() => expect(fetchMock.mock.calls.filter(([url]) => url === "/api/booking/meeting-slots")).toHaveLength(2))
    expect(screen.getByRole("button", { name: "時間を選んでください" })).toBeDisabled()
  })
})

describe("WidgetShell meeting booking", () => {
  it("opens the meeting card from the chat, shows the receipt in place and keeps a copy in the conversation", async () => {
    mockFetch()
    render(<WidgetShell onMinimize={vi.fn()} />)

    fireEvent.click(screen.getByRole("button", { name: "打ち合わせだけ予約する" }))
    await fillMeeting()
    fireEvent.click(screen.getByRole("button", { name: /で申し込む/ }))

    expect(await screen.findByRole("heading", { name: "打ち合わせの申し込みを受け付けました" })).toBeInTheDocument()
    expect(screen.getByText("2099/06/10(水) 14:00〜14:30・Zoom")).toBeInTheDocument()
    expect(screen.getByText(/打ち合わせの申し込みを受け付けました（2099\/06\/10\(水\) 14:00〜14:30・Zoom）/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole("button", { name: "閉じる" }))
    expect(screen.queryByRole("heading", { name: "打ち合わせの申し込みを受け付けました" })).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "打ち合わせだけ予約する" })).toBeInTheDocument()
  })
})
