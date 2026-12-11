import { describe, expect, it } from "vitest"

import {
  buildMeetingDays,
  formatMeetingSlot,
  isHomePrepWork,
  isMeetingTitle,
  isOfferedMeetingSlot,
  meetingSlotsOfLength,
} from "@/lib/booking/domain/meeting"

const NOW = new Date("2026-12-11T10:00:00+09:00")
const at = (dateKey: string, time: string) => new Date(`${dateKey}T${time}:00+09:00`).toISOString()

describe("isHomePrepWork", () => {
  it.each([
    ["アケチコ！仕込み1", ["ホーム"], true],
    ["G仕込み", ["ホーム", "集中（Flow）"], true],
    ["G仕込み（TOHOスタジオ）", [], false],
    ["カラーグレーディング", ["ホーム"], false],
  ])("%s %j -> %s", (title, contexts, expected) => {
    expect(isHomePrepWork(title, contexts)).toBe(expected)
  })
})

describe("isMeetingTitle", () => {
  it.each([
    ["【打ち合わせ】TELESA / 西田", true],
    ["【仮キープ】【打ち合わせ】TELESA（Google Meet） / 西田", true],
    ["  【打ち合わせ】先頭の空白", true],
    ["【仮キープ】TELESA / 西田", false],
    ["TELESA 打合せ", false],
    ["", false],
    [null, false],
  ])("%s -> %s", (title, expected) => {
    expect(isMeetingTitle(title)).toBe(expected)
  })
})

describe("buildMeetingDays", () => {
  const base = { from: "2026-12-11", to: "2026-12-14", now: NOW, busy: [], tentativeDateKeys: [], meetings: [] }

  it("offers 30-minute slots from 10:00 to 22:00, starting tomorrow", () => {
    const days = buildMeetingDays(base)

    expect(days.map((day) => day.date)).toEqual(["2026-12-12", "2026-12-13", "2026-12-14"])
    expect(days[0].slots).toHaveLength(24)
    expect(days[0].slots[0]).toEqual({ start: at("2026-12-12", "10:00"), end: at("2026-12-12", "10:30") })
    expect(days[0].slots.at(-1)).toEqual({ start: at("2026-12-12", "21:30"), end: at("2026-12-12", "22:00") })
  })

  it("skips days that have any work, timed or all-day, and 仮キープ days", () => {
    const days = buildMeetingDays({
      ...base,
      busy: [
        { start: at("2026-12-12", "09:00"), end: at("2026-12-12", "10:00") },
        { start: at("2026-12-13", "00:00"), end: at("2026-12-14", "00:00") },
      ],
      tentativeDateKeys: ["2026-12-14"],
    })

    expect(days).toEqual([])
  })

  it("leaves a day open around an existing meeting and removes only the overlapping slots", () => {
    const days = buildMeetingDays({
      ...base,
      to: "2026-12-12",
      meetings: [{ start: at("2026-12-12", "14:00"), end: at("2026-12-12", "15:00") }],
    })

    const starts = days[0].slots.map((slot) => slot.start)
    expect(starts).toHaveLength(22)
    expect(starts).not.toContain(at("2026-12-12", "14:00"))
    expect(starts).not.toContain(at("2026-12-12", "14:30"))
    expect(starts).toContain(at("2026-12-12", "13:30"))
    expect(starts).toContain(at("2026-12-12", "15:00"))
  })

  it("accepts only a slot it offered", () => {
    const days = buildMeetingDays({ ...base, to: "2026-12-12" })

    expect(isOfferedMeetingSlot(days, { start: at("2026-12-12", "14:00"), end: at("2026-12-12", "14:30") })).toBe(true)
    expect(isOfferedMeetingSlot(days, { start: at("2026-12-12", "14:15"), end: at("2026-12-12", "14:45") })).toBe(false)
    expect(isOfferedMeetingSlot(days, { start: at("2026-12-11", "14:00"), end: at("2026-12-11", "14:30") })).toBe(false)
  })

  it("offers a 1-hour meeting only where two 30-minute steps in a row are free", () => {
    const days = buildMeetingDays({
      ...base,
      to: "2026-12-12",
      meetings: [{ start: at("2026-12-12", "14:00"), end: at("2026-12-12", "14:30") }],
    })
    const hourStarts = meetingSlotsOfLength(days[0].slots, 60).map((slot) => slot.start)

    expect(hourStarts).toContain(at("2026-12-12", "12:30"))
    expect(hourStarts).not.toContain(at("2026-12-12", "13:30"))
    expect(hourStarts).toContain(at("2026-12-12", "14:30"))
    expect(hourStarts).toContain(at("2026-12-12", "21:00"))
    expect(hourStarts).not.toContain(at("2026-12-12", "21:30"))
    expect(isOfferedMeetingSlot(days, { start: at("2026-12-12", "12:30"), end: at("2026-12-12", "13:30") })).toBe(true)
    expect(isOfferedMeetingSlot(days, { start: at("2026-12-12", "13:30"), end: at("2026-12-12", "14:30") })).toBe(false)
    expect(isOfferedMeetingSlot(days, { start: at("2026-12-12", "15:00"), end: at("2026-12-12", "16:30") })).toBe(false)
  })
})

describe("formatMeetingSlot", () => {
  it("shows the JST date and time range", () => {
    expect(formatMeetingSlot({ start: at("2026-12-13", "14:00"), end: at("2026-12-13", "14:30") })).toBe("2026/12/13(日) 14:00〜14:30")
  })
})
