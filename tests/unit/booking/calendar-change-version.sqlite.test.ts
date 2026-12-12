import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PrismaClient } from "@prisma/client"
import { PrismaLibSql } from "@prisma/adapter-libsql"
import { createClient } from "@libsql/client"
import { afterAll, beforeAll, expect, it, vi } from "vitest"

import type { BookingCalendarEventIntent } from "@/lib/booking/server/calendar-event-lifecycle"

// Customer changes and cancellations only go ahead when the booking still carries the
// updatedAt it was read with. This runs that check against a real SQLite file, because
// a version that never matches there would turn every change into a conflict.
const directory = mkdtempSync(join(tmpdir(), "hp-change-version-test-"))
const url = `file:${join(directory, "test.db")}`
const db = new PrismaClient({ adapter: new PrismaLibSql({ url }) })
const email = vi.fn().mockResolvedValue({})
const line = vi.fn().mockResolvedValue({ ok: true })
beforeAll(async () => {
  vi.doMock("@/auth", () => ({ auth: async () => ({ user: { id: "admin" } }) }))
  vi.doMock("@/lib/auth/server/is-admin", () => ({ isAdmin: () => true }))
  vi.doMock("@/lib/booking/server/external-write-policy", () => ({ bookingExternalWritesEnabled: () => true }))
  vi.doMock("@/lib/booking/server/calendar-free-busy/google-token-cache", () => ({
    getCachedCalendarAccessToken: async () => ({ token: "test" }),
  }))
  vi.doMock("@/lib/booking/server/email", () => ({ sendBookingConfirmedEmail: email }))
  vi.doMock("@/lib/line/messaging", () => ({ sendLineBookingReceipt: line }))
  const schema = execFileSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "diff", "--from-empty", "--to-schema", "prisma/schema.prisma", "--script"], { encoding: "utf8", timeout: 240_000, stdio: ["ignore", "pipe", "pipe"] })
  const sql = createClient({ url })
  await sql.executeMultiple(schema)
  sql.close()
  vi.doMock("@/lib/prisma", () => ({ prisma: db }))
  vi.doMock("@/lib/google-calendar/server", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/google-calendar/server")>()),
    getCalendarEvent: vi.fn(async () => null),
    createCalendarEvent: vi.fn(async () => undefined),
    updateCalendarEvent: vi.fn(async () => undefined),
    deleteCalendarEventWithAccessToken: vi.fn(async () => undefined),
    requestCalendarEventCancellation: vi.fn(async () => undefined),
  }))
}, 300_000)
afterAll(async () => {
  vi.unstubAllEnvs()
  await db.$disconnect()
  rmSync(directory, { recursive: true, force: true })
  vi.doUnmock("@/lib/booking/server/email")
  vi.doUnmock("@/lib/line/messaging")
  vi.doUnmock("@/lib/prisma")
  vi.doUnmock("@/lib/google-calendar/server")
})

async function makeBooking(title: string) {
  const user = await db.user.create({ data: { email: `${title}@example.com`, customer: { create: { displayName: title } } }, include: { customer: true } })
  const group = await db.bookingGroup.create({
    data: {
      customerId: user.customer!.id,
      projectTitle: title,
      contactName: title,
      calendarEvents: {
        create: {
          eventId: `event${title}`,
          startValue: "2027-01-09",
          endValue: "2027-01-10",
          dateOnly: true,
          summary: `【仮キープ】${title}`,
          description: "",
          colorId: "9",
          notionTaskType: "仮押さえ",
          status: "CONFIRMED",
        },
      },
    },
  })
  // Read back the way the history page does, so the version carries the stored precision.
  return db.bookingGroup.findUniqueOrThrow({ where: { id: group.id }, select: { id: true, updatedAt: true } })
}

const calendar = { calendarId: "calendar", accessToken: "token" }

it("cancels with the version it was read with, and refuses a stale one", async () => {
  const { cancelBookingGroupCalendarEvents } = await import("@/lib/booking/server/calendar-event-lifecycle")
  const fresh = await makeBooking("cancelfresh")
  const result = await cancelBookingGroupCalendarEvents({ bookingGroupId: fresh.id, expectedUpdatedAt: fresh.updatedAt, ...calendar })
  expect(result.conflict).toBeUndefined()
  expect(result.complete).toBe(true)
  expect((await db.bookingGroup.findUniqueOrThrow({ where: { id: fresh.id } })).status).toBe("CANCELLED")

  const stale = await makeBooking("cancelstale")
  await db.bookingGroup.update({ where: { id: stale.id }, data: { memo: "changed meanwhile" } })
  const refused = await cancelBookingGroupCalendarEvents({ bookingGroupId: stale.id, expectedUpdatedAt: stale.updatedAt, ...calendar })
  expect(refused.conflict).toBe(true)
  expect((await db.bookingGroup.findUniqueOrThrow({ where: { id: stale.id } })).status).toBe("CONFIRMED")
})

it("changes with the version it was read with, and refuses a stale one", async () => {
  const { replaceBookingGroupCalendarEventIntents } = await import("@/lib/booking/server/calendar-event-lifecycle")
  const intents = (groupId: string): BookingCalendarEventIntent[] => [{
    eventId: `event${groupId}`,
    startValue: "2027-01-12",
    endValue: "2027-01-13",
    dateOnly: true,
    summary: "【仮キープ】changed",
    description: "",
    colorId: "9",
    notionTaskType: "仮押さえ",
  }]
  const fresh = await makeBooking("changefresh")
  const changed = await replaceBookingGroupCalendarEventIntents({
    bookingGroupId: fresh.id,
    expectedUpdatedAt: fresh.updatedAt,
    intents: intents(fresh.id),
    updateDetails: async (tx) => { await tx.bookingGroup.update({ where: { id: fresh.id }, data: { projectTitle: "changed" } }) },
    ...calendar,
  })
  expect(changed.conflict).toBeUndefined()
  expect((await db.bookingGroup.findUniqueOrThrow({ where: { id: fresh.id } })).projectTitle).toBe("changed")

  const stale = await makeBooking("changestale")
  await db.bookingGroup.update({ where: { id: stale.id }, data: { memo: "changed meanwhile" } })
  const refused = await replaceBookingGroupCalendarEventIntents({
    bookingGroupId: stale.id,
    expectedUpdatedAt: stale.updatedAt,
    intents: intents(stale.id),
    updateDetails: async (tx) => { await tx.bookingGroup.update({ where: { id: stale.id }, data: { projectTitle: "changed" } }) },
    ...calendar,
  })
  expect(refused.conflict).toBe(true)
  expect((await db.bookingGroup.findUniqueOrThrow({ where: { id: stale.id } })).projectTitle).toBe("changestale")
})

it.each(["email", "line", "already", "cancelled"])("only the first pending confirmation sends a receipt (%s)", async channel => {
  email.mockClear()
  line.mockClear()
  const { confirmRecoveredBooking } = await import("@/lib/booking/server/create-booking")
  const { id } = await makeBooking(channel)
  const status = channel === "already" ? "CONFIRMED" : channel === "cancelled" ? "CANCELLED" : "PENDING_GCAL"
  await db.bookingGroup.update({ where: { id }, data: {
    status, customerEmail: "receipt@example.com", lineUserId: channel === "line" ? "line-id" : null,
    timeSlots: { create: { startTime: new Date("2027-01-09T01:00Z"), endTime: new Date("2027-01-09T02:00Z"), status } },
  } })
  await confirmRecoveredBooking(id, "event" + channel)
  await confirmRecoveredBooking(id, "event" + channel)
  const group = await db.bookingGroup.findUniqueOrThrow({ where: { id }, include: { timeSlots: true } })
  expect(group.status).toBe(channel === "cancelled" ? "CANCELLED" : "CONFIRMED")
  expect(group.timeSlots[0].status).toBe(group.status)
  expect(email).toHaveBeenCalledTimes(channel === "email" ? 1 : 0)
  expect(line).toHaveBeenCalledTimes(channel === "line" ? 1 : 0)
})

it.each(["update_details", "resize_buffer"])("PATCH %s syncs every live event and leaves retired events alone", async action => {
  vi.stubEnv("GOOGLE_CALENDAR_BUSY_SOURCE_ID", "calendar")
  const { NextRequest } = await import("next/server")
  const { PATCH } = await import("@/app/api/booking/[id]/route")
  const google = await import("@/lib/google-calendar/server")
  const patch = vi.mocked(google.updateCalendarEvent)
  patch.mockClear()
  vi.mocked(google.getCalendarEvent).mockImplementation(async ({ eventId }) => ({
    id: eventId, notionTaskType: "本予約", privateProperties: {},
  }))
  const { id } = await makeBooking(action)
  const slot = await db.bookingTimeSlot.create({ data: {
    bookingGroupId: id, startTime: new Date("2099-02-10T02:00Z"), endTime: new Date("2099-02-10T03:00Z"),
  } })
  await db.bookingCalendarEvent.createMany({ data: ["CONFIRMED", "CANCELLED", "PENDING_DELETE", "SUPERSEDED"].map(status => ({
    bookingGroupId: id, eventId: action + status, status,
    startValue: "2099-02-10T02:00:00Z", endValue: "2099-02-10T03:00:00Z", dateOnly: false,
    summary: "original", description: "", colorId: "9", notionTaskType: "本予約",
  })) })
  const response = await PATCH(new NextRequest("http://localhost/api/booking/" + slot.id, {
    method: "PATCH", body: JSON.stringify({ action, projectTitle: "Edited", memo: "Details", side: "before", hours: 0.5 }),
  }), { params: Promise.resolve({ id: slot.id }) })
  expect(response.status).toBe(200)
  expect(patch.mock.calls.map(([arg]) => arg.eventId).sort()).toEqual(["event" + action, action + "CONFIRMED"].sort())
  for (const [arg] of patch.mock.calls) {
    expect(arg.notionTaskType).toBe("本予約")
    if (action === "resize_buffer") expect(arg).toMatchObject({ bufferBeforeHours: 0.5, bufferAfterHours: 1 })
    else {
      expect(arg.summary).toContain("Edited")
      expect(arg.summary).not.toContain("【仮キープ】")
      expect(arg.description).toContain("Details")
    }
  }
  expect(await db.bookingCalendarEvent.count({ where: { bookingGroupId: id, status: "CONFIRMED" } })).toBe(2)
})
