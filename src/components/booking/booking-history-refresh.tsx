"use client"

import { useRouter } from "next/navigation"
import { useEffect } from "react"

const REFRESH_MS = 30_000
const MAX_REFRESHES = 20

/** Reloads the booking list while a booking is still being processed, so its outcome shows without a manual reload. */
export function BookingHistoryRefresh() {
  const router = useRouter()

  useEffect(() => {
    let count = 0
    const timer = window.setInterval(() => {
      count += 1
      router.refresh()
      if (count >= MAX_REFRESHES) window.clearInterval(timer)
    }, REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [router])

  return null
}
