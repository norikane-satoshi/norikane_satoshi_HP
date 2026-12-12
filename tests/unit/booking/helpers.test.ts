import { afterEach, describe, expect, it, vi } from "vitest"

import { clearDraft, hasDraft, loadDraft, saveDraft } from "@/lib/booking/client/draft-storage"
import {
  createDefaultBookingFormData,
  formatDurationMinutes,
  getSlotDurationMinutes,
  getTotalDurationMinutes,
} from "@/lib/booking/domain/form-schema"
import { getHolidayName, isJapaneseHoliday } from "@/lib/booking/domain/holidays"

function storage() {
  const map = new Map<string, string>()
  return {
    getItem: vi.fn((key: string) => map.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      map.set(key, value)
    }),
    removeItem: vi.fn((key: string) => {
      map.delete(key)
    }),
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe("form, draft, and holiday helpers", () => {
  it("formats booking form defaults and durations", () => {
    expect(createDefaultBookingFormData("satoshi@example.com").sessionEmail).toBe("satoshi@example.com")
    expect(getSlotDurationMinutes({ start: "bad", end: "2026-06-10T01:00:00.000Z" })).toBe(0)
    expect(getTotalDurationMinutes([
      { start: "2026-06-10T01:00:00.000Z", end: "2026-06-10T02:30:00.000Z" },
      { start: "2026-06-10T03:00:00.000Z", end: "2026-06-10T03:30:00.000Z" },
    ])).toBe(120)
    expect(formatDurationMinutes(0)).toBe("0 時間")
    expect(formatDurationMinutes(30)).toBe("30 分")
    expect(formatDurationMinutes(120)).toBe("2 時間")
    expect(formatDurationMinutes(150)).toBe("2 時間 30 分")
  })

  it("saves, loads, expires, and clears booking drafts", () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-06-10T00:00:00.000Z"))
    const localStorage = storage()
    const sessionStorage = storage()
    vi.stubGlobal("window", { localStorage, sessionStorage })

    const formData = createDefaultBookingFormData("satoshi@example.com")
    saveDraft("user_1", {
      formData,
      selectedSlots: [],
      step: "calendar",
    })

    expect(loadDraft("user_1", "session")?.formData.sessionEmail).toBe("satoshi@example.com")
    expect(hasDraft("user_1")).toBe(true)

    vi.setSystemTime(new Date("2026-06-11T01:00:01.000Z"))
    expect(loadDraft("user_1", "local")).toBeNull()

    saveDraft("user_1", {
      formData,
      selectedSlots: [],
      step: "form",
    })
    clearDraft("user_1")
    expect(loadDraft("user_1")).toBeNull()
  })

  it("migrates legacy single-selectedSlot drafts into selectedSlots", () => {
    const localStorage = storage()
    const sessionStorage = storage()
    vi.stubGlobal("window", { localStorage, sessionStorage })

    const formData = createDefaultBookingFormData("legacy@example.com")
    const legacySlot = {
      startTime: "2026-06-10T09:00:00.000Z",
      endTime: "2026-06-10T10:00:00.000Z",
    }
    const legacyPayload = JSON.stringify({
      formData,
      selectedSlot: legacySlot,
      step: "form",
      savedAt: Date.now(),
    })
    sessionStorage.setItem("booking-draft-session", legacyPayload)

    const restored = loadDraft("legacy_user", "session")
    expect(restored?.selectedSlots).toEqual([legacySlot])
  })

  it("recognizes Japanese holidays", () => {
    expect(isJapaneseHoliday(new Date(2026, 0, 1))).toBe(true)
    expect(getHolidayName(new Date(2026, 0, 1))).toBe("元日")
    expect(isJapaneseHoliday(new Date(2026, 0, 2))).toBe(false)
    expect(getHolidayName(new Date(2026, 0, 2))).toBeNull()
  })
})
