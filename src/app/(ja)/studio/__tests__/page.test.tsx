// @vitest-environment jsdom

import { existsSync } from "node:fs"
import "@testing-library/jest-dom/vitest"
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import { afterEach, describe, expect, it } from "vitest"
import StudioPage from "@/app/(ja)/studio/page"

const PHOTO_FILES = ["room", "room-window", "sofa", "desk", "client-view", "coffee"]

describe("StudioPage", () => {
  afterEach(() => {
    cleanup()
  })

  it("introduces the monitors, coffee and smoking with both rows open", () => {
    const { container } = render(<StudioPage />)

    expect(screen.getByRole("heading", { level: 1, name: "Studio" })).toBeInTheDocument()
    const rows = Array.from(container.querySelectorAll("details"))
    expect(rows.map((row) => [row.querySelector("h2")?.textContent, row.open])).toEqual([
      ["Info", true],
      ["Equipment", true],
    ])
    expect(rows[0]).toHaveTextContent("コーヒーでおもてなしします")
    expect(rows[0]).toHaveTextContent("ベランダで喫煙も可能です")
    for (const [name, href] of [
      ["Sony BVM-HX3110", "https://www.sony.jp/pro-monitor/products/BVM-HX3110/"],
      ["Sony BRAVIA 8 II", "https://www.sony.jp/bravia/products/K-XR80M2/"],
    ]) {
      const link = within(rows[1]).getByRole("link", { name })
      expect(link).toHaveAttribute("href", href)
      expect(link).toHaveAttribute("target", "_blank")
      expect(link).toHaveAttribute("rel", "noopener noreferrer")
    }
  })

  it("shows the six photos and every file exists", () => {
    render(<StudioPage />)
    expect(screen.getAllByRole("img")).toHaveLength(PHOTO_FILES.length)
    for (const name of PHOTO_FILES) expect(existsSync(`public/hp/studio-${name}.jpg`)).toBe(true)
  })

  it("enlarges a photo, steps through with buttons, keys and swipes, and returns focus on Escape", () => {
    render(<StudioPage />)
    const photos = screen.getAllByRole("img").map((image) => image.getAttribute("alt"))
    const first = screen.getByRole("button", { name: photos[0]! })
    first.focus()
    fireEvent.click(first)

    const dialog = screen.getByRole("dialog", { name: "スタジオの写真" })
    const shown = () => within(dialog).getByRole("img").getAttribute("alt")
    expect(shown()).toBe(photos[0])

    fireEvent.click(within(dialog).getByRole("button", { name: "前の写真" }))
    expect(shown()).toBe(photos.at(-1))
    fireEvent.keyDown(document, { key: "ArrowRight" })
    expect(shown()).toBe(photos[0])
    fireEvent.touchStart(dialog, { touches: [{ clientX: 300 }] })
    fireEvent.touchEnd(dialog, { changedTouches: [{ clientX: 100 }] })
    expect(shown()).toBe(photos[1])

    fireEvent.keyDown(document, { key: "Escape" })
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    expect(first).toHaveFocus()
  })
})
