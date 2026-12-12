import type { Prisma, PrismaClient } from "@prisma/client"

import { isJstAllDayInterval } from "@/lib/booking/domain/meeting"
import { locksWorkDay, workDayEventSelect } from "@/lib/booking/server/calendar-event-rules"
import { prisma } from "@/lib/prisma"

type BookingConflictClient = Prisma.TransactionClient | PrismaClient

type FindConflictOptions = {
  excludeBookingId?: string
}

function isClient(candidate: FindConflictOptions | BookingConflictClient): candidate is BookingConflictClient {
  return "bookingTimeSlot" in candidate
}

export async function findConflictingBookings(
  start: Date,
  end: Date,
  optionsOrClient: FindConflictOptions | BookingConflictClient = {},
  clientArg?: BookingConflictClient,
) {
  const client = clientArg ?? (isClient(optionsOrClient) ? optionsOrClient : prisma)
  const options = isClient(optionsOrClient) ? {} : optionsOrClient
  const now = new Date()
  const activeStatuses = ["PENDING_GCAL", "CONFIRMED"]

  const slots = await client.bookingTimeSlot.findMany({
    where: {
      ...(options.excludeBookingId ? { id: { not: options.excludeBookingId } } : {}),
      startTime: { lt: end },
      endTime: { gt: start },
      status: { in: activeStatuses },
      bookingGroup: {
        OR: [
          { status: "PENDING_GCAL_REPLACE" },
          { status: { in: activeStatuses }, OR: [{ pendingExpiresAt: null }, { pendingExpiresAt: { gt: now } }] },
        ],
      },
    },
    select: {
      id: true,
      startTime: true,
      endTime: true,
      status: true,
      bookingGroup: {
        select: {
          status: true,
          pendingExpiresAt: true,
          calendarEvents: { select: workDayEventSelect },
        },
      },
    },
  })

  const workDay = isJstAllDayInterval(start.toISOString(), end.toISOString())
  return slots.filter((slot) => {
    if (workDay && !locksWorkDay(slot)) return false
    if (!activeStatuses.includes(slot.status as "PENDING_GCAL" | "CONFIRMED")) return false
    if (slot.bookingGroup.status === "PENDING_GCAL_REPLACE") return true
    if (!activeStatuses.includes(slot.bookingGroup.status as "PENDING_GCAL" | "CONFIRMED")) return false
    const expiresAt = slot.bookingGroup.pendingExpiresAt
    return expiresAt === null || expiresAt > now
  })
}
