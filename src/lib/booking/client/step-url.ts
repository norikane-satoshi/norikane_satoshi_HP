import type { BookingStep } from "@/lib/booking/domain/form-schema"

export const BOOKING_STEPS: BookingStep[] = ["calendar", "form", "confirm", "done"]

export function getStepFromUrl(): BookingStep {
  if (typeof window === "undefined") return "calendar"

  const value = new URLSearchParams(window.location.search).get("step")
  return BOOKING_STEPS.includes(value as BookingStep) ? (value as BookingStep) : "calendar"
}

export function pushStep(step: BookingStep): void {
  const url = new URL(window.location.href)
  url.search = `?step=${step}`
  window.history.pushState({ step }, "", url.toString())
}

/**
 * The step to show when the page loads. A sent request is never reopened: LINE restores the
 * last URL when the customer opens the booking page again, and the done screen would then show
 * an empty request ("希望日未選択"). That visit starts a new request from the calendar instead.
 */
export function getOpeningStep(): BookingStep {
  const step = getStepFromUrl()
  if (step !== "done") return step

  const url = new URL(window.location.href)
  url.searchParams.delete("step")
  window.history.replaceState({ step: "calendar" }, "", url.toString())
  return "calendar"
}
