import { afterEach, expect, it, vi } from "vitest"
import type { Ratelimit } from "@upstash/ratelimit"
import { rateLimited, rateLimiters } from "./index"

const original = { ...rateLimiters }
afterEach(() => { Object.assign(rateLimiters, original) })

it.each(["chatClaimIp", "chatClaimEmail", "contactIp"] as const)("handles unavailable Redis for %s", async name => {
  for (const limit of [null, vi.fn().mockRejectedValue(new Error("offline")), vi.fn().mockResolvedValue({ success: true, reason: "timeout" })]) {
    rateLimiters[name] = limit ? { limit } as unknown as Ratelimit : null
    const result = await rateLimited(name, "test")
    expect(result.limited && result.response.status).toBe(name === "contactIp" ? false : 503)
  }
})
