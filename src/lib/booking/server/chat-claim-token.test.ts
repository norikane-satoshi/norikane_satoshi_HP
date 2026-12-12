import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { CHAT_CLAIM_TOKEN_TTL_MS, createChatClaimToken, readChatClaimToken } from "./chat-claim-token"

const now = Date.parse("2026-12-12T00:00:00Z")

describe("chat claim tokens", () => {
  beforeEach(() => vi.stubEnv("AUTH_SECRET", "secret-one"))
  afterEach(() => vi.unstubAllEnvs())

  it("carries the account and the address until it expires", () => {
    const token = createChatClaimToken({ userId: "user_1", email: "client@example.com" }, now)
    expect(readChatClaimToken(token, now)).toEqual({ issuedAt: now, userId: "user_1", email: "client@example.com" })
    expect(readChatClaimToken(token, now + CHAT_CLAIM_TOKEN_TTL_MS - 1)).not.toBeNull()
    expect(readChatClaimToken(token, now + CHAT_CLAIM_TOKEN_TTL_MS)).toBeNull()
  })

  it("rejects a changed account, a changed signature, and another secret", () => {
    const token = createChatClaimToken({ userId: "user_1", email: "client@example.com" }, now)
    const [, signature] = token.split(".")
    const forged = Buffer.from(JSON.stringify({ u: "attacker", e: "client@example.com", x: now + 1000 })).toString("base64url")
    expect(readChatClaimToken(`${forged}.${signature}`, now)).toBeNull()
    expect(readChatClaimToken(`${token}x`, now)).toBeNull()
    expect(readChatClaimToken("not-a-token", now)).toBeNull()
    vi.stubEnv("AUTH_SECRET", "secret-two")
    expect(readChatClaimToken(token, now)).toBeNull()
  })
})
