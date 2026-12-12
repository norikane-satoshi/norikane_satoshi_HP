import { hasLockedDate } from "./requested-date-conflict"
import { invalidateCalendarFreeBusyCache } from "./calendar-free-busy/free-busy"
import type { AccessibleBooking, EditableBookingDetails } from "./edit-access"
import { calendarBookingSummary } from "@/lib/booking/domain/calendar-summary"
import { z } from "zod"

import { formatBookingSlot, formatRequestedBookingDates } from "@/lib/booking/domain/booking-display"
import { activeEvents } from "@/lib/booking/server/calendar-event-rules"
import type { BookingApiInput } from "@/lib/booking/domain/api-schema"
import { normalizeBookingDateKeys } from "@/lib/booking/domain/form-schema"
import {
  addDateKeyDays,
  formatMeetingSlot,
  isJstAllDayInterval,
  isMeetingLength,
  isMeetingTitle,
  isOfferedMeetingSlot,
  jstDateKey,
  meetingLengthOf,
  meetingMethodFromTitle,
  MEETING_METHODS,
  type MeetingMethod,
} from "@/lib/booking/domain/meeting"
import {
  buildRequestedDateCalendarEventIntents,
  cancelBookingGroupCalendarEvents,
  replaceBookingGroupCalendarEventIntents,
  syncBookingGroupCalendarEvents,
  settleBookingGroupCancellation,
  type BookingCalendarEventIntent,
} from "@/lib/booking/server/calendar-event-lifecycle"
import { getCachedCalendarAccessToken } from "@/lib/booking/server/calendar-free-busy/google-token-cache"
import { createDescription, createSummary } from "@/lib/booking/server/create-booking"
import { sendBookingOwnerNotification } from "@/lib/booking/server/email"
import { bookingExternalWritesEnabled } from "@/lib/booking/server/external-write-policy"
import { findMeetingDays } from "@/lib/booking/server/meeting-slots"
import { CALENDAR_TOKEN_USER_ID, getCalendarEvent, updateCalendarEvent } from "@/lib/google-calendar/server"
import { prisma } from "@/lib/prisma"

/**
 * A customer's own booking as they see it in the booking history: what was booked, where it
 * stands, and whether they may still change or cancel it themselves. Changes and cancellations
 * go through the calendar (cc-notion carries them on to IB_仕事) and are reported to the owner.
 */

const CANCELLING_STATUS = "PENDING_GCAL_DELETE"
// A cancelled booking is gone from the owner's schedule as well, so the customer no longer sees it either.
const HIDDEN_STATUSES = new Set(["CANCELLED", CANCELLING_STATUS])
const CONFIRMED_TASK_TYPE = "本予約"

const bookingGroupSelect = {
  id: true,
  createdAt: true,
  updatedAt: true,
  gcalEventId: true,
  status: true,
  projectTitle: true,
  contactName: true,
  companyName: true,
  phone: true,
  memo: true,
  dueDate: true,
  customerEmail: true,
  originatedFrom: true,
  customer: { select: { userId: true } },
  timeSlots: {
    orderBy: { startTime: "asc" },
    select: { id: true, startTime: true, endTime: true, status: true },
  },
  calendarEvents: {
    orderBy: { startValue: "asc" },
    select: {
      eventId: true,
      startValue: true,
      endValue: true,
      dateOnly: true,
      summary: true,
      colorId: true,
      notionTaskType: true,
      transparency: true,
      status: true,
    },
  },
} as const

type BookingGroupRecord = {
  id: string
  createdAt: Date
  updatedAt: Date
  gcalEventId: string | null
  status: string
  projectTitle: string
  contactName: string
  companyName: string | null
  phone: string | null
  memo: string | null
  dueDate: string | null
  customerEmail: string | null
  originatedFrom: string | null
  customer: { userId: string }
  timeSlots: { id: string; startTime: Date; endTime: Date; status: string }[]
  calendarEvents: {
    eventId: string
    startValue: string
    endValue: string
    dateOnly: boolean
    summary: string
    colorId: string
    notionTaskType: string | null
    transparency: string | null
    status: string
  }[]
}

export type BookingSchedule =
  | { kind: "meeting"; slot: { start: string; end: string }; method: MeetingMethod }
  | { kind: "dates"; dates: string[] }
  | { kind: "timed"; slots: { start: string; end: string }[] }

export type BookingView = {
  id: string
  createdAt: string
  projectTitle: string
  contactName: string
  companyName: string | null
  phone: string | null
  memo: string | null
  customerEmail: string | null
  originatedFrom: string | null
  schedule: BookingSchedule
  scheduleLabel: string
  statusLabel: string
  canChange: boolean
  canCancel: boolean
  note: string | null
}

function dateKeysBetween(start: string, endExclusive: string): string[] {
  const dates: string[] = []
  for (let date = start; date < endExclusive; date = addDateKeyDays(date, 1)) dates.push(date)
  return dates
}

/** What was booked. A meeting carries its method in the calendar title it was created with. */
export function bookingSchedule(group: Pick<BookingGroupRecord, "timeSlots"> & Pick<AccessibleBooking, "calendarEvents">): BookingSchedule {
  const events = activeEvents(group)
  const slots = group.timeSlots.map((slot) => ({ start: slot.startTime.toISOString(), end: slot.endTime.toISOString() }))
  const method = events.map(event => meetingMethodFromTitle(event.summary)).find(Boolean)
  if (method && slots[0]) {
    return { kind: "meeting", slot: slots[0], method }
  }
  const eventDates = events.filter((event) => event.dateOnly).flatMap((event) => dateKeysBetween(event.startValue, event.endValue))
  if (eventDates.length > 0) return { kind: "dates", dates: normalizeBookingDateKeys(eventDates) }
  // Chat bookings hold each requested day as a whole-day time slot.
  if (slots.length > 0 && slots.every((slot) => isJstAllDayInterval(slot.start, slot.end))) {
    return {
      kind: "dates",
      dates: normalizeBookingDateKeys(slots.flatMap((slot) => dateKeysBetween(jstDateKey(new Date(slot.start)), jstDateKey(new Date(slot.end))))),
    }
  }
  if (slots.length > 0) return { kind: "timed", slots }
  return { kind: "dates", dates: [] }
}

export function scheduleLabel(schedule: BookingSchedule): string {
  if (schedule.kind === "meeting") return `${formatMeetingSlot(schedule.slot)}・${schedule.method}`
  if (schedule.kind === "timed") return schedule.slots.map((slot) => formatBookingSlot(slot.start, slot.end)).join(" / ")
  return schedule.dates.length > 0 ? formatRequestedBookingDates(schedule.dates) : "未定（日程は則兼と相談）"
}

function scheduleEndMs(schedule: BookingSchedule): number | null {
  if (schedule.kind === "meeting") return Date.parse(schedule.slot.end)
  if (schedule.kind === "timed") return Math.max(...schedule.slots.map((slot) => Date.parse(slot.end)))
  const last = schedule.dates.at(-1)
  return last ? Date.parse(`${addDateKeyDays(last, 1)}T00:00:00+09:00`) : null
}

/**
 * Where the booking stands and what the customer may do. A booking the owner has confirmed
 * (本予約) is no longer changed or cancelled from the HP: that goes through the owner directly.
 * confirmed is null when the calendar could not be read.
 */
export function bookingStatus(
  group: BookingGroupRecord,
  schedule: BookingSchedule,
  confirmed: boolean | null,
  now: Date,
): Pick<BookingView, "statusLabel" | "canChange" | "canCancel" | "note"> {
  const closed = { canChange: false, canCancel: false, note: null }
  if (group.status === "CANCELLED") return { statusLabel: "キャンセル済み", ...closed }
  const end = scheduleEndMs(schedule)
  if (end !== null && end <= now.getTime()) return { statusLabel: "終了", ...closed }
  if (group.status === "FAILED") return { statusLabel: "要確認", ...closed }
  if (group.status.startsWith("PENDING")) return { statusLabel: "手続き中", ...closed }
  if (confirmed === true) {
    return { statusLabel: "確定", ...closed, note: "確定した予約の変更・キャンセルは、則兼まで直接ご連絡ください。" }
  }
  if (confirmed === null) {
    return { statusLabel: "受付済み", ...closed, note: "状態を確かめられませんでした。時間をおいて開き直してください。" }
  }
  return {
    statusLabel: activeEvents(group).length > 0 ? "仮押さえ中" : "受付済み",
    canChange: schedule.kind !== "timed",
    canCancel: true,
    note: null,
  }
}

/** Whether the owner has confirmed (本予約) any live calendar event of this booking; null if the calendar can't be read. */
export async function readConfirmed(group: {
  calendarEvents: { eventId: string; status: string; notionTaskType: string | null }[]
  gcalEventId?: string | null
}): Promise<boolean | null> {
  const events = activeEvents(group)
  if (group.calendarEvents.length === 0 && group.gcalEventId) {
    events.push({ eventId: group.gcalEventId, status: "CONFIRMED", notionTaskType: null })
  }
  if (events.some((event) => event.notionTaskType === CONFIRMED_TASK_TYPE)) return true
  if (events.length === 0) return false
  const calendarId = process.env.GOOGLE_CALENDAR_BUSY_SOURCE_ID
  if (!calendarId) return null
  try {
    const { token } = await getCachedCalendarAccessToken(CALENDAR_TOKEN_USER_ID)
    const snapshots = await Promise.all(events.map((event) => getCalendarEvent({ calendarId, eventId: event.eventId, accessToken: token })))
    return snapshots.some((snapshot) => snapshot?.notionTaskType === CONFIRMED_TASK_TYPE)
  } catch {
    return null
  }
}

function needsConfirmationLookup(group: BookingGroupRecord, schedule: BookingSchedule, now: Date): boolean {
  const end = scheduleEndMs(schedule)
  return group.status !== "CANCELLED" && !(end !== null && end <= now.getTime()) && (activeEvents(group).length > 0 || Boolean(group.gcalEventId))
}

/** 補足 as the customer wrote it: the 希望日 line added at booking time is shown as the schedule instead. */
function customerMemo(memo: string | null): string | null {
  const text = (memo ?? "").split("\n").filter((line) => !/^希望日:\s/u.test(line)).join("\n").trim()
  return text === "" ? null : text
}

async function toView(group: BookingGroupRecord, now: Date): Promise<BookingView> {
  const schedule = bookingSchedule(group)
  const confirmed = needsConfirmationLookup(group, schedule, now) ? await readConfirmed(group) : false
  return {
    id: group.id,
    createdAt: group.createdAt.toISOString(),
    projectTitle: group.projectTitle,
    contactName: group.contactName,
    companyName: group.companyName,
    phone: group.phone,
    memo: customerMemo(group.memo),
    customerEmail: group.customerEmail,
    originatedFrom: group.originatedFrom,
    schedule,
    scheduleLabel: scheduleLabel(schedule),
    ...bookingStatus(group, schedule, confirmed, now),
  }
}

export async function listCustomerBookings(userId: string, now = new Date()): Promise<BookingView[]> {
  const groups = await prisma.bookingGroup.findMany({
    where: { customer: { userId } },
    orderBy: { createdAt: "desc" },
    take: 50,
    select: bookingGroupSelect,
  })
  await settlePendingCancellations(groups)
  return Promise.all(groups.filter((group) => !HIDDEN_STATUSES.has(group.status)).map((group) => toView(group, now)))
}

/** Finishes cancellations the owner's calendar has acknowledged since they were sent. */
async function settlePendingCancellations(groups: BookingGroupRecord[]): Promise<void> {
  const cancelling = groups.filter((group) => group.status === CANCELLING_STATUS)
  if (cancelling.length === 0 || !bookingExternalWritesEnabled()) return
  try {
    const calendar = await calendarAccess()
    if (!calendar) return
    for (const group of cancelling) await settleBookingGroupCancellation({ bookingGroupId: group.id, ...calendar })
  } catch (error) {
    console.warn("[booking-history] cancellation not settled yet", error)
  }
}

/** The booking if this user owns it (or is an admin); team members don't change others' bookings. */
async function loadOwnBooking(bookingGroupId: string, userId: string, isAdmin: boolean): Promise<BookingGroupRecord | null> {
  const group = await prisma.bookingGroup.findUnique({ where: { id: bookingGroupId }, select: bookingGroupSelect })
  if (!group || (!isAdmin && group.customer.userId !== userId)) return null
  return group
}

export async function findCustomerBooking(bookingGroupId: string, userId: string, isAdmin: boolean, now = new Date()) {
  const group = await loadOwnBooking(bookingGroupId, userId, isAdmin)
  return group && !HIDDEN_STATUSES.has(group.status) ? toView(group, now) : null
}

/** Event ids of a booking, for leaving its own meeting out of the free slots while it is being changed. */
export async function ownBookingEventIds(bookingGroupId: string, userId: string, isAdmin: boolean): Promise<Set<string>> {
  const group = await loadOwnBooking(bookingGroupId, userId, isAdmin)
  return new Set(group ? activeEvents(group).map((event) => event.eventId) : [])
}

export const customerChangeSchema = z.object({
  details: z.object({
    projectTitle: z.string().trim().min(1).max(200),
    contactName: z.string().trim().min(1).max(80),
    companyName: z.string().trim().max(120),
    phone: z.string().trim().max(32),
    memo: z.string().trim().max(2000),
  }),
  requestedDates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).optional(),
  meeting: z.object({
    start: z.string().datetime(),
    end: z.string().datetime(),
    method: z.enum(MEETING_METHODS),
  }).optional(),
})

export type CustomerChange = z.infer<typeof customerChangeSchema>
type ChangeResult = { status: number; body: Record<string, unknown> }

function currentDetails(group: Pick<BookingGroupRecord, "projectTitle" | "contactName" | "companyName" | "phone" | "memo">): CustomerChange["details"] {
  return {
    projectTitle: group.projectTitle,
    contactName: group.contactName,
    companyName: group.companyName ?? "",
    phone: group.phone ?? "",
    memo: customerMemo(group.memo) ?? "",
  }
}

function nullable(value: string): string | null {
  return value.trim() === "" ? null : value.trim()
}

/** The same calendar text as a new booking, so the owner reads a changed booking the same way. */
function calendarInput(group: Pick<BookingGroupRecord, "customerEmail" | "dueDate">, details: CustomerChange["details"], schedule: BookingSchedule): BookingApiInput {
  return {
    ...details,
    dueDate: group.dueDate ?? "",
    sessionEmail: group.customerEmail ?? "",
    agreed: true,
    meetingMethod: schedule.kind === "meeting" ? schedule.method : "",
    selectedSlots: schedule.kind === "meeting" ? [schedule.slot] : schedule.kind === "timed" ? schedule.slots : [],
    requestedDates: schedule.kind === "dates" ? schedule.dates : [],
  }
}

/** Day labels (立ち会い…) a chat booking added after the title, kept across a change. */
function dayLabels(group: BookingGroupRecord, oldSummary: string): Record<string, string> {
  const labels: Record<string, string> = {}
  for (const event of activeEvents(group)) {
    const label = event.dateOnly && event.summary.startsWith(oldSummary)
      ? /^（(.+)）$/u.exec(event.summary.slice(oldSummary.length))?.[1]
      : undefined
    if (label) labels[event.startValue] = label
  }
  return labels
}

function sourceLabel(originatedFrom: string | null): string {
  if (originatedFrom === "chatbot") return "チャットボット"
  if (originatedFrom === "line_liff") return "LINE"
  return "Web"
}

async function notifyOwnerOfCustomerChange(input: {
  group: BookingGroupRecord
  action: "変更" | "キャンセル"
  before: BookingSchedule
  after: BookingSchedule
  description: string
}) {
  const meeting = input.before.kind === "meeting"
  const subject = `【${sourceLabel(input.group.originatedFrom)}${meeting ? "打ち合わせ" : "予約"}${input.action}】${input.group.projectTitle}`
  const scheduleLines = input.action === "キャンセル"
    ? [`日程: ${scheduleLabel(input.before)}`]
    : [`変更前: ${scheduleLabel(input.before)}`, `変更後: ${scheduleLabel(input.after)}`]
  try {
    await sendBookingOwnerNotification({
      subject,
      replyTo: input.group.customerEmail ?? undefined,
      lines: [
        `お客さんが予約一覧から${meeting ? "打ち合わせ" : "予約"}を${input.action}しました。`,
        "",
        ...scheduleLines,
        "",
        input.description,
        `予約番号: ${input.group.id}`,
      ],
    })
  } catch (error) {
    console.warn("[customer booking owner notice failed]", error instanceof Error ? error.message : String(error))
  }
}

async function calendarAccess(): Promise<{ calendarId: string; accessToken: string } | null> {
  const calendarId = process.env.GOOGLE_CALENDAR_BUSY_SOURCE_ID
  if (!calendarId) return null
  const { token } = await getCachedCalendarAccessToken(CALENDAR_TOKEN_USER_ID)
  return { calendarId, accessToken: token }
}

type SlotEdit = Partial<Pick<EditableBookingDetails, "projectTitle" | "contactName" | "companyName" | "phone" | "memo" | "dueDate">>
  & { bufferBeforeHours?: number; bufferAfterHours?: number }

export async function editSlotBooking(booking: AccessibleBooking, data: SlotEdit) {
  const { bookingGroupId: id, calendarEvents, gcalEventId } = booking
  const events = activeEvents(booking)
  const resize = data.bufferBeforeHours !== undefined || data.bufferAfterHours !== undefined
  const details = { ...booking.details, ...data }
  const timeSlots = booking.timeSlots.map(slot => ({
    ...slot, startTime: new Date(slot.startTime), endTime: new Date(slot.endTime),
  }))
  const schedule = bookingSchedule({ timeSlots, calendarEvents })
  const input = calendarInput(details, currentDetails(details), schedule)
  const oldTitle = createSummary(calendarInput(booking.details, currentDetails(booking.details), schedule))
  const title = createSummary(input)
  const description = createDescription(input)

  if (!calendarEvents.length) {
    // Older bookings have just a single Google ID and no local event to reconcile.
    const updated = await prisma.bookingGroup.update({ where: { id }, data })
    if (!gcalEventId) return "ok"
    const slot = booking.timeSlots.find(item => item.id === booking.bookingId)
    const calendar = await calendarAccess()
    if (!calendar || !slot) return "unavailable"
    const target = { ...calendar, eventId: gcalEventId }
    const existing = resize ? null : await getCalendarEvent(target)
    await updateCalendarEvent({
      ...target, bookingGroupId: id, customerName: details.contactName, customerCompany: details.companyName ?? "",
      start: existing?.start ?? slot.startTime, end: existing?.end ?? slot.endTime,
      ...(resize ? { bufferBeforeHours: updated.bufferBeforeHours, bufferAfterHours: updated.bufferAfterHours }
        : { summary: calendarBookingSummary(title, existing?.notionTaskType), description, dateOnly: existing?.dateOnly }),
    })
    return "ok"
  }

  if (!events.length) return "conflict"
  const changed = await prisma.$transaction(async tx => {
    const result = await tx.bookingGroup.updateMany({ where: { id, updatedAt: booking.updatedAt }, data })
    if (!result.count) return false
    for (const event of events) {
      const previous = calendarBookingSummary(oldTitle, event.notionTaskType)
      const suffix = event.summary.startsWith(previous) ? event.summary.slice(previous.length) : ""
      await tx.bookingCalendarEvent.update({
        where: { eventId: event.eventId, bookingGroupId: id, status: event.status },
        data: {
          status: "PENDING_UPDATE", lastErrorCode: null,
          ...(!resize && { summary: calendarBookingSummary(title + suffix, event.notionTaskType), description }),
        },
      })
    }
    return true
  })
  if (!changed) return "conflict"
  const calendar = await calendarAccess().catch(() => null)
  if (!calendar) return "pending"
  const results = await syncBookingGroupCalendarEvents({
    bookingGroupId: id, eventIds: events.map(event => event.eventId), ...calendar,
  })
  return results.length === events.length && results.every(result => result.ok) ? "ok" : "pending"
}

/** Change a booking's details and schedule from the booking history, then tell the owner. */
export async function changeCustomerBooking(input: {
  bookingGroupId: string
  userId: string
  isAdmin: boolean
  change: CustomerChange
  now?: Date
}): Promise<ChangeResult> {
  const now = input.now ?? new Date()
  const group = await loadOwnBooking(input.bookingGroupId, input.userId, input.isAdmin)
  if (!group) return { status: 404, body: { error: "not_found" } }
  const view = await toView(group, now)
  if (!view.canChange) return { status: 409, body: { error: "booking_not_changeable" } }

  const { details, meeting, requestedDates } = input.change
  const before = view.schedule
  let after: BookingSchedule
  if (before.kind === "meeting") {
    if (!meeting || !isMeetingLength(meetingLengthOf(meeting))) {
      return { status: 400, body: { error: "invalid_request" } }
    }
    if (meeting.method === "電話" && details.phone.trim() === "") return { status: 400, body: { error: "invalid_request" } }
    const slot = { start: new Date(meeting.start).toISOString(), end: new Date(meeting.end).toISOString() }
    const ownEventIds = new Set(activeEvents(group).map((event) => event.eventId))
    if (!isOfferedMeetingSlot(await findMeetingDays(now, ownEventIds), slot)) {
      return { status: 409, body: { error: "meeting_slot_unavailable" } }
    }
    after = { kind: "meeting", slot, method: meeting.method }
  } else {
    const dates = normalizeBookingDateKeys(requestedDates ?? [])
    if (dates.length === 0 || dates[0] <= jstDateKey(now)) return { status: 400, body: { error: "invalid_request" } }
    if (await hasLockedDate(dates, group.customer.userId)) return { status: 409, body: { error: "slot_taken" } }
    after = { kind: "dates", dates }
  }

  const calendar = await calendarAccess()
  if (!calendar) return { status: 503, body: { error: "calendar_unavailable" } }

  const oldSummary = createSummary(calendarInput(group, currentDetails(group), before))
  const newInput = calendarInput(group, details, after)
  const summary = createSummary(newInput)
  const description = createDescription(newInput)
  let intents: BookingCalendarEventIntent[]
  if (after.kind === "meeting") {
    const event = activeEvents(group).find((item) => isMeetingTitle(item.summary))
    if (!event) return { status: 409, body: { error: "booking_not_changeable" } }
    intents = [{
      eventId: event.eventId,
      startValue: after.slot.start,
      endValue: after.slot.end,
      dateOnly: false,
      summary,
      description,
      colorId: event.colorId,
      notionTaskType: "仮押さえ",
      ...(event.transparency === "opaque" || event.transparency === "transparent" ? { transparency: event.transparency } : {}),
    }]
  } else {
    const labels = dayLabels(group, oldSummary)
    intents = buildRequestedDateCalendarEventIntents({
      bookingGroupId: group.id,
      dates: after.kind === "dates" ? after.dates : [],
      summary,
      description,
      ...(Object.keys(labels).length > 0 ? { dateLabels: labels } : {}),
    })
  }

  const replacement = await replaceBookingGroupCalendarEventIntents({
    bookingGroupId: group.id,
    intents,
    calendarId: calendar.calendarId,
    accessToken: calendar.accessToken,
    expectedUpdatedAt: group.updatedAt,
    updateDetails: async (tx) => {
      await tx.bookingGroup.update({
        where: { id: group.id },
        data: {
          projectTitle: details.projectTitle,
          contactName: details.contactName,
          companyName: nullable(details.companyName),
          phone: nullable(details.phone),
          memo: nullable(details.memo),
        },
      })
      if (after.kind === "meeting") {
        await tx.bookingTimeSlot.update({
          where: { id: group.timeSlots[0].id },
          data: { startTime: new Date(after.slot.start), endTime: new Date(after.slot.end) },
        })
      } else if (group.timeSlots.length > 0) {
        // A chat booking's whole-day slots become plain requested dates, like a calendar request.
        await tx.bookingTimeSlot.deleteMany({ where: { bookingGroupId: group.id } })
      }
    },
  })
  if (replacement.conflict) return { status: 409, body: { error: "booking_not_changeable" } }
  invalidateCalendarFreeBusyCache()
  // The owner is told about the customer's own changes, not about the changes he makes himself.
  if (group.customer.userId === input.userId) {
    await notifyOwnerOfCustomerChange({ group: { ...group, projectTitle: details.projectTitle }, action: "変更", before, after, description })
  }
  return replacement.complete
    ? { status: 200, body: { status: "ok", bookingGroupId: group.id } }
    : { status: 202, body: { status: "pending_reconcile", bookingGroupId: group.id } }
}

/** Cancel a booking from the booking history, then tell the owner. */
export async function cancelCustomerBooking(input: {
  bookingGroupId: string
  userId: string
  isAdmin: boolean
  now?: Date
}): Promise<ChangeResult> {
  const now = input.now ?? new Date()
  const group = await loadOwnBooking(input.bookingGroupId, input.userId, input.isAdmin)
  if (!group) return { status: 404, body: { error: "not_found" } }
  const view = await toView(group, now)
  if (!view.canCancel && !input.isAdmin) return { status: 409, body: { error: "booking_not_changeable" } }

  const calendar = await calendarAccess()
  if (!calendar) return { status: 503, body: { error: "calendar_unavailable" } }
  const cancellation = await cancelBookingGroupCalendarEvents({
    bookingGroupId: group.id,
    calendarId: calendar.calendarId,
    accessToken: calendar.accessToken,
    expectedUpdatedAt: group.updatedAt,
  })
  if (cancellation.conflict) return { status: 409, body: { error: "booking_not_changeable" } }
  invalidateCalendarFreeBusyCache()
  if (group.customer.userId === input.userId) {
    const description = createDescription(calendarInput(group, currentDetails(group), view.schedule))
    await notifyOwnerOfCustomerChange({ group, action: "キャンセル", before: view.schedule, after: view.schedule, description })
  }
  return cancellation.complete
    ? { status: 200, body: { status: "ok", mode: "cancel", bookingGroupId: group.id } }
    : { status: 202, body: { status: "pending_reconcile", bookingGroupId: group.id } }
}
