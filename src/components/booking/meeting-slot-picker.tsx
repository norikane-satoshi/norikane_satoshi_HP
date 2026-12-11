"use client"

import { useCallback, useEffect, useState } from "react"

import { formatBookingDate } from "@/lib/booking/domain/booking-display"
import {
  formatMeetingTime,
  isMeetingLength,
  jstDateKey,
  MEETING_LENGTHS,
  meetingLengthOf,
  meetingSlotsOfLength,
  type MeetingDay,
  type MeetingLength,
  type MeetingSlot,
} from "@/lib/booking/domain/meeting"

type MeetingSlotPickerProps = {
  selected: MeetingSlot | null
  onSelect: (slot: MeetingSlot | null) => void
  /** The customer's own meeting being changed: its current time stays offered. */
  bookingGroupId?: string
}

type LoadState = { status: "loading" } | { status: "ready"; days: MeetingDay[] } | { status: "error" }

const LENGTH_LABELS: Record<MeetingLength, string> = { 30: "30分", 60: "1時間" }

function lengthOf(slot: MeetingSlot | null): MeetingLength {
  const minutes = slot ? meetingLengthOf(slot) : MEETING_LENGTHS[0]
  return isMeetingLength(minutes) ? minutes : MEETING_LENGTHS[0]
}

/** Free meeting slots: pick a length, a day, then a time. Shared by the booking page and the chatbot. */
export function MeetingSlotPicker({ selected, onSelect, bookingGroupId }: MeetingSlotPickerProps) {
  const [load, setLoad] = useState<LoadState>({ status: "loading" })
  const [activeDate, setActiveDate] = useState<string | null>(null)
  const [length, setLength] = useState<MeetingLength>(() => lengthOf(selected))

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

  const days = load.days
    .map((day) => ({ date: day.date, slots: meetingSlotsOfLength(day.slots, length) }))
    .filter((day) => day.slots.length > 0)

  // A chosen time is kept when it is still free for the new length.
  const chooseLength = (next: MeetingLength) => {
    setLength(next)
    if (!selected) return
    const kept = load.days
      .flatMap((day) => meetingSlotsOfLength(day.slots, next))
      .find((slot) => slot.start === selected.start)
    onSelect(kept ?? null)
  }

  const lengthSwitch = (
    <div className="meeting-picker__lengths" role="group" aria-label="長さ">
      {MEETING_LENGTHS.map((option) => (
        <button
          key={option}
          type="button"
          className="meeting-picker__option"
          aria-pressed={option === length}
          onClick={() => chooseLength(option)}
        >
          {LENGTH_LABELS[option]}
        </button>
      ))}
    </div>
  )

  if (days.length === 0) {
    return (
      <div className="meeting-picker">
        {lengthSwitch}
        <p className="meeting-picker__note">今後30日間に、空いている打ち合わせの時間がありません。</p>
      </div>
    )
  }

  const selectedDate = selected ? jstDateKey(new Date(selected.start)) : null
  const shownDate = [activeDate, selectedDate].find((date) => days.some((day) => day.date === date)) ?? days[0].date
  const shownDay = days.find((day) => day.date === shownDate) ?? days[0]

  return (
    <div className="meeting-picker">
      {lengthSwitch}
      <div className="meeting-picker__dates" role="group" aria-label="日付">
        {days.map((day) => (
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
            aria-pressed={selected?.start === slot.start && selected.end === slot.end}
            onClick={() => onSelect(slot)}
          >
            {formatMeetingTime(slot.start)}
          </button>
        ))}
      </div>
    </div>
  )
}
