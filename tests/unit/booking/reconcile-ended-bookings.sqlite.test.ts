import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PrismaClient } from "@prisma/client"
import { PrismaLibSql } from "@prisma/adapter-libsql"
import { createClient } from "@libsql/client"
import { NextRequest } from "next/server"
import { afterAll, beforeAll, expect, it, vi } from "vitest"

// The daily reconcile recreates a hold that disappeared from the calendar. For a booking that has
// ended, that would put a second IB_仕事 row beside the finished work. The end is stored as text in
// two formats, so this runs the query against a real SQLite file.
const directory = mkdtempSync(join(tmpdir(), "hp-reconcile-ended-test-"))
const url = `file:${join(directory, "test.db")}`
const db = new PrismaClient({ adapter: new PrismaLibSql({ url }) })
const createCalendarEvent = vi.fn(async (input: { eventId?: string }) => ({ id: input.eventId ?? "" }))
beforeAll(async () => {
  const schema = execFileSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "diff", "--from-empty", "--to-schema", "prisma/schema.prisma", "--script"], { encoding: "utf8", timeout: 240_000, stdio: ["ignore", "pipe", "pipe"] })
  const sql = createClient({ url })
  await sql.executeMultiple(schema)
  sql.close()
  vi.stubEnv("CRON_SECRET", "secret")
  vi.stubEnv("GOOGLE_CALENDAR_BUSY_SOURCE_ID", "calendar")
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-20T00:15:00.000Z") })
  vi.doMock("@/lib/prisma", () => ({ prisma: db }))
  vi.doMock("@/lib/booking/server/external-write-policy", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/booking/server/external-write-policy")>()),
    bookingExternalWritesEnabled: () => true,
  }))
  vi.doMock("@/lib/booking/server/calendar-free-busy/google-token-cache", () => ({
    getCachedCalendarAccessToken: async () => ({ token: "test" }),
  }))
  vi.doMock("@/lib/google-calendar/server", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/google-calendar/server")>()),
    getCalendarEvent: vi.fn(async () => null),
    createCalendarEvent,
  }))
}, 300_000)
afterAll(async () => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  await db.$disconnect()
  rmSync(directory, { recursive: true, force: true })
  for (const path of ["@/lib/prisma", "@/lib/booking/server/external-write-policy", "@/lib/booking/server/calendar-free-busy/google-token-cache", "@/lib/google-calendar/server"]) vi.doUnmock(path)
})

it("recreates a missing hold only while its booking has not ended", async () => {
  const user = await db.user.create({ data: { email: "client@example.com", customer: { create: { displayName: "Client" } } }, include: { customer: true } })
  const event = (eventId: string, startValue: string, endValue: string) => ({
    eventId, startValue, endValue, dateOnly: !endValue.includes("T"), summary: "【仮キープ】案件 / Client",
    description: "", colorId: "4", notionTaskType: "仮押さえ", transparency: "transparent", status: "CONFIRMED",
  })
  await db.bookingGroup.create({
    data: {
      customerId: user.customer!.id, projectTitle: "案件", contactName: "Client", status: "NEEDS_SCHEDULE",
      calendarEvents: {
        create: [
          event("endedday", "2026-11-09", "2026-11-10"),
          event("endedyesterday", "2026-12-19", "2026-12-20"),
          event("endedmeeting", "2026-12-19T05:00:00.000Z", "2026-12-19T05:30:00.000Z"),
          event("today", "2026-12-20", "2026-12-21"),
          event("meetingtoday", "2026-12-20T05:00:00.000Z", "2026-12-20T05:30:00.000Z"),
        ],
      },
    },
  })

  const { GET } = await import("@/app/api/cron/reconcile-pending-gcal/route")
  const response = await GET(new NextRequest("http://localhost/api/cron/reconcile-pending-gcal", {
    headers: { authorization: "Bearer secret" },
  }))

  expect(await response.json()).toMatchObject({ ok: true, eventRecreatedCount: 2 })
  expect(createCalendarEvent.mock.calls.map(([input]) => input.eventId).sort()).toEqual(["meetingtoday", "today"])
})
