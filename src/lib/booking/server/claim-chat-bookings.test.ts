import { beforeEach, describe, expect, it, vi } from "vitest"

const tx = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  customer: { findFirst: vi.fn(), upsert: vi.fn() },
  bookingGroup: { findMany: vi.fn(), updateMany: vi.fn() },
}))
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: (fn: (client: typeof tx) => unknown) => fn(tx) } }))
import { claimChatBookingsForEmail, claimChatBookingsForVerifiedUser, hasClaimableChatBookings } from "./claim-chat-bookings"

beforeEach(() => {
  vi.clearAllMocks()
  tx.user.findUnique.mockResolvedValue({ email: "Owner@example.com", emailVerified: new Date(), name: "Owner" })
  tx.customer.findFirst.mockResolvedValue({ id: "anonymous" })
  tx.customer.upsert.mockResolvedValue({ id: "owner" })
  tx.bookingGroup.findMany.mockResolvedValue([
    { id: "mine", customerEmail: " owner@EXAMPLE.com " },
    { id: "other", customerEmail: "other@example.com" },
    { id: "missing", customerEmail: null },
  ])
  tx.bookingGroup.updateMany.mockResolvedValue({ count: 1 })
})

describe("claimChatBookingsForVerifiedUser", () => {
  it("claims only matching anonymous chat records with an ownership guard", async () => {
    await claimChatBookingsForVerifiedUser("user")
    expect(tx.bookingGroup.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { customerId: "anonymous", originatedFrom: "chatbot", teamId: null },
    }))
    expect(tx.bookingGroup.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["mine"] }, customerId: "anonymous", originatedFrom: "chatbot", teamId: null },
      data: { customerId: "owner" },
    })
  })
  it.each([null, { email: "owner@example.com", emailVerified: null },
    { email: null, emailVerified: new Date() },
    { email: "chatbot-booking@norikane.studio", emailVerified: new Date() },
  ])("does not claim for unverified, missing, or service users: %j", async (user) => {
    tx.user.findUnique.mockResolvedValue(user)
    await claimChatBookingsForVerifiedUser("user")
    expect(tx.customer.findFirst).not.toHaveBeenCalled()
    expect(tx.bookingGroup.updateMany).not.toHaveBeenCalled()
  })
  it("does nothing after records have already moved", async () => {
    tx.bookingGroup.findMany.mockResolvedValue([])
    await claimChatBookingsForVerifiedUser("user")
    expect(tx.customer.upsert).not.toHaveBeenCalled()
    expect(tx.bookingGroup.updateMany).not.toHaveBeenCalled()
  })
})

describe("claimChatBookingsForEmail", () => {
  it("moves the address's anonymous chat bookings to an account that has no email of its own", async () => {
    tx.user.findUnique.mockResolvedValue({ name: "LINE の名前" })
    await expect(claimChatBookingsForEmail("line_user", " OWNER@example.com ", new Date())).resolves.toBe(1)
    expect(tx.customer.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { userId: "line_user" },
      create: { userId: "line_user", displayName: "LINE の名前" },
    }))
    expect(tx.bookingGroup.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["mine"] }, customerId: "anonymous", originatedFrom: "chatbot", teamId: null },
      data: { customerId: "owner" },
    })
  })
  it("moves nothing for an address without waiting bookings, or for the service address", async () => {
    await expect(claimChatBookingsForEmail("line_user", "nobody@example.com", new Date())).resolves.toBe(0)
    await expect(claimChatBookingsForEmail("line_user", "chatbot-booking@norikane.studio", new Date())).resolves.toBe(0)
    expect(tx.bookingGroup.updateMany).not.toHaveBeenCalled()
  })
})

describe("hasClaimableChatBookings", () => {
  it("answers whether the address has waiting chat bookings", async () => {
    await expect(hasClaimableChatBookings("Owner@example.com")).resolves.toBe(true)
    await expect(hasClaimableChatBookings("nobody@example.com")).resolves.toBe(false)
  })
})
