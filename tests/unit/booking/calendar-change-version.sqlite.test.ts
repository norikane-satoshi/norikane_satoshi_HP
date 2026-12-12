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
beforeAll(async () => {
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
  await db.$disconnect()
  rmSync(directory, { recursive: true, force: true })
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
