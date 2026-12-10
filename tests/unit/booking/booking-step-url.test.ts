// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest"

import { getOpeningStep } from "@/lib/booking/client/step-url"

afterEach(() => {
  window.history.replaceState(null, "", "/")
})

describe("getOpeningStep", () => {
  it("starts a new request when the page is reopened on the done step (LINE restores the last URL)", () => {
    window.history.replaceState(null, "", "/line/booking?step=done")

    expect(getOpeningStep()).toBe("calendar")
    expect(window.location.pathname).toBe("/line/booking")
    expect(window.location.search).toBe("")
  })

  it.each(["calendar", "form", "confirm"] as const)("keeps the %s step from the URL", (step) => {
    window.history.replaceState(null, "", `/line/booking?step=${step}`)

    expect(getOpeningStep()).toBe(step)
    expect(window.location.search).toBe(`?step=${step}`)
  })

  it("opens the calendar when the URL has no step", () => {
    window.history.replaceState(null, "", "/booking")

    expect(getOpeningStep()).toBe("calendar")
  })
})
