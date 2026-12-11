"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"
import { useState } from "react"

import { mapErrorCodeToJa } from "@/lib/booking/domain/api-schema"

type BookingHistoryActionsProps = {
  bookingGroupId: string
  canChange: boolean
  canCancel: boolean
}

/** 変更する / キャンセルする for one booking in the history. Cancelling asks once more before it is sent. */
export function BookingHistoryActions({ bookingGroupId, canChange, canCancel }: BookingHistoryActionsProps) {
  const router = useRouter()
  const [confirming, setConfirming] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!canChange && !canCancel) return null

  const cancel = async () => {
    setSending(true)
    setError(null)
    try {
      const response = await fetch(`/api/booking-groups/${bookingGroupId}`, { method: "DELETE" })
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string }
        setError(mapErrorCodeToJa(payload.error))
        return
      }
      setConfirming(false)
      router.refresh()
    } catch {
      setError(mapErrorCodeToJa("unknown"))
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="booking-history__actions">
      {confirming ? (
        <div className="booking-history__confirm" role="alert">
          <p>この予約をキャンセルします。よろしいですか？</p>
          <div className="booking-history__action-row">
            <button className="glass-btn booking-history__action" type="button" disabled={sending} onClick={() => void cancel()}>
              {sending ? "送信中…" : "キャンセルする"}
            </button>
            <button className="glass-flat booking-history__action" type="button" disabled={sending} onClick={() => setConfirming(false)}>
              やめる
            </button>
          </div>
        </div>
      ) : (
        <div className="booking-history__action-row">
          {canChange ? (
            <Link className="glass-btn booking-history__action" href={`/booking/history/${bookingGroupId}`}>
              変更する
            </Link>
          ) : null}
          {canCancel ? (
            <button className="glass-flat booking-history__action" type="button" onClick={() => setConfirming(true)}>
              キャンセルする
            </button>
          ) : null}
        </div>
      )}
      {error ? <p className="booking-history__error" role="alert">{error}</p> : null}
    </div>
  )
}
