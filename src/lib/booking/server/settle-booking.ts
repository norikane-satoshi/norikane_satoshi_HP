import { prisma } from "@/lib/prisma"

export async function settleBooking(
  bookingGroupId: string,
  status: "CONFIRMED" | "FAILED" | "CANCELLED",
  gcalEventId?: string | null,
) {
  await prisma.$transaction(async (tx) => {
    await tx.bookingGroup.update({
      where: { id: bookingGroupId },
      data: { status, pendingExpiresAt: null, ...(gcalEventId !== undefined ? { gcalEventId } : {}) },
    })
    await tx.bookingTimeSlot.updateMany({
      where: { bookingGroupId },
      data: { status },
    })
  })
}
