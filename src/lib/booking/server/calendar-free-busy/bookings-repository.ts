import { isMeetingTitle } from "@/lib/booking/domain/meeting"

export type CalendarBookingFromApi = {
  id: string
  bookingGroupId: string
  customerUserId: string
  start: string
  end: string
  title: string
  status: string
  bufferBeforeHours: number
  bufferAfterHours: number
}

async function listBookingsWithWhere(
  timeMin: string,
  timeMax: string,
  bookingGroupWhere: {
    teamId?: string
    customer?: {
      userId: { in: string[] }
    }
  },
): Promise<CalendarBookingFromApi[]> {
  const { prisma } = await import("@/lib/prisma")
  const startDate = new Date(timeMin)
  const endDate = new Date(timeMax)
  const dbBookings = await prisma.bookingTimeSlot.findMany({
    where: {
      startTime: { lt: endDate },
      endTime: { gt: startDate },
      status: "CONFIRMED",
      bookingGroup: bookingGroupWhere,
    },
    select: {
      id: true,
      bookingGroupId: true,
      startTime: true,
      endTime: true,
      status: true,
      bookingGroup: {
        select: {
          projectTitle: true,
          status: true,
          bufferBeforeHours: true,
          bufferAfterHours: true,
          calendarEvents: { select: { summary: true } },
          customer: {
            select: {
              userId: true,
            },
          },
        },
      },
    },
  })

  // Meetings never lock a day, so they are not calendar bookings here (see AGENTS.md).
  return dbBookings.filter(({ bookingGroup }) =>
    bookingGroup.status !== "PENDING_GCAL_DELETE" && bookingGroup.status !== "CANCELLED"
    && !bookingGroup.calendarEvents.some((event) => isMeetingTitle(event.summary)),
  ).map((booking) => ({
    id: booking.id,
    bookingGroupId: booking.bookingGroupId,
    customerUserId: booking.bookingGroup.customer.userId,
    start: booking.startTime.toISOString(),
    end: booking.endTime.toISOString(),
    title: booking.bookingGroup.projectTitle,
    status: booking.bookingGroup.status,
    bufferBeforeHours: booking.bookingGroup.bufferBeforeHours ?? 1,
    bufferAfterHours: booking.bookingGroup.bufferAfterHours ?? 1,
  }))
}

export async function listBookings(
  timeMin: string,
  timeMax: string,
  userIds: string[],
  teamId?: string | null,
): Promise<CalendarBookingFromApi[]> {
  return listBookingsWithWhere(timeMin, timeMax, {
    ...(teamId ? { teamId } : {}),
    customer: {
      userId: { in: userIds },
    },
  })
}

export async function listAllBookings(
  timeMin: string,
  timeMax: string,
): Promise<CalendarBookingFromApi[]> {
  return listBookingsWithWhere(timeMin, timeMax, {})
}
