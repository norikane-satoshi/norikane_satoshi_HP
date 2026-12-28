// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest"
import { cleanup, render, screen, within } from "@testing-library/react"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"

import HomePage from "@/app/(ja)/page"
import {
  DAVINCI_RESOLVE_TRAINER_TEXT,
  DAVINCI_RESOLVE_TRAINING_URL,
} from "@/lib/hp/davinci-trainer"
import { hpPublicContent } from "@/lib/hp/public-content"
import { listPublishedNotes } from "@/lib/notion/server/fetch-note"

vi.mock("@/components/hp/featured-works", () => ({
  FeaturedWorks: () => <div data-testid="featured-works" />,
}))

vi.mock("@/components/hp/hero-section", () => ({
  HeroSection: () => <section data-testid="hero-section" />,
}))

vi.mock("@/lib/notion/server/fetch-note", () => ({
  listPublishedNotes: vi.fn(async () => [
    {
      id: "note-correction",
      slug: "correction",
      title: "カラーコレクションとカラーグレーディングの違い",
      createdTime: "2026-01-01T00:00:00.000Z",
      lastEditedTime: "2026-01-01T00:00:00.000Z",
    },
  ]),
}))

describe("HomePage", () => {
  // 開催前の登壇はノート欄に出るので、すべての登壇が開催済みになる日に固定する。
  beforeAll(() => {
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(new Date("2027-02-01T00:00:00+09:00"))
  })

  afterAll(() => {
    vi.useRealTimers()
  })

  afterEach(() => {
    cleanup()
  })

  it("announces an upcoming talk in Notes and keeps it out of Talks & Press until it is held", async () => {
    vi.setSystemTime(new Date("2027-01-29T23:59:00+09:00"))
    try {
      const { container } = render(await HomePage())
      const href = "https://www.dsp.co.jp/event/270129_davinci_resolve"
      const card = container.querySelector(`[data-hp-note-card][href="${href}"]`)

      expect(container.querySelector("[data-hp-note-card]")).toBe(card)
      expect(card?.querySelector("img")).toBeInTheDocument()
      expect(card).toHaveTextContent("セミナー")
      expect(card?.querySelector("time")).toHaveAttribute("datetime", "2027-01-29")
      expect(container.querySelector(`[data-press-item] a[href="${href}"]`)).not.toBeInTheDocument()
    } finally {
      vi.setSystemTime(new Date("2027-02-01T00:00:00+09:00"))
    }
  })

  it("renders the noir page with sections in works, notes, profile order", async () => {
    const { container } = render(await HomePage())

    expect(
      Array.from(container.querySelectorAll("section[id]"), (section) => section.id),
    ).toEqual(["works", "philosophy", "profile"])
    expect(screen.getByTestId("featured-works")).toBeInTheDocument()
    expect(screen.getByRole("heading", { level: 2, name: "Notes" })).toBeInTheDocument()
    expect(screen.getByRole("heading", { level: 2, name: "Profile" })).toBeInTheDocument()
    expect(screen.queryByRole("heading", { level: 2, name: "Talks & Press" })).not.toBeInTheDocument()
    expect(container.querySelector("#schedule")).not.toBeInTheDocument()
  })

  it("shows note cards with thumbnails, opening external articles in the same tab", async () => {
    const { container } = render(await HomePage())

    const cards = container.querySelectorAll("[data-hp-note-card]")
    expect(cards).toHaveLength(2)
    for (const card of cards) {
      expect(card).toHaveClass("hp-note-card")
      expect(card.querySelector("img")).toBeInTheDocument()
      expect(card).not.toHaveAttribute("target")
    }
  })

  it("renders publication dates for all configured cards and omits dates for other notes", async () => {
    const base = {
      createdTime: "2026-04-14T15:28:13.060Z",
      lastEditedTime: "2026-11-22T00:00:00.000Z",
    }
    vi.mocked(listPublishedNotes).mockResolvedValueOnce([
      { ...base, id: "correction", slug: "correction", title: "Correction" },
      { ...base, id: "ai", slug: "ai-thoughts", title: "AI thoughts" },
      { ...base, id: "undated", slug: "undated", title: "Undated note" },
    ])
    const { container } = render(await HomePage())

    for (const [href, date] of [
      ["/notes/correction", "2026-04-23"],
      ["/notes/ai-thoughts", "2026-11-22"],
      ["https://jp.pronews.com/review/202608150955772789.html", "2026-08-15"],
    ]) {
      const card = container.querySelector(`[data-hp-note-card][href="${href}"]`)
      const time = card?.querySelector("time")
      expect(time).toHaveAttribute("datetime", date)
      expect(time).toHaveTextContent(date.replaceAll("-", "."))
      expect(time?.parentElement).toHaveClass("hp-eyebrow")
    }
    const undated = container.querySelector('[data-hp-note-card][href="/notes/undated"]')
    expect(undated).toHaveTextContent("Undated note")
    expect(undated).toHaveTextContent("ノート 2")
    expect(undated?.querySelector("time")).toBeNull()
  })

  it("keeps the home page available when the external notes query fails", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined)
    vi.mocked(listPublishedNotes).mockRejectedValueOnce(
      Object.assign(new TypeError("fetch failed"), {
        cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }),
      }),
    )

    render(await HomePage())

    expect(screen.getByTestId("hero-section")).toBeInTheDocument()
    expect(screen.getByRole("heading", { level: 2, name: "Profile" })).toBeInTheDocument()
    expect(consoleError).toHaveBeenCalledWith("[HP_HOME_NOTES_FETCH_FAILED]", {
      event: "hp_home_notes_fetch_failed",
      errorName: "TypeError",
      causeName: "Error",
      causeCode: "ECONNRESET",
    })
    consoleError.mockRestore()
  })

  it("lists every career entry and the profile links", async () => {
    render(await HomePage())

    const profile = document.getElementById("profile") as HTMLElement
    for (const item of hpPublicContent.profile.timeline) {
      expect(within(profile).getByRole("heading", { name: item.event })).toBeInTheDocument()
      expect(within(profile).getByText(item.detail)).toBeInTheDocument()
    }
    expect(within(profile).getByText(hpPublicContent.profile.title)).toBeInTheDocument()
    expect(within(profile).getByText(hpPublicContent.profile.affiliation)).toBeInTheDocument()
    for (const tool of hpPublicContent.profile.tools) {
      expect(within(profile).getByText(tool)).toBeInTheDocument()
    }
    for (const { label, href } of hpPublicContent.profile.socialLinks) {
      const badge = within(profile).getByRole("link", { name: label })
      expect(badge).toHaveAttribute("href", href)
      expect(badge).toHaveClass("hp-icon-badge")
      expect(badge.querySelector("svg")).toBeInTheDocument()
    }
    const pressBadge = within(profile).getByRole("button", { name: "登壇・掲載" })
    expect(pressBadge).toHaveAttribute("aria-haspopup", "dialog")
    expect(pressBadge).toHaveClass("hp-icon-badge")
    expect(
      within(profile).getByRole("button", { name: "生い立ちを読む" }),
    ).toBeInTheDocument()
  })

  it("renders the DaVinci Resolve certified trainer intro text as a direct official link", async () => {
    const { container } = render(await HomePage())

    const intro = container.querySelector(".hp-intro-text") as HTMLElement
    expect(intro).toHaveTextContent(hpPublicContent.intro)

    const officialLink = within(intro).getByRole("link", { name: DAVINCI_RESOLVE_TRAINER_TEXT })
    expect(officialLink).toHaveAttribute(
      "href",
      "https://www.blackmagicdesign.com/jp/products/davinciresolve/training#partners",
    )
    expect(new URL(DAVINCI_RESOLVE_TRAINING_URL).search).toBe("")
    expect(officialLink).toHaveAttribute("target", "_blank")
    expect(officialLink).toHaveAttribute("rel", "noopener noreferrer")
  })
})
