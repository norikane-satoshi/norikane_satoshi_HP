"use client"

import { useCallback, useEffect, useState } from "react"

import { formatBookingDate } from "@/lib/booking/domain/booking-display"
import {
  formatMeetingTime,
  jstDateKey,
  type MeetingDay,
  type MeetingSlot,
} from "@/lib/booking/domain/meeting"

type MeetingSlotPickerProps = {
  selected: MeetingSlot | null
  onSelect: (slot: MeetingSlot) => void
  /** The customer's own meeting being changed: its current time stays offered. */
  bookingGroupId?: string
}

type LoadState = { status: "loading" } | { status: "ready"; days: MeetingDay[] } | { status: "error" }

/** Free 30-minute meeting slots: pick a day, then a time. Shared by the booking page and the chatbot. */
export function MeetingSlotPicker({ selected, onSelect, bookingGroupId }: MeetingSlotPickerProps) {
  const [load, setLoad] = useState<LoadState>({ status: "loading" })
  const [activeDate, setActiveDate] = useState<string | null>(null)

  const fetchDays = useCallback(async () => {
    setLoad({ status: "loading" })
    try {
      const query = bookingGroupId ? `?bookingGroupId=${encodeURIComponent(bookingGroupId)}` : ""
      const response = await fetch(`/api/booking/meeting-slots${query}`, { cache: "no-store" })
      if (!response.ok) throw new Error(`meeting slots ${response.status}`)
      const payload = (await response.json()) as { days?: MeetingDay[] }
      setLoad({ status: "ready", days: payload.days ?? [] })
    } catch {
      setLoad({ status: "error" })
    }
  }, [bookingGroupId])

  useEffect(() => {
    // Slots are read once when the picker opens.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void fetchDays()
  }, [fetchDays])

  if (load.status === "loading") {
    return <p className="meeting-picker__note" role="status">空いている時間を読み込んでいます…</p>
  }

  if (load.status === "error") {
    return (
      <div className="meeting-picker__note" role="alert">
        <p>空いている時間を読み込めませんでした。</p>
        <button className="booking-section__text-button" type="button" onClick={() => void fetchDays()}>
          もう一度読み込む
        </button>
      </div>
    )
  }

  if (load.days.length === 0) {
    return <p className="meeting-picker__note">今後30日間に、空いている打ち合わせの時間がありません。</p>
  }

  const selectedDate = selected ? jstDateKey(new Date(selected.start)) : null
  const shownDate = [activeDate, selectedDate].find((date) => load.days.some((day) => day.date === date)) ?? load.days[0].date
  const shownDay = load.days.find((day) => day.date === shownDate) ?? load.days[0]

  return (
    <div className="meeting-picker">
      <div className="meeting-picker__dates" role="group" aria-label="日付">
        {load.days.map((day) => (
          <button
            key={day.date}
            type="button"
            className="meeting-picker__option"
            aria-pressed={day.date === shownDay.date}
            onClick={() => setActiveDate(day.date)}
          >
            {formatBookingDate(day.date).slice(5)}
          </button>
        ))}
      </div>
      <div className="meeting-picker__times" role="group" aria-label={`${formatBookingDate(shownDay.date)} の空いている時間`}>
        {shownDay.slots.map((slot) => (
          <button
            key={slot.start}
            type="button"
            className="meeting-picker__option"
            aria-pressed={selected?.start === slot.start}
            onClick={() => onSelect(slot)}
          >
            {formatMeetingTime(slot.start)}
          </button>
        ))}
      </div>
    </div>
  )
}
