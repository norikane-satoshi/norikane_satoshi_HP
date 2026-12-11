"use client"

import { matchChoiceAnswer } from "@/lib/chatbot/domain/choice-answer"
import type { ChoiceAnswer } from "@/lib/chatbot/domain/conversation"

import {
  Fragment,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react"
import { Bug, ChevronDown, GripHorizontal, Maximize2, Minimize2, Minus, PanelRightOpen, Sparkles } from "lucide-react"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"

import type { ChatbotMessageRole } from "@/lib/chatbot/domain/conversation"
import type { InquiryFormPrefill } from "@/lib/chatbot/domain"
import { jobKindChoices } from "@/lib/chatbot/domain/survey-choice"
import { formatProjectLengthMinutes } from "@/lib/chatbot/domain/project-length"
import type { WidgetDisplayMode } from "./useWidgetState"

import {
  isChatbotOperationError,
  isChatbotRequestCancelledError,
  submitChatbotInquiry,
  submitChatbotMessage,
  type BookingCompletionSummary,
  type ChatbotOperationError,
  type SubmitInquiryInput,
  type WidgetUi,
} from "./api"
import { ChatInput } from "./ChatInput"
import { ChatMessage } from "./ChatMessage"
import { ChatbotBookingCard } from "./ChatbotBookingCard"
import { ChatbotMeetingCard } from "./ChatbotMeetingCard"
import { ProjectConditionCard, type ConditionSubmission } from "./ProjectConditionInput"
import { getProjectConditionDefinition } from "@/lib/booking/domain/project-conditions"
import {
  ChatbotDebugPanel,
  isLocalChatbotDebugHost,
  shouldAutoOpenChatbotDebug,
  type ChatbotDebugRequest,
} from "./ChatbotDebugPanel"
import { ChoicePanel } from "./ChoicePanel"
import { DirectContactCard } from "./DirectContactCard"
import { InquiryForm } from "./InquiryForm"
import { SecurityNote } from "./SecurityNote"
import { ThinkingIndicator } from "./ThinkingIndicator"
import {
  createChatbotBrowserAuditEventId,
  postChatbotBrowserAuditEvent,
  type ChatbotRenderAuditContext,
} from "./browser-audit"
import { useConversationScroll } from "./useConversationScroll"

type WidgetShellProps = {
  onMinimize: () => void
  displayMode?: WidgetDisplayMode
  isDesktopLayout?: boolean
  onFloatingResizeBy?: (deltaWidth: number, deltaHeight: number) => void
  onFloatingResizePointerDown?: (event: ReactPointerEvent<HTMLElement>) => void
  onHeaderPointerDown?: (event: ReactPointerEvent<HTMLElement>) => void
  onSidePeekResizeBy?: (deltaWidth: number) => void
  onSidePeekResizePointerDown?: (event: ReactPointerEvent<HTMLElement>) => void
  onToggleDisplayMode?: () => void
  /** Set when the customer just opened the panel, so focus lands on the input. */
  focusInputOnOpen?: boolean
}

type WidgetMessage = {
  choiceAnswer?: ChoiceAnswer
  id?: string
  role: ChatbotMessageRole
  content: string
  createdAt: Date
  embeddedUi?: WidgetUi
}

const initialMessage = {
  role: "assistant",
  content: "ご相談や案件依頼はこちらです。最終媒体、公開時期、作業時期などを会話で整理します。",
  createdAt: new Date(),
} satisfies WidgetMessage

const noUi = { kind: "none" } satisfies WidgetUi
// The job-kind panel is shown before the first message so a customer can start with one click;
// the server treats a first panel submission as the answer to this panel (Tier 0, no model call).
const openingUi = { kind: "choice-panel", choiceSet: jobKindChoices } satisfies WidgetUi
const communicationFallbackMessage =
  "応答が中断しました。入力内容は残っています。もう一度送信できます。復旧できない場合だけフォームに切り替えます。"
const formFallbackMessage =
  "自動再試行でも応答できませんでした。入力内容は残したまま、必要なら下のフォームから連絡できます。"
const inquirySentMessage = "送信しました。担当者からの返信をお待ちください。"
const inquiryUndeliveredMessage =
  "申し訳ありません、送信処理は完了しましたが、担当者への通知が届きませんでした。入力内容はそのまま残していますので、もう一度送信をお試しください。お急ぎの場合は satoshi@norikane.studio へ直接ご連絡ください。"
const CHATBOT_SESSION_STORAGE_KEY = "hp-chatbot-session-v2"
const CHATBOT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000
const CHATBOT_PENDING_REQUEST_TTL_MS = 15 * 60 * 1000
const thinkingDelayNoticeMs = 6000
const SCROLL_BOUNDARY_EPSILON_PX = 1
const SCROLL_INDICATOR_FADE_DELAY_MS = 560
const SCROLL_INDICATOR_DESKTOP_FADE_DELAY_MS = SCROLL_INDICATOR_FADE_DELAY_MS * 2
const SCROLL_INDICATOR_HIT_TARGET_PX = 16
const SCROLL_INDICATOR_MIN_THUMB_PX = 28
const SCROLL_INDICATOR_VERTICAL_INSET_PX = 12

type ScrollIndicatorState = {
  isScrollable: boolean
  isScrolling: boolean
  trackHeight: number
  thumbHeight: number
  thumbTop: number
}

type ScrollThumbDragSession = {
  cleanup: () => void
}

const hiddenScrollIndicatorState: ScrollIndicatorState = {
  isScrollable: false,
  isScrolling: false,
  trackHeight: 0,
  thumbHeight: 0,
  thumbTop: 0,
}

type StoredWidgetSession = {
  messages: Array<Omit<WidgetMessage, "createdAt"> & { createdAt: string }>
  clientSessionId?: string
  conversationId?: string
  activeUi: WidgetUi
  customerDisplayName?: string
  inquiryPrefill?: InquiryFormPrefill
  pendingRequest?: StoredPendingRequest
  recoverableRequest?: StoredPendingRequest
  expiresAt: string
}

type StoredPendingRequest = {
  conditionAnswer?: ConditionSubmission
  choiceAnswer?: ChoiceAnswer
  kind: "message" | "edit"
  message: string
  clientUserMessageId: string
  submittedAt: string
  conversationId?: string
  editTargetMessageId?: string
}

function getInitialWidgetSession() {
  return {
    messages: [initialMessage],
    activeUi: openingUi,
  }
}

function removeStoredWidgetSession() {
  try {
    window.localStorage.removeItem(CHATBOT_SESSION_STORAGE_KEY)
  } catch {
    // localStorage may be unavailable in private or restricted contexts.
  }
}

function isStoredPendingRequest(input: unknown): input is StoredPendingRequest {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false
  const pending = input as Partial<StoredPendingRequest>
  if (pending.kind !== "message" && pending.kind !== "edit") return false
  if (typeof pending.message !== "string" || pending.message.trim().length === 0) return false
  if (typeof pending.clientUserMessageId !== "string" || !pending.clientUserMessageId.startsWith("client_msg_")) {
    return false
  }
  if (pending.kind === "edit" && typeof pending.editTargetMessageId !== "string") return false
  const submittedAt = typeof pending.submittedAt === "string" ? new Date(pending.submittedAt).getTime() : Number.NaN
  return Number.isFinite(submittedAt)
}

function isFreshStoredPendingRequest(input: unknown, now = Date.now()): input is StoredPendingRequest {
  if (!isStoredPendingRequest(input)) return false
  const submittedAt = new Date(input.submittedAt).getTime()
  return now - submittedAt <= CHATBOT_PENDING_REQUEST_TTL_MS
}

function persistWidgetSession(input: Omit<StoredWidgetSession, "expiresAt">) {
  try {
    const stored: StoredWidgetSession = {
      ...input,
      expiresAt: new Date(Date.now() + CHATBOT_SESSION_TTL_MS).toISOString(),
    }
    window.localStorage.setItem(CHATBOT_SESSION_STORAGE_KEY, JSON.stringify(stored))
  } catch {
    // localStorage may be unavailable in private or restricted contexts.
  }
}

function normalizeDisplayName(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed ? trimmed : undefined
}

function findScrollableElementInsideShell(target: EventTarget, shell: HTMLElement) {
  if (!(target instanceof Element)) return null
  let element: Element | null = target

  while (element && element !== shell) {
    if (element instanceof HTMLElement) {
      const style = window.getComputedStyle(element)
      const hasScrollableOverflowY =
        /(auto|scroll)/.test(style.overflowY) ||
        element.classList.contains("overflow-y-auto") ||
        element.classList.contains("overflow-y-scroll")
      const canScrollY =
        hasScrollableOverflowY && element.scrollHeight > element.clientHeight + SCROLL_BOUNDARY_EPSILON_PX

      if (canScrollY) {
        return element
      }
    }
    element = element.parentElement
  }

  return null
}

function getScrollableElementForDelta(target: EventTarget, shell: HTMLElement, deltaY: number) {
  const scrollableElement = findScrollableElementInsideShell(target, shell)
  if (!scrollableElement || deltaY === 0) return null
  if (deltaY < 0 && scrollableElement.scrollTop > SCROLL_BOUNDARY_EPSILON_PX) return scrollableElement
  if (
    deltaY > 0 &&
    scrollableElement.scrollTop + scrollableElement.clientHeight <
      scrollableElement.scrollHeight - SCROLL_BOUNDARY_EPSILON_PX
  ) {
    return scrollableElement
  }
  return null
}

function scrollParentForTextareaWheel(target: EventTarget, scrollableElement: HTMLElement, deltaY: number) {
  if (!(target instanceof HTMLTextAreaElement) || target === scrollableElement) return false
  const before = scrollableElement.scrollTop
  scrollableElement.scrollTop += deltaY
  return scrollableElement.scrollTop !== before
}

function getFirstTouch(touches: TouchList) {
  return typeof touches.item === "function" ? touches.item(0) : (touches[0] ?? null)
}

function getConversationScrollIndicatorState(container: HTMLElement, isScrolling: boolean): ScrollIndicatorState {
  const { clientHeight, scrollHeight, scrollTop } = container
  if (clientHeight <= 0 || scrollHeight <= clientHeight + SCROLL_BOUNDARY_EPSILON_PX) {
    return hiddenScrollIndicatorState
  }

  const trackHeight = Math.max(0, clientHeight - SCROLL_INDICATOR_VERTICAL_INSET_PX * 2)
  if (trackHeight <= 0) return hiddenScrollIndicatorState

  const rawThumbHeight = (clientHeight / scrollHeight) * trackHeight
  const thumbHeight = Math.min(trackHeight, Math.max(SCROLL_INDICATOR_MIN_THUMB_PX, Math.round(rawThumbHeight)))
  const maxScrollTop = Math.max(1, scrollHeight - clientHeight)
  const maxThumbTop = Math.max(0, trackHeight - thumbHeight)
  const thumbTop = Math.min(maxThumbTop, Math.max(0, Math.round((scrollTop / maxScrollTop) * maxThumbTop)))

  return {
    isScrollable: true,
    isScrolling,
    trackHeight,
    thumbHeight,
    thumbTop,
  }
}

function getCustomerDisplayNameFromUi(ui: WidgetUi): string | undefined {
  if (ui.kind !== "booking-card") return undefined
  return normalizeDisplayName(ui.completedBooking?.contactName) ?? normalizeDisplayName(ui.bookingPrefill?.contactName)
}

function isCompletedBookingUi(ui: WidgetUi): ui is Extract<WidgetUi, { kind: "booking-card" }> & {
  completedBooking: BookingCompletionSummary
} {
  return ui.kind === "booking-card" && Boolean(ui.completedBooking)
}

function hasEmbeddedCompletedBooking(messages: WidgetMessage[], bookingGroupId: string): boolean {
  return messages.some((message) => {
    const embeddedUi = message.embeddedUi
    return embeddedUi?.kind === "booking-card" && embeddedUi.completedBooking?.bookingGroupId === bookingGroupId
  })
}

function appendCompletedBookingMessage(
  messages: WidgetMessage[],
  ui: Extract<WidgetUi, { kind: "booking-card" }> & { completedBooking: BookingCompletionSummary },
  createdAt = new Date(),
): WidgetMessage[] {
  if (hasEmbeddedCompletedBooking(messages, ui.completedBooking.bookingGroupId)) return messages
  return [
    ...messages,
    {
      id: `booking-summary-${ui.completedBooking.bookingGroupId}`,
      role: "system",
      content: "",
      createdAt,
      embeddedUi: ui,
    },
  ]
}

const assistantNameQuestionPattern = /(名前|なんて呼|どう呼|呼べば|あなた.*誰|誰.*あなた|何者)/u

function isAssistantNameIntroduced(messages: WidgetMessage[]): boolean {
  return messages.some((message, index) => {
    if (message.role !== "assistant" || !message.content.includes("のーちゃん")) return false
    return messages.slice(0, index).some((earlierMessage) => {
      return earlierMessage.role === "user" && assistantNameQuestionPattern.test(earlierMessage.content)
    })
  })
}

function serializeWidgetMessages(messages: WidgetMessage[]): StoredWidgetSession["messages"] {
  return messages.map((message) => ({
    ...(message.id ? { id: message.id } : {}),
    role: message.role,
    content: message.content,
    createdAt: message.createdAt.toISOString(),
    ...(message.choiceAnswer ? { choiceAnswer: message.choiceAnswer } : {}),
    ...(message.embeddedUi ? { embeddedUi: message.embeddedUi } : {}),
  }))
}

function loadStoredWidgetSession(): {
  messages: WidgetMessage[]
  clientSessionId?: string
  conversationId?: string
  activeUi: WidgetUi
  customerDisplayName?: string
  inquiryPrefill?: InquiryFormPrefill
  pendingRequest?: StoredPendingRequest
  recoverableRequest?: StoredPendingRequest
} {
  if (typeof window === "undefined") return getInitialWidgetSession()

  try {
    const raw = window.localStorage.getItem(CHATBOT_SESSION_STORAGE_KEY)
    if (!raw) return getInitialWidgetSession()

    const parsed = JSON.parse(raw) as Partial<StoredWidgetSession>
    if (!parsed.expiresAt || new Date(parsed.expiresAt).getTime() <= Date.now()) {
      removeStoredWidgetSession()
      return getInitialWidgetSession()
    }

    const pendingRequest = isFreshStoredPendingRequest(parsed.pendingRequest) ? parsed.pendingRequest : undefined
    const recoverableRequest = isStoredPendingRequest(parsed.recoverableRequest)
      ? parsed.recoverableRequest
      : isStoredPendingRequest(parsed.pendingRequest)
        ? parsed.pendingRequest
        : undefined
    const messages = Array.isArray(parsed.messages)
      ? parsed.messages
          .filter((message) => message.role && typeof message.content === "string" && message.createdAt)
          .map((message) => ({
            id: typeof message.id === "string" ? message.id : undefined,
            role: message.role,
            content: message.content,
            createdAt: new Date(message.createdAt),
            ...(message.choiceAnswer ? { choiceAnswer: message.choiceAnswer } : {}),
            ...(message.embeddedUi ? { embeddedUi: message.embeddedUi } : {}),
          }))
      : []
    const restoredActiveUi =
      pendingRequest || recoverableRequest
        ? noUi
        : messages.length === 0
          ? openingUi
          : parsed.activeUi ?? noUi
    const restoredMessages =
      messages.length > 0
        ? isCompletedBookingUi(restoredActiveUi)
          ? appendCompletedBookingMessage(messages, restoredActiveUi)
          : messages
        : [initialMessage]
    const messagesWithRecoveryNotice =
      recoverableRequest && !pendingRequest && restoredMessages[restoredMessages.length - 1]?.role !== "system"
        ? [...restoredMessages, { role: "system" as const, content: communicationFallbackMessage, createdAt: new Date() }]
        : restoredMessages

    return {
      messages: messagesWithRecoveryNotice,
      clientSessionId: parsed.clientSessionId,
      conversationId: parsed.conversationId,
      activeUi: isCompletedBookingUi(restoredActiveUi) ? noUi : restoredActiveUi,
      customerDisplayName:
        normalizeDisplayName(parsed.customerDisplayName) ??
        getCustomerDisplayNameFromUi(restoredActiveUi),
      inquiryPrefill: parsed.inquiryPrefill,
      pendingRequest,
      recoverableRequest: pendingRequest ? undefined : recoverableRequest,
    }
  } catch {
    removeStoredWidgetSession()
    return getInitialWidgetSession()
  }
}

function isInteractiveTarget(target: EventTarget | null) {
  return target instanceof Element && Boolean(target.closest("a,button,input,select,textarea"))
}

function createClientUserMessageId() {
  const randomId =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `00000000-0000-4000-8000-${Math.random().toString(16).slice(2, 14).padEnd(12, "0")}`
  return `client_msg_${randomId}`
}

function createClientSessionId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID()
  }

  return `00000000-0000-4000-8000-${Math.random().toString(16).slice(2, 14).padEnd(12, "0")}`
}

function formatProjectLengthMemo(minutes: number | undefined): string | undefined {
  if (minutes === undefined) return undefined
  if (minutes >= 60) {
    const hours = minutes / 60
    return `尺: ${Number.isInteger(hours) ? hours : hours.toFixed(1)}h`
  }
  return `尺: ${formatProjectLengthMinutes(minutes)}`
}

export function WidgetShell({
  displayMode = "floating",
  isDesktopLayout = false,
  onFloatingResizeBy,
  onFloatingResizePointerDown,
  onHeaderPointerDown,
  onMinimize,
  onSidePeekResizeBy,
  onSidePeekResizePointerDown,
  onToggleDisplayMode,
  focusInputOnOpen = false,
}: WidgetShellProps) {
  const shouldReduceMotion = useReducedMotion()
  const chatInputRef = useRef<HTMLTextAreaElement | null>(null)

  // The panel sits at the end of the document, so without this a keyboard or screen reader user
  // who just opened it had to tab past the whole page to reach the input. Only move focus when the
  // customer opened it themselves; doing it on restore would steal focus on page load.
  useEffect(() => {
    if (!focusInputOnOpen) return
    chatInputRef.current?.focus({ preventScroll: true })
  }, [focusInputOnOpen])
  const [isPanelVisible, setIsPanelVisible] = useState(true)
  const [messages, setMessages] = useState<WidgetMessage[]>(() => getInitialWidgetSession().messages)
  const [conversationId, setConversationId] = useState<string | undefined>(undefined)
  const [clientSessionId, setClientSessionId] = useState<string>(() => createClientSessionId())
  const [activeUi, setActiveUi] = useState<WidgetUi>(openingUi)
  const [meetingCardOpen, setMeetingCardOpen] = useState(false)
  const [activeAuditContext, setActiveAuditContext] = useState<ChatbotRenderAuditContext | undefined>(undefined)
  const [customerDisplayName, setCustomerDisplayName] = useState<string | undefined>(undefined)
  const [inquiryPrefill, setInquiryPrefill] = useState<InquiryFormPrefill | undefined>(undefined)
  const [submitting, setSubmitting] = useState(false)
  const [showThinkingDelayNotice, setShowThinkingDelayNotice] = useState(false)
  const [pendingRequest, setPendingRequest] = useState<StoredPendingRequest | undefined>(undefined)
  const [recoverableRequest, setRecoverableRequest] = useState<StoredPendingRequest | undefined>(undefined)
  const [hasRestoredSession, setHasRestoredSession] = useState(false)
  const [isDebugAvailable, setIsDebugAvailable] = useState(false)
  const [isDebugOpen, setIsDebugOpen] = useState(false)
  const [lastDebugRequest, setLastDebugRequest] = useState<ChatbotDebugRequest | undefined>(undefined)
  const activeRequestControllerRef = useRef<AbortController | null>(null)
  const activePendingRequestRef = useRef<StoredPendingRequest | undefined>(undefined)
  const minimizeTimerRef = useRef<number | null>(null)
  const pendingRecoveryStartedRef = useRef(false)
  const restoredPendingRequestRef = useRef<StoredPendingRequest | undefined>(undefined)
  const shellRef = useRef<HTMLElement | null>(null)
  const shellTouchYRef = useRef<number | null>(null)
  const scrollIndicatorFrameRef = useRef<number | null>(null)
  const scrollIndicatorFadeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const scrollThumbDragSessionRef = useRef<ScrollThumbDragSession | null>(null)
  const browserAuditEventIdsRef = useRef(new Map<string, string>())
  const sentBrowserAuditKeysRef = useRef(new Set<string>())
  const [scrollIndicator, setScrollIndicator] = useState<ScrollIndicatorState>(hiddenScrollIndicatorState)
  const [isScrollThumbDragging, setIsScrollThumbDragging] = useState(false)
  const conversationContentKey = [
    messages
      .map((message) => `${message.id ?? ""}:${message.role}:${message.createdAt.toISOString()}:${message.content}`)
      .join("|"),
    activeUi.kind,
    submitting ? "submitting" : "idle",
    showThinkingDelayNotice ? "delay" : "normal",
    displayMode,
  ].join("::")
  const {
    containerRef: conversationScrollRef,
    handleScroll: handleConversationScroll,
    shouldShowLatestButton,
    scrollToLatest,
  } = useConversationScroll(conversationContentKey)

  const updateScrollIndicator = useCallback(
    (isScrolling: boolean) => {
      const container = conversationScrollRef.current
      if (!container) {
        setScrollIndicator(hiddenScrollIndicatorState)
        return
      }
      setScrollIndicator(getConversationScrollIndicatorState(container, isScrolling))
    },
    [conversationScrollRef],
  )

  const scheduleScrollIndicatorUpdate = useCallback(
    (isScrolling: boolean) => {
      if (scrollIndicatorFrameRef.current !== null) {
        window.cancelAnimationFrame(scrollIndicatorFrameRef.current)
      }
      scrollIndicatorFrameRef.current = window.requestAnimationFrame(() => {
        scrollIndicatorFrameRef.current = null
        updateScrollIndicator(isScrolling)
      })
    },
    [updateScrollIndicator],
  )

  const showScrollIndicatorDuringScroll = useCallback(() => {
    if (scrollIndicatorFadeTimerRef.current !== null) {
      clearTimeout(scrollIndicatorFadeTimerRef.current)
    }
    scheduleScrollIndicatorUpdate(true)
    scrollIndicatorFadeTimerRef.current = setTimeout(() => {
      scrollIndicatorFadeTimerRef.current = null
      scheduleScrollIndicatorUpdate(false)
    }, isDesktopLayout ? SCROLL_INDICATOR_DESKTOP_FADE_DELAY_MS : SCROLL_INDICATOR_FADE_DELAY_MS)
  }, [isDesktopLayout, scheduleScrollIndicatorUpdate])

  const handleConversationScrollWithIndicator = useCallback(
    () => {
      handleConversationScroll()
      showScrollIndicatorDuringScroll()
    },
    [handleConversationScroll, showScrollIndicatorDuringScroll],
  )

  const handleScrollIndicatorPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0) return
      const container = conversationScrollRef.current
      if (!container || !scrollIndicator.isScrollable) return

      const maxScrollTop = Math.max(1, container.scrollHeight - container.clientHeight)
      const maxThumbTop = Math.max(0, scrollIndicator.trackHeight - scrollIndicator.thumbHeight)
      if (maxThumbTop <= 0) return

      event.preventDefault()
      event.stopPropagation()
      scrollThumbDragSessionRef.current?.cleanup()

      const captureTarget = event.currentTarget
      const pointerId = event.pointerId
      const startClientY = event.clientY
      const startScrollTop = container.scrollTop
      let hasCleanedUp = false

      const moveConversationToClientY = (clientY: number) => {
        const nextScrollTop = Math.min(
          maxScrollTop,
          Math.max(0, startScrollTop + ((clientY - startClientY) / maxThumbTop) * maxScrollTop),
        )
        container.scrollTop = nextScrollTop
        scheduleScrollIndicatorUpdate(true)
        handleConversationScroll()
      }

      const cleanup = () => {
        if (hasCleanedUp) return
        hasCleanedUp = true
        scrollThumbDragSessionRef.current = null
        setIsScrollThumbDragging(false)
        window.removeEventListener("pointermove", handlePointerMove, true)
        window.removeEventListener("pointerup", handlePointerEnd, true)
        window.removeEventListener("pointercancel", handlePointerEnd, true)
        window.removeEventListener("blur", cleanup)
        document.removeEventListener("visibilitychange", handleVisibilityChange)
        captureTarget.removeEventListener("pointerup", handlePointerEnd, true)
        captureTarget.removeEventListener("pointercancel", handlePointerEnd, true)
        captureTarget.removeEventListener("lostpointercapture", cleanup)
        try {
          if (captureTarget.hasPointerCapture?.(pointerId)) {
            captureTarget.releasePointerCapture(pointerId)
          }
        } catch {
          // The pointer may already have been released by the browser.
        }
        showScrollIndicatorDuringScroll()
      }

      const handlePointerMove = (pointerEvent: PointerEvent) => {
        if (pointerEvent.pointerId !== pointerId) return
        pointerEvent.preventDefault()
        moveConversationToClientY(pointerEvent.clientY)
      }

      const handlePointerEnd = (pointerEvent: PointerEvent) => {
        if (pointerEvent.pointerId !== pointerId && pointerEvent.pointerType !== "mouse") return
        cleanup()
      }

      const handleVisibilityChange = () => {
        if (document.visibilityState === "hidden") cleanup()
      }

      scrollThumbDragSessionRef.current = { cleanup }
      setIsScrollThumbDragging(true)
      scheduleScrollIndicatorUpdate(true)
      window.addEventListener("pointermove", handlePointerMove, true)
      window.addEventListener("pointerup", handlePointerEnd, true)
      window.addEventListener("pointercancel", handlePointerEnd, true)
      window.addEventListener("blur", cleanup)
      document.addEventListener("visibilitychange", handleVisibilityChange)
      captureTarget.addEventListener("pointerup", handlePointerEnd, true)
      captureTarget.addEventListener("pointercancel", handlePointerEnd, true)
      captureTarget.addEventListener("lostpointercapture", cleanup)
      try {
        captureTarget.setPointerCapture?.(pointerId)
      } catch {
        // Capture can fail if the browser has already ended the pointer.
      }
    },
    [
      conversationScrollRef,
      handleConversationScroll,
      scheduleScrollIndicatorUpdate,
      scrollIndicator.isScrollable,
      scrollIndicator.thumbHeight,
      scrollIndicator.trackHeight,
      showScrollIndicatorDuringScroll,
    ],
  )

  const appendMessage = (message: WidgetMessage) => {
    setMessages((currentMessages) => [...currentMessages, message])
  }

  const rememberResponseContext = (payload: {
    ui: WidgetUi
    customerDisplayName?: string
    inquiryPrefill?: InquiryFormPrefill
  }) => {
    const nextCustomerDisplayName =
      normalizeDisplayName(payload.customerDisplayName) ?? getCustomerDisplayNameFromUi(payload.ui)
    if (nextCustomerDisplayName) {
      setCustomerDisplayName(nextCustomerDisplayName)
    }
    if (payload.inquiryPrefill) {
      setInquiryPrefill(payload.inquiryPrefill)
    }
  }

  const rememberResponseAuditContext = (payload: {
    requestId?: string
    tier: ChatbotRenderAuditContext["tier"]
  }) => {
    setActiveAuditContext(payload.requestId
      ? {
          correlationId: payload.requestId,
          tier: payload.tier,
          responseReceivedAt: performance.now(),
        }
      : undefined)
  }

  useEffect(() => {
    if (!submitting) return

    const timeoutId = window.setTimeout(() => {
      setShowThinkingDelayNotice(true)
    }, thinkingDelayNoticeMs)

    return () => window.clearTimeout(timeoutId)
  }, [submitting])

  useEffect(() => {
    const storedSession = loadStoredWidgetSession()
    /* eslint-disable react-hooks/set-state-in-effect -- localStorage restore must run after hydration before the first save. */
    setMessages(storedSession.messages)
    if (storedSession.clientSessionId) {
      setClientSessionId(storedSession.clientSessionId)
    }
    setConversationId(storedSession.conversationId)
    setActiveUi(storedSession.activeUi)
    setCustomerDisplayName(storedSession.customerDisplayName)
    setInquiryPrefill(storedSession.inquiryPrefill)
    restoredPendingRequestRef.current = storedSession.pendingRequest
    activePendingRequestRef.current = storedSession.pendingRequest
    setPendingRequest(storedSession.pendingRequest)
    setRecoverableRequest(storedSession.recoverableRequest)
    setHasRestoredSession(true)
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [])

  useEffect(() => {
    const available = isLocalChatbotDebugHost(window.location.hostname)
    // eslint-disable-next-line react-hooks/set-state-in-effect -- debug availability is a browser-only hydration boundary.
    setIsDebugAvailable(available)
    if (!available) return undefined

    if (shouldAutoOpenChatbotDebug(window.location)) {
      setIsDebugOpen(true)
    }

    const handleDebugShortcut = (event: globalThis.KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || !event.shiftKey || event.key.toLowerCase() !== "d") return
      event.preventDefault()
      setIsDebugOpen((current) => !current)
    }
    window.addEventListener("keydown", handleDebugShortcut)
    return () => window.removeEventListener("keydown", handleDebugShortcut)
  }, [])

  useEffect(() => {
    if (!hasRestoredSession) return

    persistWidgetSession({
      messages: serializeWidgetMessages(messages),
      clientSessionId,
      conversationId,
      activeUi,
      ...(customerDisplayName ? { customerDisplayName } : {}),
      ...(inquiryPrefill ? { inquiryPrefill } : {}),
      ...(pendingRequest ? { pendingRequest } : {}),
      ...(recoverableRequest ? { recoverableRequest } : {}),
    })
  }, [activeUi, clientSessionId, conversationId, customerDisplayName, hasRestoredSession, inquiryPrefill, messages, pendingRequest, recoverableRequest])

  const recoverPendingRequest = async (pending: StoredPendingRequest, controller: AbortController) => {
    const debugStartedAt = Date.now()
    // Reuse the original idempotency key. If the first request never reached the server,
    // this retry claims that key; if it did, the server waits for or replays its result.
    const recoveryClientUserMessageId = pending.clientUserMessageId
    const restoreAgeMs = Date.now() - new Date(pending.submittedAt).getTime()
    console.warn("[CHATBOT_WIDGET_PENDING_RECOVERY]", {
      event: "chatbot_widget_pending_recovery",
      kind: pending.kind,
      restoreAgeMs,
      hasConversationId: Boolean(pending.conversationId ?? conversationId),
      activeUiKind: activeUi.kind,
      displayMode,
    })

    try {
      const payload = await submitChatbotMessage(
        {
          message: pending.message,
          conditionAnswer: pending.conditionAnswer,
          conversationId: pending.conversationId ?? conversationId,
          clientUserMessageId: recoveryClientUserMessageId,
          clientSessionId,
          pendingRequestKind: pending.kind,
          ...(pending.kind === "edit"
            ? {
                editTargetMessageId: pending.editTargetMessageId,
                recoverClientUserMessageId: pending.clientUserMessageId,
              }
            : { recoverClientUserMessageId: pending.clientUserMessageId }),
        },
        { signal: controller.signal },
      )
      if (controller.signal.aborted) return
      setConversationId(payload.conversationId)
      setMessages((currentMessages) => {
        const submittedUserMessage = payload.userMessage ?? {
          id: recoveryClientUserMessageId,
          role: "user" as const,
          content: pending.message,
          createdAt: new Date().toISOString(),
        }
        const targetIds = [pending.clientUserMessageId, pending.editTargetMessageId, submittedUserMessage.id]
          .filter((id): id is string => Boolean(id))
        const targetIndex = currentMessages.findIndex(
          (message) => message.role === "user" && targetIds.includes(message.id ?? ""),
        )
        const userMessage: WidgetMessage = {
          choiceAnswer: pending.choiceAnswer,
          id: submittedUserMessage.id,
          role: submittedUserMessage.role,
          content: submittedUserMessage.content,
          createdAt: new Date(submittedUserMessage.createdAt),
        }
        const assistantMessage: WidgetMessage = {
          id: payload.assistantMessage.id,
          role: payload.assistantMessage.role,
          content: payload.assistantMessage.content,
          createdAt: new Date(payload.assistantMessage.createdAt),
        }
        const nextMessages =
          targetIndex >= 0
            ? [...currentMessages.slice(0, targetIndex), userMessage, assistantMessage]
            : [...currentMessages, userMessage, assistantMessage]
        persistWidgetSession({
          messages: serializeWidgetMessages(nextMessages),
          clientSessionId,
          conversationId: payload.conversationId,
          activeUi: payload.ui,
        })
        return nextMessages
      })
      setActiveUi(payload.ui)
      rememberResponseContext(payload)
      rememberResponseAuditContext(payload)
      setRecoverableRequest(undefined)
      setLastDebugRequest({
        operation: "message-recovery",
        outcome: "success",
        completedAt: new Date().toISOString(),
        durationMs: Date.now() - debugStartedAt,
        requestId: payload.requestId,
        tier: payload.tier,
        audit: payload.auditDebug,
      })
    } catch (error) {
      if (isChatbotRequestCancelledError(error)) {
        setLastDebugRequest({
          operation: "message-recovery",
          outcome: "cancelled",
          completedAt: new Date().toISOString(),
          durationMs: Date.now() - debugStartedAt,
        })
        return
      }
      if (isChatbotOperationError(error)) {
        console.warn("[CHATBOT_WIDGET_FAILURE]", {
          event: "chatbot_widget_failure",
          operation: error.operation,
          requestId: error.requestId,
          stage: error.stage,
          status: error.status,
          retryable: error.retryable,
          fallback: error.fallback,
          hasConversationId: Boolean(pending.conversationId ?? conversationId),
          activeUiKind: activeUi.kind,
          recoveredPendingRequest: true,
        })
        setLastDebugRequest(debugFailureRequest("message-recovery", error, debugStartedAt))
      } else {
        setLastDebugRequest(debugUnknownFailureRequest("message-recovery", debugStartedAt))
      }
      appendMessage({
        role: "system",
        content: communicationFallbackMessage,
        createdAt: new Date(),
      })
      setActiveUi(noUi)
      persistWidgetSession({
        messages: serializeWidgetMessages(messages),
        clientSessionId,
        conversationId: pending.conversationId ?? conversationId,
        activeUi: noUi,
        ...(customerDisplayName ? { customerDisplayName } : {}),
        ...(inquiryPrefill ? { inquiryPrefill } : {}),
        recoverableRequest: pending,
      })
      setRecoverableRequest(pending)
    } finally {
      finishRequest(controller)
    }
  }

  useEffect(() => {
    const restoredPendingRequest = restoredPendingRequestRef.current
    if (!hasRestoredSession || !restoredPendingRequest || pendingRecoveryStartedRef.current) return
    pendingRecoveryStartedRef.current = true
    restoredPendingRequestRef.current = undefined
    const controller = new AbortController()
    activeRequestControllerRef.current = controller
    setShowThinkingDelayNotice(false)
    setSubmitting(true)
    void recoverPendingRequest(restoredPendingRequest, controller)
    // recoverPendingRequest is intentionally guarded by restoredPendingRequestRef so it runs once per restored snapshot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clientSessionId, conversationId, displayMode, hasRestoredSession])

  useEffect(() => {
    return () => {
      activeRequestControllerRef.current?.abort()
      if (minimizeTimerRef.current !== null) {
        window.clearTimeout(minimizeTimerRef.current)
      }
    }
  }, [])

  const handleMinimize = () => {
    setIsPanelVisible(false)
    minimizeTimerRef.current = window.setTimeout(onMinimize, shouldReduceMotion ? 200 : 500)
  }

  const finishRequest = (controller: AbortController) => {
    if (activeRequestControllerRef.current !== controller) return
    activeRequestControllerRef.current = null
    activePendingRequestRef.current = undefined
    setPendingRequest(undefined)
    setShowThinkingDelayNotice(false)
    setSubmitting(false)
  }

  const handleStop = () => {
    const controller = activeRequestControllerRef.current
    if (!controller) return
    const interruptedRequest = activePendingRequestRef.current ?? pendingRequest ?? recoverableRequest
    controller.abort()
    activeRequestControllerRef.current = null
    activePendingRequestRef.current = undefined
    setPendingRequest(undefined)
    if (interruptedRequest) {
      persistWidgetSession({
        messages: serializeWidgetMessages(messages),
        clientSessionId,
        conversationId: interruptedRequest.conversationId ?? conversationId,
        activeUi: noUi,
        ...(customerDisplayName ? { customerDisplayName } : {}),
        ...(inquiryPrefill ? { inquiryPrefill } : {}),
        recoverableRequest: interruptedRequest,
      })
      setRecoverableRequest(interruptedRequest)
    }
    setShowThinkingDelayNotice(false)
    setSubmitting(false)
  }

  const handleSubmit = async (text: string, choiceAnswer?: ChoiceAnswer, conditionAnswer?: ConditionSubmission) => {
    if (submitting || activeRequestControllerRef.current || recoverableRequest) return
    const debugStartedAt = Date.now()
    const controller = new AbortController()
    activeRequestControllerRef.current = controller
    const createdAt = new Date()
    const clientUserMessageId = createClientUserMessageId()
    const nextPendingRequest: StoredPendingRequest = {
      kind: "message",
      choiceAnswer,
      conditionAnswer,
      message: text,
      clientUserMessageId,
      submittedAt: createdAt.toISOString(),
      ...(conversationId ? { conversationId } : {}),
    }
    activePendingRequestRef.current = nextPendingRequest
    setPendingRequest(nextPendingRequest)
    setRecoverableRequest(undefined)
    setMessages((currentMessages) => {
      const nextMessages = [
        ...currentMessages,
        { id: clientUserMessageId, role: "user" as const, content: text, createdAt, choiceAnswer },
      ]
      persistWidgetSession({
        messages: serializeWidgetMessages(nextMessages),
        clientSessionId,
        conversationId,
        activeUi: noUi,
        pendingRequest: nextPendingRequest,
      })
      return nextMessages
    })
    setActiveUi(noUi)
    setShowThinkingDelayNotice(false)
    setSubmitting(true)

    try {
      const payload = await submitChatbotMessage(
        { message: text, conversationId, clientUserMessageId, clientSessionId, conditionAnswer },
        { signal: controller.signal },
      )
      if (controller.signal.aborted) return
      setConversationId(payload.conversationId)
      const submittedUserMessage = payload.userMessage
      if (submittedUserMessage) {
        setMessages((currentMessages) =>
          currentMessages.map((message) =>
            message.id === clientUserMessageId
              ? {
                  choiceAnswer,
                  id: submittedUserMessage.id,
                  role: submittedUserMessage.role,
                  content: submittedUserMessage.content,
                  createdAt: new Date(submittedUserMessage.createdAt),
                }
              : message,
          ),
        )
      }
      const nextActiveUi = payload.ui
      setMessages((currentMessages) => {
        const nextMessages = [
          ...currentMessages,
          {
            id: payload.assistantMessage.id,
            role: payload.assistantMessage.role,
            content: payload.assistantMessage.content,
            createdAt: new Date(payload.assistantMessage.createdAt),
          },
        ]
        persistWidgetSession({
          messages: serializeWidgetMessages(nextMessages),
          clientSessionId,
          conversationId: payload.conversationId,
          activeUi: nextActiveUi,
        })
        return nextMessages
      })
      setActiveUi(nextActiveUi)
      rememberResponseContext(payload)
      rememberResponseAuditContext(payload)
      setRecoverableRequest(undefined)
      setLastDebugRequest({
        operation: "message",
        outcome: "success",
        completedAt: new Date().toISOString(),
        durationMs: Date.now() - debugStartedAt,
        requestId: payload.requestId,
        tier: payload.tier,
        audit: payload.auditDebug,
      })
    } catch (error) {
      if (isChatbotRequestCancelledError(error)) {
        setLastDebugRequest({
          operation: "message",
          outcome: "cancelled",
          completedAt: new Date().toISOString(),
          durationMs: Date.now() - debugStartedAt,
        })
        return
      }
      if (isChatbotOperationError(error)) {
        console.warn("[CHATBOT_WIDGET_FAILURE]", {
          event: "chatbot_widget_failure",
          operation: error.operation,
          requestId: error.requestId,
          stage: error.stage,
          status: error.status,
          retryable: error.retryable,
          fallback: error.fallback,
          hasConversationId: Boolean(conversationId),
          activeUiKind: activeUi.kind,
        })
        setLastDebugRequest(debugFailureRequest("message", error, debugStartedAt))
      } else {
        setLastDebugRequest(debugUnknownFailureRequest("message", debugStartedAt))
      }
      appendMessage({
        role: "system",
        content: communicationFallbackMessage,
        createdAt: new Date(),
      })
      setActiveUi(noUi)
      persistWidgetSession({
        messages: serializeWidgetMessages(messages),
        clientSessionId,
        conversationId: nextPendingRequest.conversationId ?? conversationId,
        activeUi: noUi,
        ...(customerDisplayName ? { customerDisplayName } : {}),
        ...(inquiryPrefill ? { inquiryPrefill } : {}),
        recoverableRequest: nextPendingRequest,
      })
      setRecoverableRequest(nextPendingRequest)
    } finally {
      finishRequest(controller)
    }
  }

  const resolveLegacyChoiceAnswer = async (index: number): Promise<ChoiceAnswer | undefined> => {
    const message = messages[index]
    const previous = messages[index - 1]
    const panel = previous?.role === "assistant" && previous.embeddedUi?.kind === "choice-panel"
      ? previous.embeddedUi.choiceSet
      : !messages.slice(0, index).some((item) => item.role === "user") ? openingUi.choiceSet : undefined
    const localAnswer = panel ? matchChoiceAnswer(panel, message.content) : undefined
    if (localAnswer) return localAnswer
    if (!conversationId || !message.id) return undefined
    const response = await fetch("/api/chatbot/edit-choice", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ conversationId, messageId: message.id }),
    })
    if (!response.ok) return undefined
    const payload = await response.json() as { choiceAnswer?: ChoiceAnswer | null }
    return payload.choiceAnswer ? matchChoiceAnswer(payload.choiceAnswer.choiceSet, message.content) : undefined
  }

  const handleEditMessage = async (messageId: string, newText: string, choiceAnswer?: ChoiceAnswer) => {
    const targetIndex = messages.findIndex((message) => message.id === messageId && message.role === "user")
    const trimmedText = newText.trim()
    if (targetIndex === -1 || !trimmedText || submitting || activeRequestControllerRef.current || recoverableRequest) return
    const debugStartedAt = Date.now()
    const controller = new AbortController()
    activeRequestControllerRef.current = controller
    const optimisticCreatedAt = new Date()
    const clientUserMessageId = createClientUserMessageId()
    const nextPendingRequest: StoredPendingRequest = {
      kind: "edit",
      choiceAnswer,
      message: trimmedText,
      clientUserMessageId,
      editTargetMessageId: messageId,
      submittedAt: optimisticCreatedAt.toISOString(),
      ...(conversationId ? { conversationId } : {}),
    }
    activePendingRequestRef.current = nextPendingRequest
    setPendingRequest(nextPendingRequest)
    setRecoverableRequest(undefined)

    setMessages((currentMessages) => {
      const currentTargetIndex = currentMessages.findIndex(
        (message) => message.id === messageId && message.role === "user",
      )
      const truncateIndex = currentTargetIndex === -1 ? Math.min(targetIndex, currentMessages.length) : currentTargetIndex
      const nextMessages = [
        ...currentMessages.slice(0, truncateIndex),
        { id: messageId, role: "user" as const, content: trimmedText, createdAt: optimisticCreatedAt, choiceAnswer },
      ]
      persistWidgetSession({
        messages: serializeWidgetMessages(nextMessages),
        clientSessionId,
        conversationId,
        activeUi: noUi,
        pendingRequest: nextPendingRequest,
      })
      return nextMessages
    })
    setActiveUi(noUi)
    setShowThinkingDelayNotice(false)
    setSubmitting(true)

    try {
      const payload = await submitChatbotMessage(
        { message: trimmedText, conversationId, editTargetMessageId: messageId, clientUserMessageId, clientSessionId },
        { signal: controller.signal },
      )
      if (controller.signal.aborted) return
      setConversationId(payload.conversationId)
      setMessages((currentMessages) => {
        const userMessage = payload.userMessage ?? {
          id: messageId,
          role: "user" as const,
          content: trimmedText,
          createdAt: optimisticCreatedAt.toISOString(),
        }
        const currentTargetIndex = currentMessages.findIndex(
          (message) =>
            message.role === "user" &&
            (message.id === messageId || message.id === userMessage.id),
        )
        const truncateIndex = currentTargetIndex === -1 ? Math.min(targetIndex, currentMessages.length) : currentTargetIndex
        const nextMessages = [
          ...currentMessages.slice(0, truncateIndex),
          {
            choiceAnswer,
            id: userMessage.id,
            role: userMessage.role,
            content: userMessage.content,
            createdAt: new Date(userMessage.createdAt),
          },
          {
            id: payload.assistantMessage.id,
            role: payload.assistantMessage.role,
            content: payload.assistantMessage.content,
            createdAt: new Date(payload.assistantMessage.createdAt),
          },
        ]
        persistWidgetSession({
          messages: serializeWidgetMessages(nextMessages),
          clientSessionId,
          conversationId: payload.conversationId,
          activeUi: payload.ui,
        })
        return nextMessages
      })
      setActiveUi(payload.ui)
      rememberResponseContext(payload)
      rememberResponseAuditContext(payload)
      setRecoverableRequest(undefined)
      setLastDebugRequest({
        operation: "message-edit",
        outcome: "success",
        completedAt: new Date().toISOString(),
        durationMs: Date.now() - debugStartedAt,
        requestId: payload.requestId,
        tier: payload.tier,
        audit: payload.auditDebug,
      })
    } catch (error) {
      if (isChatbotRequestCancelledError(error)) {
        setLastDebugRequest({
          operation: "message-edit",
          outcome: "cancelled",
          completedAt: new Date().toISOString(),
          durationMs: Date.now() - debugStartedAt,
        })
        return
      }
      if (isChatbotOperationError(error)) {
        console.warn("[CHATBOT_WIDGET_FAILURE]", {
          event: "chatbot_widget_failure",
          operation: error.operation,
          status: error.status,
          retryable: error.retryable,
          fallback: error.fallback,
          hasConversationId: Boolean(conversationId),
          activeUiKind: activeUi.kind,
        })
        setLastDebugRequest(debugFailureRequest("message-edit", error, debugStartedAt))
      } else {
        setLastDebugRequest(debugUnknownFailureRequest("message-edit", debugStartedAt))
      }
      appendMessage({
        role: "system",
        content: communicationFallbackMessage,
        createdAt: new Date(),
      })
      setActiveUi(noUi)
      persistWidgetSession({
        messages: serializeWidgetMessages(messages),
        clientSessionId,
        conversationId: nextPendingRequest.conversationId ?? conversationId,
        activeUi: noUi,
        ...(customerDisplayName ? { customerDisplayName } : {}),
        ...(inquiryPrefill ? { inquiryPrefill } : {}),
        recoverableRequest: nextPendingRequest,
      })
      setRecoverableRequest(nextPendingRequest)
    } finally {
      finishRequest(controller)
    }
  }

  const handleRecoverableRetry = () => {
    if (!recoverableRequest || submitting || activeRequestControllerRef.current) return
    persistWidgetSession({
      messages: serializeWidgetMessages(messages),
      clientSessionId,
      conversationId: recoverableRequest.conversationId ?? conversationId,
      activeUi: noUi,
      ...(customerDisplayName ? { customerDisplayName } : {}),
      ...(inquiryPrefill ? { inquiryPrefill } : {}),
      pendingRequest: recoverableRequest,
    })
    activePendingRequestRef.current = recoverableRequest
    setPendingRequest(recoverableRequest)
    setRecoverableRequest(undefined)
    const controller = new AbortController()
    activeRequestControllerRef.current = controller
    setShowThinkingDelayNotice(false)
    setSubmitting(true)
    void recoverPendingRequest(recoverableRequest, controller)
  }

  const handleRecoverableFormFallback = () => {
    if (!recoverableRequest || submitting) return
    const nextClientSessionId = createClientSessionId()
    const nextActiveUi: WidgetUi = { kind: "tier3-inquiry-form", prefill: inquiryPrefill }
    const nextMessages = [
      ...messages,
      { role: "system" as const, content: formFallbackMessage, createdAt: new Date() },
    ]
    activePendingRequestRef.current = undefined
    setPendingRequest(undefined)
    setRecoverableRequest(undefined)
    setClientSessionId(nextClientSessionId)
    setConversationId(undefined)
    setMessages(nextMessages)
    setActiveUi(nextActiveUi)
    persistWidgetSession({
      messages: serializeWidgetMessages(nextMessages),
      clientSessionId: nextClientSessionId,
      activeUi: nextActiveUi,
      ...(customerDisplayName ? { customerDisplayName } : {}),
      ...(inquiryPrefill ? { inquiryPrefill } : {}),
    })
  }

  const handleInquirySubmit = async (input: Omit<SubmitInquiryInput, "conversationId">) => {
    const debugStartedAt = Date.now()
    const nextCustomerDisplayName = normalizeDisplayName(input.name)
    if (nextCustomerDisplayName) {
      setCustomerDisplayName(nextCustomerDisplayName)
    }
    try {
      const { delivered } = await submitChatbotInquiry({ ...input, conversationId })
      if (!delivered) {
        // The request succeeded but nothing reached the operator, so telling the customer to
        // wait for a reply would leave the inquiry silently lost.
        appendMessage({
          role: "system",
          content: inquiryUndeliveredMessage,
          createdAt: new Date(),
        })
        setActiveUi({ kind: "tier3-inquiry-form", prefill: inquiryPrefill })
        setLastDebugRequest({
          operation: "inquiry",
          outcome: "failure",
          completedAt: new Date().toISOString(),
          durationMs: Date.now() - debugStartedAt,
          stage: "notification-send",
          retryable: true,
        })
        return
      }
      appendMessage({
        role: "assistant",
        content: inquirySentMessage,
        createdAt: new Date(),
      })
      setActiveUi(noUi)
      setLastDebugRequest({
        operation: "inquiry",
        outcome: "success",
        completedAt: new Date().toISOString(),
        durationMs: Date.now() - debugStartedAt,
      })
    } catch {
      appendMessage({
        role: "system",
        content: communicationFallbackMessage,
        createdAt: new Date(),
      })
      setActiveUi({ kind: "tier3-inquiry-form", prefill: inquiryPrefill })
      setLastDebugRequest(debugUnknownFailureRequest("inquiry", debugStartedAt))
    }
  }

  const handleMeetingBooked = (content: string) => {
    setMeetingCardOpen(false)
    appendMessage({ role: "system", content, createdAt: new Date() })
  }

  const handleBookingCompleted = (booking: BookingCompletionSummary) => {
    if (activeUi.kind !== "booking-card") return
    setLastDebugRequest({
      operation: "booking-completed",
      outcome: "success",
      completedAt: new Date().toISOString(),
    })
    const nextCustomerDisplayName = normalizeDisplayName(booking.contactName)
    if (nextCustomerDisplayName) {
      setCustomerDisplayName(nextCustomerDisplayName)
    }
    const completedBookingUi = {
      ...activeUi,
      completedBooking: booking,
    } satisfies Extract<WidgetUi, { kind: "booking-card" }>
    setMessages((currentMessages) => {
      const nextMessages = appendCompletedBookingMessage(currentMessages, completedBookingUi)
      persistWidgetSession({
        messages: serializeWidgetMessages(nextMessages),
        clientSessionId,
        conversationId,
        activeUi: noUi,
        ...(nextCustomerDisplayName
          ? { customerDisplayName: nextCustomerDisplayName }
          : customerDisplayName
            ? { customerDisplayName }
            : {}),
      })
      return nextMessages
    })
    setActiveUi(noUi)
  }

  const isSidePeek = isDesktopLayout && displayMode === "side-peek"
  const isFloating = isDesktopLayout && displayMode === "floating"
  const isFullScreen = !isDesktopLayout && displayMode === "full-screen"
  const assistantDisplayName = isAssistantNameIntroduced(messages) ? "のーちゃん" : "AI アシスタント"

  useEffect(() => {
    if (!activeAuditContext || !conversationId) return
    const eventNames = [
      ...(customerDisplayName ? ["customer_display_name_applied" as const] : []),
      ...(assistantDisplayName === "のーちゃん" ? ["assistant_display_name_applied" as const] : []),
    ]
    const durationMs = Math.max(
      0,
      Math.min(180_000, Math.round(performance.now() - activeAuditContext.responseReceivedAt)),
    )
    eventNames.forEach((eventName) => {
      const auditKey = `${activeAuditContext.correlationId}:${eventName}`
      if (sentBrowserAuditKeysRef.current.has(auditKey)) return
      sentBrowserAuditKeysRef.current.add(auditKey)
      const eventId = browserAuditEventIdsRef.current.get(auditKey) ?? createChatbotBrowserAuditEventId()
      browserAuditEventIdsRef.current.set(auditKey, eventId)
      void postChatbotBrowserAuditEvent({
        schemaVersion: "1",
        eventId,
        eventName,
        correlationId: activeAuditContext.correlationId,
        conversationId,
        result: "success",
        tier: activeAuditContext.tier,
        uiKind: activeUi.kind,
        phase: "render",
        durationMs,
        stageTimings: { reactCommit: durationMs },
      }).catch((error) => {
        console.warn("[CHATBOT_BROWSER_AUDIT_FAILURE]", {
          event: eventName,
          errorCode: error instanceof Error ? error.message : "unknown",
        })
      })
    })
  }, [activeAuditContext, activeUi.kind, assistantDisplayName, conversationId, customerDisplayName])
  const shellSizeClassName = isDesktopLayout
    ? "h-full w-full max-w-none rounded-[var(--hp-radius)]"
    : isFullScreen
      ? "h-[100dvh] w-screen max-w-none rounded-none pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)]"
      : "h-[min(560px,calc(100dvh-2rem))] w-full max-w-[384px] rounded-t-[var(--hp-radius)] md:rounded-[var(--hp-radius)]"

  const handleHeaderPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (!isFloating || isInteractiveTarget(event.target)) return
    onHeaderPointerDown?.(event)
  }

  const handleFloatingResizeKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!isFloating) return
    const deltas: Record<string, [number, number]> = {
      ArrowUp: [0, -KEYBOARD_RESIZE_STEP],
      ArrowDown: [0, KEYBOARD_RESIZE_STEP],
      ArrowLeft: [-KEYBOARD_RESIZE_STEP, 0],
      ArrowRight: [KEYBOARD_RESIZE_STEP, 0],
    }
    const delta = deltas[event.key]
    if (!delta) return
    event.preventDefault()
    onFloatingResizeBy?.(delta[0], delta[1])
  }

  const handleSidePeekResizeKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!isSidePeek) return
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return
    event.preventDefault()
    onSidePeekResizeBy?.(event.key === "ArrowLeft" ? KEYBOARD_RESIZE_STEP : -KEYBOARD_RESIZE_STEP)
  }

  const stopShellEventPropagation = (event: { stopPropagation: () => void }) => {
    event.stopPropagation()
  }

  useEffect(() => {
    const shell = shellRef.current
    if (!shell) return undefined

    const handleWheel = (event: WheelEvent) => {
      event.stopPropagation()
      const scrollableElement = getScrollableElementForDelta(event.target ?? shell, shell, event.deltaY)
      if (scrollableElement) {
        if (scrollParentForTextareaWheel(event.target ?? shell, scrollableElement, event.deltaY)) {
          event.preventDefault()
        }
        return
      }
      if (!scrollableElement) {
        event.preventDefault()
      }
    }
    const handleTouchStart = (event: TouchEvent) => {
      event.stopPropagation()
      shellTouchYRef.current = getFirstTouch(event.touches)?.clientY ?? null
    }
    const handleTouchMove = (event: TouchEvent) => {
      event.stopPropagation()
      const currentY = getFirstTouch(event.touches)?.clientY ?? null
      const previousY = shellTouchYRef.current
      shellTouchYRef.current = currentY
      if (currentY === null || previousY === null) return

      const deltaY = previousY - currentY
      if (!getScrollableElementForDelta(event.target ?? shell, shell, deltaY)) {
        event.preventDefault()
      }
    }
    const handleTouchEnd = (event: TouchEvent) => {
      event.stopPropagation()
      shellTouchYRef.current = null
    }

    shell.addEventListener("wheel", handleWheel, { passive: false })
    shell.addEventListener("touchstart", handleTouchStart, { passive: true })
    shell.addEventListener("touchmove", handleTouchMove, { passive: false })
    shell.addEventListener("touchend", handleTouchEnd, { passive: true })
    shell.addEventListener("touchcancel", handleTouchEnd, { passive: true })
    return () => {
      shell.removeEventListener("wheel", handleWheel)
      shell.removeEventListener("touchstart", handleTouchStart)
      shell.removeEventListener("touchmove", handleTouchMove)
      shell.removeEventListener("touchend", handleTouchEnd)
      shell.removeEventListener("touchcancel", handleTouchEnd)
    }
  }, [])

  useEffect(() => {
    scheduleScrollIndicatorUpdate(false)
    return () => {
      scrollThumbDragSessionRef.current?.cleanup()
      if (scrollIndicatorFrameRef.current !== null) {
        window.cancelAnimationFrame(scrollIndicatorFrameRef.current)
        scrollIndicatorFrameRef.current = null
      }
      if (scrollIndicatorFadeTimerRef.current !== null) {
        clearTimeout(scrollIndicatorFadeTimerRef.current)
        scrollIndicatorFadeTimerRef.current = null
      }
    }
  }, [conversationContentKey, displayMode, scheduleScrollIndicatorUpdate])

  return (
    <AnimatePresence mode="wait">
      {isPanelVisible ? (
    <motion.section
      key="widget-shell"
      ref={shellRef}
      initial={{ scale: 0.95, opacity: 0 }}
      animate={{ scale: 1, opacity: 1 }}
      exit={{ scale: 0.9, opacity: 0 }}
      transition={
        shouldReduceMotion
          ? { duration: 0.2, ease: "easeOut" }
          : { type: "spring", stiffness: 380, damping: 30 }
      }
      className={`chatbot-widget-shell glass-card glass-card--chat-frost pointer-events-auto relative flex flex-col overflow-hidden ${shellSizeClassName}`}
      onPointerDown={stopShellEventPropagation}
      onPointerMove={stopShellEventPropagation}
      onPointerUp={stopShellEventPropagation}
      onPointerCancel={stopShellEventPropagation}
      style={{
        background: "var(--hp-color-chatbot-shell-bg)",
        backdropFilter: "blur(32px) saturate(130%)",
        WebkitBackdropFilter: "blur(32px) saturate(130%)",
      }}
      aria-label="AI 相談窓口"
    >
      {isSidePeek ? (
        <button
          type="button"
          onPointerDown={onSidePeekResizePointerDown}
          onKeyDown={handleSidePeekResizeKeyDown}
          className="absolute inset-y-0 left-0 z-20 flex w-4 cursor-ew-resize items-center justify-center text-hp-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--hp-color-accent-focus-outline)]"
          aria-label="サイドピーク幅を変更"
        >
          <GripHorizontal className="h-5 w-5 rotate-90" aria-hidden="true" />
        </button>
      ) : null}
      <div
        className={`flex items-center justify-between gap-3 border-b border-[var(--glass-border)] px-5 py-4 ${isFloating ? "cursor-move select-none" : ""}`}
        onPointerDown={handleHeaderPointerDown}
      >
        <div className="flex min-w-0 items-center gap-3">
          <span className="glass-badge flex h-10 w-10 shrink-0 items-center justify-center">
            <Sparkles className="h-5 w-5" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <p className="text-sm font-semibold text-hp">{assistantDisplayName}</p>
            <p className="mt-0.5 truncate text-xs text-hp-muted">
              のりかね映像設計室のご相談窓口
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {isDebugAvailable ? (
            <button
              type="button"
              onClick={() => setIsDebugOpen((current) => !current)}
              className="glass-btn flex h-9 w-9 shrink-0 items-center justify-center focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--hp-color-accent-focus-outline)]"
              aria-label={isDebugOpen ? "診断情報を閉じる" : "診断情報を表示"}
              aria-pressed={isDebugOpen}
              data-chatbot-debug="toggle"
            >
              <Bug className="h-4 w-4" aria-hidden="true" />
            </button>
          ) : null}
          {isDesktopLayout ? (
            <button
              type="button"
              onClick={onToggleDisplayMode}
              className="glass-btn flex h-9 w-9 shrink-0 items-center justify-center focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--hp-color-accent-focus-outline)]"
              aria-label={displayMode === "side-peek" ? "フローティング表示に切り替え" : "サイドピーク表示に切り替え"}
            >
              <PanelRightOpen className={`h-4 w-4 ${displayMode === "side-peek" ? "rotate-180" : ""}`} aria-hidden="true" />
            </button>
          ) : (
            <button
              type="button"
              onClick={onToggleDisplayMode}
              className="glass-btn flex h-9 w-9 shrink-0 items-center justify-center focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--hp-color-accent-focus-outline)]"
              aria-label={isFullScreen ? "通常表示に戻す" : "全画面表示に切り替え"}
            >
              {isFullScreen ? (
                <Minimize2 className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Maximize2 className="h-4 w-4" aria-hidden="true" />
              )}
            </button>
          )}
          <button
            type="button"
            onClick={handleMinimize}
            className="glass-btn flex h-9 w-9 shrink-0 items-center justify-center focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--hp-color-accent-focus-outline)]"
            aria-label="最小化"
          >
            <Minus className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>
      {isDebugAvailable && isDebugOpen ? (
        <ChatbotDebugPanel
          onClose={() => setIsDebugOpen(false)}
          snapshot={{
            displayMode,
            isDesktopLayout,
            requestState: submitting
              ? showThinkingDelayNotice
                ? "delayed"
                : "submitting"
              : recoverableRequest
                ? "recoverable"
                : "idle",
            activeUiKind: activeUi.kind,
            messageCount: messages.length,
            hasClientSession: Boolean(clientSessionId),
            pendingRequestKind: pendingRequest?.kind,
            recoverableRequestKind: recoverableRequest?.kind,
            lastRequest: lastDebugRequest,
          }}
        />
      ) : null}
      <div className="relative min-h-0 flex-1">
        <div
          ref={conversationScrollRef}
          onScroll={handleConversationScrollWithIndicator}
          className="chatbot-conversation-scroll h-full space-y-4 overflow-y-auto px-5 py-5"
          style={
            {
              WebkitOverflowScrolling: "touch",
              overscrollBehaviorY: "contain",
              touchAction: "pan-y",
            } as CSSProperties
          }
          aria-label="チャット本文"
        >
          <SecurityNote defaultOpen={false} />
          <div className="space-y-3" role="log" aria-live="polite">
            {messages.map((message, index) => (
              <Fragment key={message.id ?? `${message.role}-${message.createdAt.toISOString()}-${index}`}>
                {message.content ? (
                  <ChatMessage
                    id={message.id}
                    role={message.role}
                    content={message.content}
                    createdAt={message.createdAt}
                    displayName={
                      message.role === "user"
                        ? customerDisplayName
                        : message.role === "assistant"
                          ? assistantDisplayName
                          : undefined
                    }
                    editingDisabled={submitting || Boolean(recoverableRequest)}
                    choiceAnswer={message.choiceAnswer}
                    resolveChoiceAnswer={() => resolveLegacyChoiceAnswer(index)}
                    onEdit={handleEditMessage}
                  />
                ) : null}
                {message.embeddedUi ? (
                  <ActiveWidgetUi
                    ui={message.embeddedUi}
                    conversationId={conversationId}
                    auditContext={undefined}
                    onSubmit={handleSubmit}
                    onInquirySubmit={handleInquirySubmit}
                    onBookingCompleted={handleBookingCompleted}
                  />
                ) : null}
              </Fragment>
            ))}
            {submitting ? <ThinkingIndicator showDelayNotice={showThinkingDelayNotice} /> : null}
          </div>
          {recoverableRequest && !submitting ? (
            <div className="glass-card-sm space-y-3 px-4 py-3 text-xs leading-relaxed text-hp-muted" role="status">
              <p>直前の送信が完了していません。入力内容は保持しています。</p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={handleRecoverableRetry}
                  className="glass-btn px-3 py-2 text-xs font-semibold text-hp"
                >
                  再送する
                </button>
                <button
                  type="button"
                  onClick={handleRecoverableFormFallback}
                  className="glass-btn px-3 py-2 text-xs font-semibold text-hp-muted"
                >
                  フォームに切り替える
                </button>
              </div>
            </div>
          ) : null}
          <ActiveWidgetUi
            ui={activeUi}
            conversationId={conversationId}
            auditContext={activeAuditContext}
            onSubmit={handleSubmit}
            onInquirySubmit={handleInquirySubmit}
            onBookingCompleted={handleBookingCompleted}
          />
          {meetingCardOpen ? (
            <ChatbotMeetingCard
              conversationId={conversationId}
              onBooked={handleMeetingBooked}
              onClose={() => setMeetingCardOpen(false)}
            />
          ) : null}
        </div>
        {scrollIndicator.isScrollable ? (
          <div
            className="chatbot-scroll-indicator absolute right-1 z-10"
            data-testid="chatbot-scroll-indicator"
            data-scrolling={scrollIndicator.isScrolling ? "true" : "false"}
            aria-hidden="true"
            data-dragging={isScrollThumbDragging ? "true" : "false"}
            onPointerDown={handleScrollIndicatorPointerDown}
            style={{
              top: SCROLL_INDICATOR_VERTICAL_INSET_PX,
              height: scrollIndicator.trackHeight,
              width: SCROLL_INDICATOR_HIT_TARGET_PX,
              pointerEvents: scrollIndicator.isScrolling || isScrollThumbDragging ? "auto" : "none",
            }}
          >
            <div
              className="chatbot-scroll-indicator__thumb"
              data-testid="chatbot-scroll-indicator-thumb"
              style={{
                height: scrollIndicator.thumbHeight,
                top: scrollIndicator.thumbTop,
              }}
            />
          </div>
        ) : null}
        {shouldShowLatestButton ? (
          <button
            type="button"
            onClick={scrollToLatest}
          className="glass-badge absolute bottom-4 left-1/2 z-20 inline-flex h-11 w-11 -translate-x-1/2 items-center justify-center border border-[var(--glass-border)] p-0 text-[var(--hp-color-accent)] shadow-[var(--glass-shadow)] transition-[transform,box-shadow,opacity] duration-[var(--motion-duration-press)] ease-[var(--ease-out-strong)] active:scale-[0.97] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--hp-color-accent-focus-outline)]"
            style={{
              background: "var(--hp-color-chatbot-latest-bg)",
              backdropFilter: "blur(18px) saturate(140%)",
              WebkitBackdropFilter: "blur(18px) saturate(140%)",
            }}
            aria-label="一番下へ移動"
          >
            <ChevronDown className="h-5 w-5" strokeLinecap="square" strokeLinejoin="miter" aria-hidden="true" />
          </button>
        ) : null}
      </div>

      {meetingCardOpen ? null : (
        <div className="flex justify-end px-4 pt-2">
          <button
            type="button"
            className="min-h-9 text-xs font-semibold text-hp-muted underline underline-offset-4 hover:text-hp"
            onClick={() => setMeetingCardOpen(true)}
          >
            打ち合わせだけ予約する（30分）
          </button>
        </div>
      )}
      <ChatInput
        inputRef={chatInputRef}
        onSubmit={handleSubmit}
        onStop={handleStop}
        disabled={submitting || Boolean(recoverableRequest)}
        stoppingEnabled={submitting}
      />
      {isFloating ? (
        <button
          type="button"
          onPointerDown={onFloatingResizePointerDown}
          onKeyDown={handleFloatingResizeKeyDown}
          className="absolute bottom-0 right-0 z-20 h-8 w-8 cursor-nwse-resize bg-transparent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--hp-color-accent-focus-outline)]"
          aria-label="パネルを拡大・縮小"
        />
      ) : null}
    </motion.section>
      ) : null}
    </AnimatePresence>
  )
}

const KEYBOARD_RESIZE_STEP = 16

function debugFailureRequest(
  operation: ChatbotDebugRequest["operation"],
  error: ChatbotOperationError,
  startedAt: number,
): ChatbotDebugRequest {
  return {
    operation,
    outcome: "failure",
    completedAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt,
    requestId: error.requestId,
    status: error.status,
    stage: error.stage,
    retryable: error.retryable,
    fallback: error.fallback,
  }
}

function debugUnknownFailureRequest(
  operation: ChatbotDebugRequest["operation"],
  startedAt: number,
): ChatbotDebugRequest {
  return {
    operation,
    outcome: "failure",
    completedAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt,
  }
}

function ActiveWidgetUi({
  ui,
  conversationId,
  auditContext,
  onSubmit,
  onInquirySubmit,
  onBookingCompleted,
}: {
  ui: WidgetUi
  conversationId?: string
  auditContext?: ChatbotRenderAuditContext
  onSubmit: (text: string, choiceAnswer?: ChoiceAnswer, conditionAnswer?: ConditionSubmission) => void
  onInquirySubmit: (input: Omit<SubmitInquiryInput, "conversationId">) => void
  onBookingCompleted: (booking: BookingCompletionSummary) => void
}) {
  const auditEventIdsRef = useRef(new Map<string, string>())
  const sentAuditKeysRef = useRef(new Set<string>())

  useEffect(() => {
    if (!auditContext || !conversationId) return
    const auditEvent = ui.kind === "choice-panel"
      ? { eventName: "choice_panel_rendered" as const, uiKind: "choice-panel" as const }
      : ui.kind === "tier3-inquiry-form"
        ? { eventName: "fallback_ui_rendered" as const, uiKind: "tier3-inquiry-form" as const }
        : undefined
    if (!auditEvent) return
    const auditKey = `${auditContext.correlationId}:${auditEvent.eventName}`
    if (sentAuditKeysRef.current.has(auditKey)) return
    sentAuditKeysRef.current.add(auditKey)
    const eventId = auditEventIdsRef.current.get(auditKey) ?? createChatbotBrowserAuditEventId()
    auditEventIdsRef.current.set(auditKey, eventId)
    const durationMs = Math.max(0, Math.min(180_000, Math.round(performance.now() - auditContext.responseReceivedAt)))
    void postChatbotBrowserAuditEvent({
      schemaVersion: "1",
      eventId,
      eventName: auditEvent.eventName,
      correlationId: auditContext.correlationId,
      conversationId,
      result: "success",
      tier: auditContext.tier,
      uiKind: auditEvent.uiKind,
      phase: "render",
      durationMs,
      stageTimings: { reactCommit: durationMs },
      fallbackUsed: auditEvent.eventName === "fallback_ui_rendered",
    }).catch((error) => {
      console.warn("[CHATBOT_BROWSER_AUDIT_FAILURE]", {
        event: auditEvent.eventName,
        errorCode: error instanceof Error ? error.message : "unknown",
      })
    })
  }, [auditContext, conversationId, ui.kind])

  if (ui.kind === "duration-input" || ui.kind === "condition-input") {
    const definition = getProjectConditionDefinition(ui.kind === "duration-input" ? "project-length" : ui.conditionId)
    return definition ? <ProjectConditionCard key={definition.id} definition={definition} onSubmit={(text, submission) => onSubmit(text, undefined, submission)} /> : null
  }

  if (ui.kind === "choice-panel") {
    const definition = getProjectConditionDefinition(ui.choiceSet.id)
    if (definition && !["single", "multiple"].includes(definition.input)) {
      return <ProjectConditionCard key={definition.id} definition={definition} onSubmit={(text, submission) => onSubmit(text, undefined, submission)} />
    }
    const choiceSet = definition ? { ...ui.choiceSet, question: definition.question, choices: [...definition.options], selectionMode: definition.input === "multiple" ? "multiple" as const : "single" as const } : ui.choiceSet
    return (
      <ChoicePanel
        choiceSet={choiceSet}
        allowMultiple={choiceSet.selectionMode === "multiple"}
        onSelect={(selection) => onSubmit(formatChoicePanelSubmission(selection), { choiceSet, ...selection }, definition ? { conditionId: definition.id, answer: { status: selection.selectedIds.includes("undecided") ? "unknown" : "answered", selectedIds: selection.selectedIds, ...(selection.otherComment ? { otherComment: selection.otherComment } : {}) } } : undefined)}
      />
    )
  }

  if (ui.kind === "booking-card") {
    return (
      <ChatbotBookingCard
        key={bookingCardInstanceKey(conversationId, ui)}
        conversationId={conversationId}
        candidates={ui.suggestedSlots}
        busyDateKeys={ui.busyDateKeys}
        tentativeDateKeys={ui.tentativeDateKeys}
        jobContext={ui.jobContext}
        estimate={ui.jobContext.workflowEstimate}
        defaultProjectTitle={ui.bookingPrefill?.projectTitle}
        defaultContactName={ui.bookingPrefill?.contactName}
        defaultContactEmail={ui.bookingPrefill?.contactEmail}
        defaultCompanyName={ui.bookingPrefill?.companyName}
        defaultDueDate={ui.confirmationEvidenceVersion === 1 ? ui.confirmationItems?.find((item) => item.label === "納品希望日" && item.value !== "未確認")?.value : undefined}
        defaultMemo={ui.confirmationEvidenceVersion === 1 ? ui.bookingPrefill?.memo ?? "" : ""}
        confirmationItems={ui.confirmationEvidenceVersion === 1 ? ui.confirmationItems : undefined}
        conditionAnswers={ui.conditionAnswers}
        completedBooking={ui.completedBooking}
        auditContext={auditContext}
        onBooked={onBookingCompleted}
      />
    )
  }

  if (ui.kind === "direct-contact-card") {
    return (
      <DirectContactCard
        reason={ui.reason}
        suggestedMessage={ui.suggestedMessage}
        onSubmitEmail={(email, companyName, personName) =>
          onInquirySubmit({
            name: personName,
            email,
            jobType: ui.reason,
            duration: "",
            desiredDeadline: "",
            freeText: [companyName, ui.suggestedMessage].filter(Boolean).join("\n"),
          })
        }
      />
    )
  }

  if (ui.kind === "tier3-inquiry-form") {
    return <InquiryForm initialValues={ui.prefill} onSubmit={onInquirySubmit} />
  }

  if (ui.kind === "consultation-summary-form") {
    return (
      <InquiryForm
        mode="consultation-summary"
        initialValues={{
          name: ui.summary.customerName,
          email: ui.summary.customerEmail,
          jobType: ui.summary.subject,
          duration:
            typeof ui.summary.jobContext.projectLengthMinutes === "number"
              ? formatProjectLengthMemo(ui.summary.jobContext.projectLengthMinutes)?.replace(/^尺:\s*/u, "")
              : undefined,
          desiredDeadline: ui.summary.jobContext.publicReleaseDate,
          freeText: ui.summary.summaryText,
        }}
        summaryText={ui.summary.summaryText}
        openQuestions={ui.summary.openQuestions}
        onSubmit={onInquirySubmit}
      />
    )
  }

  return null
}

function bookingCardInstanceKey(conversationId: string | undefined, ui: Extract<WidgetUi, { kind: "booking-card" }>) {
  return [
    conversationId ?? "new",
    ui.completedBooking?.bookingGroupId ?? "draft",
    ui.bookingPrefill?.projectTitle ?? "",
    ui.bookingPrefill?.contactName ?? "",
    ui.bookingPrefill?.companyName ?? "",
    ui.bookingPrefill?.contactEmail ?? "",
    ui.bookingPrefill?.dueDate ?? "",
    JSON.stringify(ui.conditionAnswers ?? {}),
    ui.suggestedSlots.map((slot) => `${slot.start}/${slot.end}`).join(","),
  ].join("|")
}

function formatChoicePanelSubmission(selection: {
  selectedLabels: string[]
  selectedIds: string[]
  otherComment?: string
}): string {
  const selectedText = selection.selectedLabels.length > 0 ? selection.selectedLabels.join("、") : selection.selectedIds.join(", ")
  return [`選択: ${selectedText}`, selection.otherComment ? `その他コメント: ${selection.otherComment}` : undefined]
    .filter((line): line is string => Boolean(line))
    .join("\n")
}
