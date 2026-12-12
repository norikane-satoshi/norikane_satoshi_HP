import { prisma } from "@/lib/prisma"

export async function settleBooking(
  bookingGroupId: string,
  status: "CONFIRMED" | "FAILED" | "CANCELLED",
  gcalEventId?: string | null,
  expectedStatus?: "PENDING_GCAL" | "PENDING_GCAL_MOVE",
) {
  return prisma.$transaction(async (tx) => {
    const data = { status, pendingExpiresAt: null, ...(gcalEventId !== undefined ? { gcalEventId } : {}) }
    if (expectedStatus) {
      const result = await tx.bookingGroup.updateMany({ where: { id: bookingGroupId, status: expectedStatus }, data })
      if (!result.count) return false
    } else {
      await tx.bookingGroup.update({ where: { id: bookingGroupId }, data })
    }
    await tx.bookingTimeSlot.updateMany({
      where: { bookingGroupId },
      data: { status },
    })
    return true
  })
}
