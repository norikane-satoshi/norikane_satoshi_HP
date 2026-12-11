import type { Metadata } from "next"
import Link from "next/link"
import { notFound, redirect } from "next/navigation"

import { auth } from "@/auth"
import { BookingSection, type BookingChange } from "@/components/booking/booking-section"
import { isAdmin } from "@/lib/auth/server/is-admin"
import { findCustomerBooking, type BookingView } from "@/lib/booking/server/customer-booking"

export const dynamic = "force-dynamic"

export const metadata: Metadata = {
  robots: { index: false, follow: false },
}

/** The booking screens, filled in from the booking being changed. */
function toBookingChange(booking: BookingView): BookingChange {
  const { schedule } = booking
  return {
    bookingGroupId: booking.id,
    formData: {
      projectTitle: booking.projectTitle,
      dueDate: "",
      companyName: booking.companyName ?? "",
      contactName: booking.contactName,
      sessionEmail: booking.customerEmail ?? "",
      phone: booking.phone ?? "",
      memo: booking.memo ?? "",
      meetingMethod: schedule.kind === "meeting" ? schedule.method : "",
      agreed: true,
    },
    selectedSlots: schedule.kind === "meeting" ? [schedule.slot] : [],
    requestedDateSelection: schedule.kind === "dates" && schedule.dates.length > 0 ? { dates: schedule.dates } : null,
  }
}

export default async function BookingChangePage({ params }: { params: Promise<{ id: string }> }) {
  const session = await auth()
  const userId = session?.user?.id
  const { id } = await params
  if (!userId) redirect(`/api/auth/signin?callbackUrl=/booking/history/${id}`)

  const calendarAdmin = isAdmin(session?.user?.email)
  const booking = await findCustomerBooking(id, userId, calendarAdmin)
  if (!booking) notFound()

  return (
    <section className="hp-section-shell py-12 md:py-16">
      <div>
        <div className="booking-history__page-head hp-section-heading-row">
          <div>
            <h1 className="hp-heading text-3xl font-medium text-hp md:text-4xl xl:text-5xl">予約の変更</h1>
          </div>
          <Link className="booking-history__back glass-flat" href="/booking/history">
            予約一覧に戻る
          </Link>
        </div>
        <div className="mt-10">
          {booking.canChange ? (
            <BookingSection
              userId={userId}
              userEmail={session?.user?.email ?? ""}
              isCalendarAdmin={calendarAdmin}
              entryPoint={booking.originatedFrom === "line_liff" ? "line_liff" : "web"}
              change={toBookingChange(booking)}
            />
          ) : (
            <p className="booking-history__empty glass-card-sm">
              {booking.note ?? "この予約はここでは変更できません。則兼まで直接ご連絡ください。"}
            </p>
          )}
        </div>
      </div>
    </section>
  )
}
