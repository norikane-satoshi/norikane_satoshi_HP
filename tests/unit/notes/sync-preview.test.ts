// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest"
import { syncOnePage } from "../../../scripts/diagrams/sync-preview.mjs"

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it.each([true, false])("lists previews once plus once per changed image (dryRun=%s)", async dryRun => {
  const slugs = ["correction-control-math", "correction-exposure-bracket"]
  const markers = slugs.map(slug => ({
    id: slug, type: "paragraph", paragraph: { rich_text: [{ plain_text: `[[diagram:${slug}]]` }] },
  }))
  const preview = (slug: string) => ({
    id: slug + "-image", type: "image", image: { caption: [{ plain_text: "__preview__:" + slug }] },
  })
  const images = [preview(slugs[0])]
  const methods: string[] = []
  vi.stubEnv("NOTION_API_KEY", "test")
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const method = init.method ?? "GET"
    methods.push(method)
    if (method === "GET") return Response.json({ results: [...markers, ...images] })
    if (method === "POST") return Response.json({ id: "upload", upload_url: "https://example.invalid" })
    if (method !== "PATCH") throw new Error(url)
    images.push(preview(slugs[1]))
    return Response.json({ results: images.slice(-1) })
  })

  const result = await syncOnePage({ pageId: "sample", slugs, dryRun, noArchive: true })
  expect(methods).toEqual(dryRun ? ["GET"] : ["GET", "POST", "POST", "PATCH", "GET"])
  expect(result.initial_block_count).toBe(3)
  expect(result.final_block_count).toBe(dryRun ? 3 : 4)
  expect(result.preview_counts).toEqual(dryRun ? { [slugs[0]]: 1 } : { [slugs[0]]: 1, [slugs[1]]: 1 })
})
