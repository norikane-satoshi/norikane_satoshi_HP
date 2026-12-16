// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { HERO_CLIPS } from "@/components/hp/featured-works-data"

vi.mock("next/image", () => ({ default: () => null }))

const PLAYING = 1
const FIRST = HERO_CLIPS[0].videoId

type Events = {
  onReady: (event: { target: unknown }) => void
  onStateChange: (event: { data: number; target: unknown }) => void
}

/** 準備と再生開始にかかる時間を決められる、YouTube の代わりの再生枠。 */
let readyDelay: (created: number) => number
let playDelay: (loaded: number) => number
let visibility: DocumentVisibilityState
let intersect: (...values: boolean[]) => void
let root: Root
let container: HTMLElement

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  readyDelay = () => 500
  playDelay = () => 500
  visibility = "visible"
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility)
  let created = 0
  let loaded = 0
  class Player {
    timer = 0
    constructor(_host: HTMLElement, { events }: { events: Events }) {
      this.events = events
      this.timer = window.setTimeout(() => events.onReady({ target: this }), readyDelay(created++))
    }
    events: Events
    loadVideoById() {
      window.clearTimeout(this.timer)
      this.timer = window.setTimeout(
        () => this.events.onStateChange({ data: PLAYING, target: this }),
        playDelay(loaded++),
      )
    }
    pauseVideo() {
      window.clearTimeout(this.timer)
    }
    destroy() {
      window.clearTimeout(this.timer)
    }
    mute() {}
    unloadModule() {}
  }
  vi.stubGlobal("YT", { Player, PlayerState: { ENDED: 0, PLAYING } })
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        intersect = (...values) => callback(values.map((isIntersecting) => ({ isIntersecting })))
      }
      observe() {}
      disconnect() {}
    },
  )
  container = document.body.appendChild(document.createElement("div"))
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function open() {
  const { HeroSection } = await import("@/components/hp/hero-section")
  root = createRoot(container)
  await act(async () => root.render(<HeroSection />))
}
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
const shown = () => container.querySelector<HTMLElement>("#home")!.dataset.hpHeroClip

describe("ヒーローの最初の場面", () => {
  it("すぐ再生できれば最初の場面を見せる", async () => {
    await open()
    await wait(7000)
    expect(shown()).toBe(FIRST)
  })

  it("再生開始に毎回 10 秒かかる回線でも、最初の場面を見せる", async () => {
    playDelay = () => 10_000
    await open()
    await wait(60_000)
    expect(shown()).not.toBe("")
  })

  it("1 回目の読み込みが止まったら、飛ばさずに同じ場面を読み直す", async () => {
    playDelay = (loaded) => (loaded === 0 ? 1e9 : 500)
    await open()
    await wait(16_000)
    expect(shown()).toBe(FIRST)
  })

  it("再生枠の準備が終わらないときは作り直す", async () => {
    readyDelay = (created) => (created === 0 ? 1e9 : 500)
    await open()
    await wait(16_000)
    expect(shown()).toBe(FIRST)
  })

  it("裏のタブで開かれたときは、表に出てから最初の場面を流す", async () => {
    visibility = "hidden"
    playDelay = () => (visibility === "hidden" ? 1e9 : 500)
    await open()
    await wait(60_000)
    visibility = "visible"
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")))
    await wait(7000)
    expect(shown()).toBe(FIRST)
  })

  it("見え方の通知がまとめて届いたら、最後の状態に従う", async () => {
    await open()
    await act(async () => intersect(false, true))
    await wait(7000)
    expect(shown()).toBe(FIRST)
  })
})
