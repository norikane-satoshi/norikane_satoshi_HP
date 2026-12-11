import { formatBookingDateSelection, type BookingDateSelection, type BookingSlot } from "@/lib/booking/domain/form-schema"
import { formatMeetingSlot } from "@/lib/booking/domain/meeting"

type BookingDoneProps = {
  selectedSlots: BookingSlot[]
  requestedDateSelection?: BookingDateSelection | null
  entryPoint?: "web" | "line_liff"
  meetingMethod?: string
  /** A change made from the booking history, not a new booking. */
  changed?: boolean
}

function formatSlot(slot: BookingSlot): string {
  const start = new Date(slot.start)
  const end = new Date(slot.end)
  return `${start.toLocaleString("ja-JP", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  })} - ${end.toLocaleTimeString("ja-JP", {
    hour: "2-digit",
    minute: "2-digit",
  })}`
}

function formatSlots(slots: BookingSlot[], requestedDateSelection?: BookingDateSelection | null): string {
  if (requestedDateSelection) return formatBookingDateSelection(requestedDateSelection)
  if (slots.length === 0) return "希望日未選択"
  return slots.map((slot) => formatSlot(slot)).join(" / ")
}

export function BookingDone({
  selectedSlots,
  requestedDateSelection = null,
  entryPoint = "web",
  meetingMethod = "",
  changed = false,
}: BookingDoneProps) {
  const meetingSlot = meetingMethod ? selectedSlots[0] : undefined
  const receiptText = changed
    ? "変更内容を確認後、直接ご連絡します。"
    : `${
        entryPoint === "line_liff" ? "公式LINEに受付のお知らせを送ります。" : "確認メールをお送りしました。"
      }内容を確認後、${meetingSlot ? "接続方法を" : "直接"}ご連絡します。`

  return (
    <div className="booking-done glass-card-sm">
      {/* Headings keep Japanese words whole (keep-all), so the longer meeting title gets explicit break points. */}
      <h2 className="booking-done__title">
        {changed ? (
          "変更を受け付けました"
        ) : meetingSlot ? (
          <>
            打ち合わせの<wbr />申し込みを<wbr />受け付けました
          </>
        ) : (
          "日程相談を受け付けました"
        )}
      </h2>
      <p className="text-hp-muted">{receiptText}</p>
      <span className="glass-badge booking-done__slot">
        {meetingSlot ? (
          <span>
            {formatMeetingSlot(meetingSlot)}
            <span className="whitespace-nowrap">（{meetingMethod}）</span>
          </span>
        ) : (
          formatSlots(selectedSlots, requestedDateSelection)
        )}
      </span>
    </div>
  )
}
