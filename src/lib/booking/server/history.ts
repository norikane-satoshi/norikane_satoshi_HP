import { claimChatBookingsForVerifiedUser } from "./claim-chat-bookings"
import { listCustomerBookings, type BookingView } from "./customer-booking"

/** The signed-in customer's own bookings, newest first, after attaching their earlier anonymous chat bookings. */
export async function listBookingHistoryForUser(userId: string): Promise<BookingView[]> {
  await claimChatBookingsForVerifiedUser(userId)
  return listCustomerBookings(userId)
}
