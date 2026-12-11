"use client"

import { useEffect, useRef, useState, type FormEvent } from "react"

import { MeetingSlotPicker } from "@/components/booking/meeting-slot-picker"
import { mapErrorCodeToJa } from "@/lib/booking/domain/api-schema"
import { formatMeetingSlot, MEETING_METHODS, type MeetingMethod, type MeetingSlot } from "@/lib/booking/domain/meeting"

import { isChatbotOperationError, postChatbotJson } from "./api"

const API_PATH = "/api/chatbot/create-booking-from-chat"
const RECEIPT_TEXT = "確認メールをお送りしました。内容を確認後、接続方法をご連絡します。"

type ChatbotMeetingCardProps = {
  conversationId?: string
  onBooked: (message: string) => void
  onClose: () => void
}

function isValidEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
}

/** A meeting-only booking from the chat: pick a free slot of 30 minutes or 1 hour, then leave contact details. */
export function ChatbotMeetingCard({ conversationId, onBooked, onClose }: ChatbotMeetingCardProps) {
  const sectionRef = useRef<HTMLElement>(null)
  // One key per card, so a retried send returns the same booking instead of a second one.
  const [correlationId] = useState(() => crypto.randomUUID())
  const [slot, setSlot] = useState<MeetingSlot | null>(null)
  const [pickerKey, setPickerKey] = useState(0)
  const [method, setMethod] = useState<MeetingMethod>("Google Meet")
  const [projectTitle, setProjectTitle] = useState("")
  const [companyName, setCompanyName] = useState("")
  const [contactName, setContactName] = useState("")
  const [contactEmail, setContactEmail] = useState("")
  const [phone, setPhone] = useState("")
  const [memo, setMemo] = useState("")
  const [agreed, setAgreed] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [booked, setBooked] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  useEffect(() => {
    sectionRef.current?.scrollIntoView?.({ block: "start", behavior: "smooth" })
  }, [])

  const phoneMissing = method === "電話" && !phone.trim()
  const canSubmit =
    Boolean(slot) &&
    Boolean(projectTitle.trim()) &&
    Boolean(contactName.trim()) &&
    isValidEmail(contactEmail.trim()) &&
    !phoneMissing &&
    agreed &&
    !submitting

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canSubmit || !slot) return

    setSubmitting(true)
    setErrorMessage(null)
    try {
      await postChatbotJson("create-booking-from-chat", API_PATH, {
        conversationId,
        projectTitle: projectTitle.trim(),
        contactName: contactName.trim(),
        contactEmail: contactEmail.trim(),
        companyName: companyName.trim(),
        phone: phone.trim(),
        dueDate: "未定",
        memo: memo.trim(),
        agreed,
        meetingMethod: method,
        selectedSlots: [slot],
        correlationId,
      })
      setBooked(true)
      onBooked(`打ち合わせの申し込みを受け付けました（${formatMeetingSlot(slot)}・${method}）。${RECEIPT_TEXT}`)
    } catch (error) {
      const code = isChatbotOperationError(error) && error.status !== 401 ? error.message : "unknown"
      setErrorMessage(mapErrorCodeToJa(code))
      if (code === "meeting_slot_unavailable") {
        setSlot(null)
        setPickerKey((value) => value + 1)
      }
    } finally {
      setSubmitting(false)
    }
  }

  // The receipt stays in the card, where the customer is looking; the chat history gets a copy.
  if (booked && slot) {
    return (
      <section ref={sectionRef} className="glass-card min-w-0 space-y-3 p-5" aria-label="打ち合わせの予約" role="status">
        <h2 className="text-base font-semibold text-hp">打ち合わせの申し込みを受け付けました</h2>
        <p className="text-sm font-semibold text-hp">
          {formatMeetingSlot(slot)}・{method}
        </p>
        <p className="text-sm text-hp-muted">{RECEIPT_TEXT}</p>
        <button type="button" className="glass-btn px-4 py-2 text-sm" onClick={onClose}>
          閉じる
        </button>
      </section>
    )
  }

  return (
    <section ref={sectionRef} className="glass-card min-w-0 space-y-5 p-5" aria-label="打ち合わせの予約">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-hp">打ち合わせだけ予約する</h2>
          <p className="mt-2 text-sm text-hp-muted">
            オンライン（Google Meet・Zoom）か電話で、30分か1時間お話しします。空いている時間だけを表示しています。
          </p>
        </div>
        <button type="button" className="shrink-0 text-xs text-hp-muted underline underline-offset-4" onClick={onClose}>
          閉じる
        </button>
      </div>

      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        <MeetingSlotPicker key={pickerKey} selected={slot} onSelect={setSlot} />

        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-hp">方法</legend>
          <div className="flex flex-wrap gap-2">
            {MEETING_METHODS.map((item) => (
              <label key={item} className="glass-inset flex min-h-11 items-center gap-2 px-3 text-sm text-hp">
                <input type="radio" name="meetingMethod" value={item} checked={method === item} onChange={() => setMethod(item)} />
                {item}
              </label>
            ))}
          </div>
        </fieldset>

        <div className="grid gap-3">
          <label className="block text-sm font-medium text-hp">
            案件名
            <input value={projectTitle} maxLength={200} onChange={(event) => setProjectTitle(event.target.value)} className="glass-input mt-2 w-full px-4 py-3 text-sm" aria-label="案件名" />
          </label>
          <label className="block text-sm font-medium text-hp">
            会社名
            <input value={companyName} maxLength={120} onChange={(event) => setCompanyName(event.target.value)} className="glass-input mt-2 w-full px-4 py-3 text-sm" aria-label="会社名" />
          </label>
          <label className="block text-sm font-medium text-hp">
            氏名
            <input value={contactName} maxLength={80} onChange={(event) => setContactName(event.target.value)} className="glass-input mt-2 w-full px-4 py-3 text-sm" aria-label="氏名" />
          </label>
          <label className="block text-sm font-medium text-hp">
            メール
            <input type="email" value={contactEmail} maxLength={254} onChange={(event) => setContactEmail(event.target.value)} className="glass-input mt-2 w-full px-4 py-3 text-sm" aria-label="メール" />
          </label>
          <label className="block text-sm font-medium text-hp">
            TEL{method === "電話" ? "" : "（任意）"}
            <input type="tel" value={phone} maxLength={32} onChange={(event) => setPhone(event.target.value)} className="glass-input mt-2 w-full px-4 py-3 text-sm" aria-label="TEL" />
            {phoneMissing ? <span className="mt-1 block text-xs text-hp-muted">電話での打ち合わせには電話番号が必要です</span> : null}
          </label>
          <label className="block text-sm font-medium text-hp">
            補足（任意）
            <textarea value={memo} maxLength={2000} onChange={(event) => setMemo(event.target.value)} className="glass-input mt-2 min-h-20 w-full px-4 py-3 text-sm" aria-label="補足" />
          </label>
        </div>

        <label className="glass-inset flex items-start gap-3 p-3 text-sm text-hp">
          <input type="checkbox" checked={agreed} onChange={(event) => setAgreed(event.target.checked)} className="mt-1" />
          <span>
            <a href="/terms" target="_blank" rel="noreferrer" className="underline decoration-dotted underline-offset-4 hover:text-hp">
              利用規約
            </a>
            、
            <a href="/privacy" target="_blank" rel="noreferrer" className="underline decoration-dotted underline-offset-4 hover:text-hp">
              プライバシーポリシー
            </a>
            と予約内容に同意します。
          </span>
        </label>

        {errorMessage ? (
          <p className="text-sm text-red-400" role="alert">
            {errorMessage}
          </p>
        ) : null}

        <button type="submit" disabled={!canSubmit} className="glass-btn w-full px-4 py-3 text-sm font-medium disabled:opacity-50">
          {submitting ? "送信中..." : slot ? `${formatMeetingSlot(slot)} で申し込む` : "時間を選んでください"}
        </button>
      </form>
    </section>
  )
}
