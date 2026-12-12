"use client"

import { useState, type FormEvent } from "react"

type ClaimState = "idle" | "sending" | "sent"

/** Asks for a mailed link that adds the chat bookings sent with an address to this account's list. */
export function BookingHistoryClaim() {
  const [email, setEmail] = useState("")
  const [state, setState] = useState<ClaimState>("idle")
  const [error, setError] = useState<string | null>(null)

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setState("sending")
    setError(null)
    try {
      const response = await fetch("/api/booking/history/claim", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      })
      if (response.ok) {
        setState("sent")
        return
      }
      setError(
        response.status === 429
          ? "しばらく時間をおいてから、もう一度お試しください。"
          : response.status === 400
            ? "メールアドレスを確かめてください。"
            : "送信できませんでした。時間をおいて、もう一度お試しください。",
      )
    } catch {
      setError("送信できませんでした。時間をおいて、もう一度お試しください。")
    }
    setState("idle")
  }

  return (
    <details className="booking-history__claim">
      <summary>チャットで申し込んだ予約が見当たらないとき</summary>
      {state === "sent" ? (
        <p className="booking-history__claim-text" role="status">
          該当するお申し込みがあれば、確認のメールを送りました。メールのリンクを、このアカウントでログインした状態で開くと、ここに表示されます。
        </p>
      ) : (
        <form className="booking-history__claim-form" onSubmit={(event) => void submit(event)}>
          <p className="booking-history__claim-text">
            チャットで入力したメールアドレスに、確認のメールを送ります。
          </p>
          <label className="booking-history__claim-label" htmlFor="booking-history-claim-email">
            メール
          </label>
          <div className="booking-history__claim-row">
            <input
              id="booking-history-claim-email"
              className="glass-input booking-history__claim-input"
              type="email"
              autoComplete="email"
              required
              maxLength={254}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
            <button className="glass-btn booking-history__claim-button" type="submit" disabled={state === "sending"}>
              {state === "sending" ? "送信中…" : "確認メールを送る"}
            </button>
          </div>
          {error ? <p className="booking-history__error" role="alert">{error}</p> : null}
        </form>
      )}
    </details>
  )
}
