import type { Metadata } from "next"
import Link from "next/link"
import { redirect } from "next/navigation"

import { auth } from "@/auth"
import { BookingHistoryActions } from "@/components/booking/booking-history-actions"
import { BookingHistoryClaim } from "@/components/booking/booking-history-claim"
import type { BookingView } from "@/lib/booking/server/customer-booking"
import { listBookingHistoryForUser } from "@/lib/booking/server/history"

export const dynamic = "force-dynamic"

export const metadata: Metadata = {
  robots: { index: false, follow: false },
}

function formatCreatedAt(value: string): string {
  return new Intl.DateTimeFormat("ja-JP", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Tokyo",
  }).format(new Date(value))
}

function displayValue(value: string | null): string {
  return value?.trim() ? value.trim() : "-"
}

const scheduleHeading = { meeting: "打ち合わせ", dates: "希望日", timed: "日時" } as const

/** What happened when the link in a claim email was opened (see /api/booking/history/claim/[token]). */
const claimMessages: Record<string, string> = {
  done: "チャットで申し込んだ予約を、この一覧に表示しました。",
  invalid: "リンクが正しくないか、期限（24時間）が切れています。もう一度、確認メールを送ってください。",
  other_account: "確認メールを送ったときと同じアカウントでログインしてから、リンクを開いてください。",
}

function BookingHistoryCard({ booking }: { booking: BookingView }) {
  return (
    <article className="booking-history__card glass-card-sm">
      <div className="booking-history__card-head">
        <div className="booking-history__title-group">
          <h2 className="booking-history__item-title">{booking.projectTitle}</h2>
          <p className="booking-history__created">{formatCreatedAt(booking.createdAt)}</p>
        </div>
        <span className="glass-badge booking-history__status">{booking.statusLabel}</span>
      </div>
      <dl className="booking-history__details">
        <div className="booking-history__row">
          <dt>{scheduleHeading[booking.schedule.kind]}</dt>
          <dd>{booking.scheduleLabel}</dd>
        </div>
        <div className="booking-history__row">
          <dt>氏名</dt>
          <dd>{booking.contactName}</dd>
        </div>
        <div className="booking-history__row">
          <dt>会社名</dt>
          <dd>{displayValue(booking.companyName)}</dd>
        </div>
        <div className="booking-history__row">
          <dt>補足</dt>
          <dd>{displayValue(booking.memo)}</dd>
        </div>
      </dl>
      {booking.note ? <p className="booking-history__note">{booking.note}</p> : null}
      <BookingHistoryActions bookingGroupId={booking.id} canChange={booking.canChange} canCancel={booking.canCancel} />
    </article>
  )
}

export default async function BookingHistoryPage({
  searchParams,
}: {
  searchParams: Promise<{ claim?: string | string[] }>
}) {
  const session = await auth()
  const userId = session?.user?.id
  if (!userId) redirect("/api/auth/signin?callbackUrl=/booking/history")

  const bookings = await listBookingHistoryForUser(userId)
  const { claim } = await searchParams
  const claimMessage = typeof claim === "string" ? claimMessages[claim] : undefined

  return (
    <section className="hp-section-shell py-12 md:py-16">
      <div>
        <div className="booking-history__page-head hp-section-heading-row">
          <div>
            <h1 className="hp-heading text-3xl font-medium text-hp md:text-4xl xl:text-5xl">予約一覧</h1>
          </div>
          <Link className="booking-history__back glass-flat" href="/booking">
            カレンダーに戻る
          </Link>
        </div>

        {claimMessage ? (
          <p className="booking-history__claim-result" role="status">{claimMessage}</p>
        ) : null}

        <div className="booking-history__list">
          {bookings.length > 0 ? (
            bookings.map((booking) => <BookingHistoryCard key={booking.id} booking={booking} />)
          ) : (
            <p className="booking-history__empty glass-card-sm">送信済みの日程相談はまだありません。</p>
          )}
        </div>

        <BookingHistoryClaim />
      </div>
    </section>
  )
}
