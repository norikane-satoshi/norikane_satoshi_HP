import { z } from "zod"

import { bookingFormSchema, isValidBookingDateRange, normalizeBookingDateKeys } from "@/lib/booking/domain/form-schema"
import { MEETING_MINUTES } from "@/lib/booking/domain/meeting"

const slotSchema = z.object({
  start: z.string().datetime(),
  end: z.string().datetime(),
})

const dateRangeSchema = z.object({
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
})
const requestedDatesSchema = z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).default([]).transform((dates) => normalizeBookingDateKeys(dates))

export const bookingApiSchema = bookingFormSchema
  .extend({
    entryPoint: z.enum(["web", "line_liff"]).optional(),
    teamId: z.string().min(1).nullable().optional(),
    selectedSlots: z.array(slotSchema).default([]),
    requestedDates: requestedDatesSchema,
    requestedDateRange: dateRangeSchema.optional(),
  })
  .superRefine((value, context) => {
    if (value.selectedSlots.length === 0 && value.requestedDates.length === 0 && !value.requestedDateRange) {
      context.addIssue({
        code: "custom",
        message: "希望日を選択してください",
        path: ["requestedDates"],
      })
    }
    if (value.requestedDateRange && !isValidBookingDateRange(value.requestedDateRange)) {
      context.addIssue({
        code: "custom",
        message: "希望日の終了日は開始日以降にしてください",
        path: ["requestedDateRange", "endDate"],
      })
    }
    if (value.meetingMethod) {
      const [slot] = value.selectedSlots
      const minutes = slot ? (Date.parse(slot.end) - Date.parse(slot.start)) / 60_000 : 0
      if (value.selectedSlots.length !== 1 || minutes !== MEETING_MINUTES) {
        context.addIssue({ code: "custom", message: "打ち合わせの時間を1つ選択してください", path: ["selectedSlots"] })
      }
      if (value.meetingMethod === "電話" && value.phone.trim() === "") {
        context.addIssue({ code: "custom", message: "電話での打ち合わせには電話番号が必要です", path: ["phone"] })
      }
    }
    value.selectedSlots.forEach((slot, index) => {
      const start = new Date(slot.start)
      const end = new Date(slot.end)

      if (start >= end) {
        context.addIssue({
          code: "custom",
          message: "終了時刻は開始時刻より後にしてください",
          path: ["selectedSlots", index, "end"],
        })
      }
    })
  })

export type BookingApiInput = z.infer<typeof bookingApiSchema>

export const bookingConflictsRequestSchema = z
  .object({
    start: z.string().datetime(),
    end: z.string().datetime(),
    excludeBookingId: z.string().optional(),
  })
  .superRefine((value, context) => {
    const start = new Date(value.start)
    const end = new Date(value.end)
    if (start >= end) {
      context.addIssue({
        code: "custom",
        message: "終了時刻は開始時刻より後にしてください",
        path: ["end"],
      })
    }
  })

export type BookingConflictsRequest = z.infer<typeof bookingConflictsRequestSchema>

export type BookingConflictsResponse =
  | { verdict: "ok" }
  | { verdict: "block"; reason: "slot_taken"; message: string }

export type BookingApiErrorCode =
  | "slot_taken"
  | "unauthorized"
  | "invalid_request"
  | "calendar_unavailable"
  | "meeting_slot_unavailable"
  | "booking_not_changeable"
  | "unknown"

export function mapErrorCodeToJa(code: string | null | undefined): string {
  const messages = {
    slot_taken: "この時間枠は既に予約が確定しています",
    unauthorized: "セッションが切れました、ログインし直してください",
    invalid_request: "入力内容に不備があります",
    calendar_unavailable: "カレンダー連携に一時的な問題が発生しています。時間をおいて再度お試しください",
    meeting_slot_unavailable: "その時間は先に埋まりました。別の時間を選んでください",
    booking_not_changeable: "この予約はここでは変更できません。則兼まで直接ご連絡ください",
    unknown: "予約申込で予期せぬエラーが発生しました",
  } satisfies Record<BookingApiErrorCode, string>

  return messages[(code ?? "unknown") as BookingApiErrorCode] ?? messages.unknown
}
