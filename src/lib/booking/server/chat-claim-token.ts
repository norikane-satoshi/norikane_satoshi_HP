import { createHmac, timingSafeEqual } from "node:crypto"

/** How long the link in a claim email works. */
export const CHAT_CLAIM_TOKEN_TTL_MS = 24 * 60 * 60 * 1000

export type ChatClaim = { userId: string; email: string }

function signingKey(): Buffer {
  const secret = process.env.AUTH_SECRET ?? process.env.NEXTAUTH_SECRET
  if (!secret) throw new Error("AUTH_SECRET is not set")
  // A key of its own, so these links can never be confused with session tokens signed by the same secret.
  return createHmac("sha256", secret).update("booking-chat-claim-v1").digest()
}

function sign(payload: string): string {
  return createHmac("sha256", signingKey()).update(payload).digest("base64url")
}

/** A link token for one account and one email address; it needs no database row. */
export function createChatClaimToken(claim: ChatClaim, now = Date.now()): string {
  const payload = Buffer.from(
    JSON.stringify({ u: claim.userId, e: claim.email, i: now, x: now + CHAT_CLAIM_TOKEN_TTL_MS }),
  ).toString("base64url")
  return `${payload}.${sign(payload)}`
}

/** The claim inside a valid, unexpired token, or null. */
export function readChatClaimToken(token: string, now = Date.now()): (ChatClaim & { issuedAt: number }) | null {
  const parts = token.split(".")
  if (parts.length !== 2) return null
  const [payload, signature] = parts as [string, string]
  const expected = Buffer.from(sign(payload))
  const given = Buffer.from(signature)
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { u?: unknown; e?: unknown; i?: unknown; x?: unknown }
    if (typeof data.u !== "string" || typeof data.e !== "string" || typeof data.x !== "number") return null
    // Previously issued links signed the same fixed 24-hour expiry.
    const issuedAt = data.i ?? data.x - CHAT_CLAIM_TOKEN_TTL_MS
    if (typeof issuedAt !== "number" || issuedAt + CHAT_CLAIM_TOKEN_TTL_MS !== data.x || data.x <= now) return null
    return { issuedAt, userId: data.u, email: data.e }
  } catch {
    return null
  }
}
