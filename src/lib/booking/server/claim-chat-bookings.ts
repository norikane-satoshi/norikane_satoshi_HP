import type { Prisma } from "@prisma/client"

import { prisma } from "@/lib/prisma"

export const PUBLIC_CHATBOT_BOOKING_USER_EMAIL = "chatbot-booking@norikane.studio"

type Claimable = { anonymousCustomerId: string; ids: string[] }

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

/** Anonymous chat submissions sent with this email that no account has taken yet. */
async function findClaimable(tx: Prisma.TransactionClient, email: string, issuedAt?: Date): Promise<Claimable | null> {
  if (email === PUBLIC_CHATBOT_BOOKING_USER_EMAIL) return null
  const anonymous = await tx.customer.findFirst({
    where: { user: { email: PUBLIC_CHATBOT_BOOKING_USER_EMAIL } },
    select: { id: true },
  })
  if (!anonymous) return null
  const candidates = await tx.bookingGroup.findMany({
    where: {
      customerId: anonymous.id,
      originatedFrom: "chatbot",
      teamId: null,
      ...(issuedAt && { createdAt: { lte: issuedAt } }),
    },
    select: { id: true, customerEmail: true },
  })
  const ids = candidates
    .filter((row) => row.customerEmail?.trim().toLowerCase() === email)
    .map((row) => row.id)
  return ids.length > 0 ? { anonymousCustomerId: anonymous.id, ids } : null
}

async function moveToUser(
  tx: Prisma.TransactionClient,
  user: { id: string; displayName: string },
  claimable: Claimable,
): Promise<number> {
  const customer = await tx.customer.upsert({
    where: { userId: user.id },
    update: {},
    create: { userId: user.id, displayName: user.displayName },
    select: { id: true },
  })
  // Recheck ownership in the write itself, including when concurrent claims race.
  const moved = await tx.bookingGroup.updateMany({
    where: {
      id: { in: claimable.ids },
      customerId: claimable.anonymousCustomerId,
      originatedFrom: "chatbot",
      teamId: null,
    },
    data: { customerId: customer.id },
  })
  return moved.count
}

/** Claim only anonymous chat submissions; never transfer another customer's bookings. */
export async function claimChatBookingsForVerifiedUser(userId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const user = await tx.user.findUnique({
      where: { id: userId },
      select: { email: true, emailVerified: true, name: true },
    })
    if (!user?.emailVerified || !user.email) return
    const claimable = await findClaimable(tx, normalizeEmail(user.email))
    if (!claimable) return
    await moveToUser(tx, { id: userId, displayName: user.name ?? user.email }, claimable)
  })
}

/** Whether a chat booking sent with this email is still waiting for its owner to claim it. */
export async function hasClaimableChatBookings(email: string): Promise<boolean> {
  return prisma.$transaction(async (tx) => Boolean(await findClaimable(tx, normalizeEmail(email))))
}

/**
 * Moves the anonymous chat bookings sent with `email` to this user. Only call it after the user has proven they
 * receive mail at `email` (the signed link in the claim email). Returns how many bookings moved.
 */
export async function claimChatBookingsForEmail(userId: string, email: string, issuedAt: Date): Promise<number> {
  const normalized = normalizeEmail(email)
  return prisma.$transaction(async (tx) => {
    const claimable = await findClaimable(tx, normalized, issuedAt)
    if (!claimable) return 0
    const user = await tx.user.findUnique({ where: { id: userId }, select: { name: true } })
    if (!user) return 0
    return moveToUser(tx, { id: userId, displayName: user.name ?? normalized }, claimable)
  })
}
