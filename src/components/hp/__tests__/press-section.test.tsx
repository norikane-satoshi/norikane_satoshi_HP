// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest"
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import { afterEach, describe, expect, it } from "vitest"
import { PRESS_CATEGORIES, getJstDateKey, getPressCategories, getUpcomingTalks } from "@/components/hp/press-data"
import { HP_MODAL_OVERLAY_Z_INDEX } from "@/components/hp/modal-layer"
import { PressDialog } from "@/components/hp/press-section"

function getLinkText(label: string, href: string) {
  if (!/^https?:\/\//.test(label)) return label
  const host = new URL(href).hostname.replace(/^www\./, "")
  return host === "web.archive.org" ? "web.archive.org（保存版）" : host
}

/** すべての登壇が開催済みになる日。 */
const TODAY = "2027-02-01"

function openDialog() {
  render(<PressDialog today={TODAY} />)
  fireEvent.click(screen.getByRole("button", { name: "登壇・掲載" }))
  return screen.getByRole("dialog", { name: "登壇・メディア掲載 / 実績" })
}

describe("PressDialog", () => {
  afterEach(() => {
    cleanup()
  })

  it("keeps the list closed until the profile button opens it in a noir modal", () => {
    render(<PressDialog today={TODAY} />)
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()

    const trigger = screen.getByRole("button", { name: "登壇・掲載" })
    expect(trigger).toHaveAttribute("aria-haspopup", "dialog")
    fireEvent.click(trigger)

    const dialog = screen.getByRole("dialog", { name: "登壇・メディア掲載 / 実績" })
    expect(trigger).toHaveAttribute("aria-expanded", "true")
    expect(dialog.parentElement).toHaveStyle({ zIndex: String(HP_MODAL_OVERLAY_Z_INDEX) })
  })

  it("keeps the closed list in the page as hidden markup, and only once when open", () => {
    const { container } = render(<PressDialog today={TODAY} />)
    const items = PRESS_CATEGORIES.flatMap((category) => category.items)
    for (const item of items) {
      expect(within(container).getByText(item.title)).not.toBeVisible()
      expect(within(container).getByText(item.description)).not.toBeVisible()
    }

    fireEvent.click(screen.getByRole("button", { name: "登壇・掲載" }))
    expect(document.querySelectorAll("[data-press-item]")).toHaveLength(items.length)
  })

  it("closes with Escape and backdrop click", () => {
    const dialog = openDialog()
    fireEvent.keyDown(document, { key: "Escape" })
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole("button", { name: "登壇・掲載" }))
    fireEvent.mouseDown(screen.getByRole("dialog").parentElement!)
    expect(dialog).not.toBeInTheDocument()
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  })

  it("opens from the #press hash used by the navigation", () => {
    window.location.hash = "#press"
    render(<PressDialog today={TODAY} />)
    expect(screen.getByRole("dialog", { name: "登壇・メディア掲載 / 実績" })).toBeInTheDocument()
    cleanup()
    expect(window.location.hash).toBe("")
  })

  it("lists the three SSOT categories and every press item", () => {
    const dialog = openDialog()

    expect(PRESS_CATEGORIES.map((category) => category.title)).toEqual([
      "登壇・セミナー",
      "メディア掲載・事例紹介",
      "紹介動画制作",
    ])
    expect(PRESS_CATEGORIES.flatMap((category) => category.items)).toHaveLength(13)

    for (const category of PRESS_CATEGORIES) {
      const section = within(dialog).getByRole("region", { name: category.title })
      for (const item of category.items) {
        expect(within(section).getByRole("heading", { name: item.title })).toBeInTheDocument()
        expect(within(section).getByText(item.description)).toBeInTheDocument()
      }
    }
  })

  it("orders items in each category from newest to oldest", () => {
    const dialog = openDialog()

    const seminar = within(dialog).getByRole("region", { name: "登壇・セミナー" })
    const periods = within(seminar)
      .getAllByRole("listitem")
      .map((item) => item.querySelector("p")?.textContent)

    expect(periods).toEqual(["2027年1月", "2026年11月", "2026年10月", "2025年5月", "2024年11月", "2024年11月", "2024年9月"])
  })

  it("keeps an upcoming talk out of the list until the day after it, in JST", () => {
    const seminarTitle = (today: string) =>
      getPressCategories(today)
        .flatMap((category) => category.items)
        .some((item) => item.title.startsWith("カラーグレーディングはAIにどこまで任せられる？"))

    expect(seminarTitle("2027-01-29")).toBe(false)
    expect(getUpcomingTalks("2027-01-29").map((item) => item.upcoming.date)).toEqual(["2027-01-29"])
    expect(seminarTitle("2027-01-30")).toBe(true)
    expect(getUpcomingTalks("2027-01-30")).toEqual([])

    render(<PressDialog today="2027-01-29" />)
    fireEvent.click(screen.getByRole("button", { name: "登壇・掲載" }))
    expect(document.querySelectorAll("[data-press-item]")).toHaveLength(12)
  })

  it("switches the JST date at midnight in Tokyo", () => {
    expect(getJstDateKey(new Date("2027-01-29T14:59:59Z"))).toBe("2027-01-29")
    expect(getJstDateKey(new Date("2027-01-29T15:00:00Z"))).toBe("2027-01-30")
  })

  it("keeps the Jukkakukan media item as one item with the two specified links", () => {
    const mediaItems =
      PRESS_CATEGORIES.find((category) => category.title === "メディア掲載・事例紹介")?.items ?? []
    const jukkakukan = mediaItems.find((item) => item.title.includes("十角館の殺人"))

    expect(jukkakukan).toEqual(
      expect.objectContaining({
        period: "2024年",
        links: [
          {
            label: "VIDEO SALON 記事",
            href: "https://videosalon.jp/report/jukkakukannosatsujin/",
          },
          {
            label: "Imagica EMS 事例紹介",
            href: "https://www.imagica-ems.co.jp/case-study/jukkakukannosatsujin_20240515/",
          },
        ],
      }),
    )
  })

  it("keeps the updated SSOT copy for trainer and Jukkakukan items", () => {
    const seminarItems =
      PRESS_CATEGORIES.find((category) => category.title === "登壇・セミナー")?.items ?? []
    const trainer = seminarItems.find((item) => item.title.includes("トレーニング講師"))
    const mediaItems =
      PRESS_CATEGORIES.find((category) => category.title === "メディア掲載・事例紹介")?.items ?? []
    const jukkakukan = mediaItems.find((item) => item.title.includes("十角館の殺人"))

    expect(trainer?.description).not.toContain("満席")
    expect(jukkakukan?.description).toContain("カラリストとして撮影現場")
    expect(jukkakukan?.description).not.toContain("DIカラリスト")
  })

  it("opens every external link in a new isolated tab and shows URL labels as the domain", () => {
    const dialog = openDialog()

    for (const category of PRESS_CATEGORIES) {
      for (const item of category.items) {
        for (const link of item.links) {
          const text = getLinkText(link.label, link.href)
          const anchor = within(dialog).getByRole("link", {
            name: `${item.title} ${text}を新しいタブで開く`,
          })

          expect(anchor).toHaveAttribute("href", link.href)
          expect(anchor).toHaveAttribute("target", "_blank")
          expect(anchor).toHaveAttribute("rel", "noopener noreferrer")
          expect(anchor).toHaveTextContent(text)
        }
      }
    }
  })
})
