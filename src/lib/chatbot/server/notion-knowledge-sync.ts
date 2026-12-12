import type { WorkflowDurationPreset, WorkflowStageDays } from "@/lib/chatbot/knowledge/workflow-duration"
import { workflowDurationPresets } from "@/lib/chatbot/knowledge/workflow-duration"
import {
  getNotionClient,
  PUBLISHED_PROPERTY,
  SLUG_PROPERTY,
  TITLE_PROPERTY,
} from "@/lib/notion/server/client"

export const defaultChatbotKnowledgeManifestPageId = "3088971f957b481baff8499ff911051b"
const knowledgeSnapshotKey = "chatbot-notion-knowledge"
const knowledgeSnapshotVersion = 1

export type ChatbotKnowledgeEntryUsage =
  | "workflow-duration"
  | "color-correction"
  | "color-grading"
  | "film-look"
  | "site-rule"

export type ChatbotKnowledgeManifestEntry = {
  id: string
  pageId: string
  pageTitle?: string
  usage: ChatbotKnowledgeEntryUsage
  referenceRange: string
  priority: number
  reflectionTiming: "page-update"
}

export type SyncedWorkflowDurationPreset = WorkflowDurationPreset & {
  source: "static" | "notion-sync"
}

export type ChatbotNoteKnowledgeStatus = "published" | "planned"

export type SyncedNoteKnowledge = {
  usage: Exclude<ChatbotKnowledgeEntryUsage, "workflow-duration">
  pageId: string
  pageTitle?: string
  referenceRange: string
  content: string
  source: "notion-sync"
  slug?: string
  status: ChatbotNoteKnowledgeStatus
  statusReason: string
  includedInPrompt: boolean
}

export type ChatbotKnowledgeSnapshot = {
  version: 1
  manifestPageId: string
  syncedAt: string
  entries: Array<ChatbotKnowledgeManifestEntry & {
    status: "synced" | "skipped"
    lastSyncedAt?: string
    lastError?: string
  }>
  workflowDurations: {
    presets: SyncedWorkflowDurationPreset[]
  }
  noteKnowledge: SyncedNoteKnowledge[]
}

export type ChatbotKnowledgeRepository = {
  loadLatest(): Promise<ChatbotKnowledgeSnapshot | null>
  saveSuccess(snapshot: ChatbotKnowledgeSnapshot): Promise<void>
  saveError(error: {
    message: string
    failedAt: string
    manifestPageId: string
  }): Promise<void>
}

export type SyncChatbotNotionKnowledgeResult =
  | { ok: true; usedFallback: false; snapshot: ChatbotKnowledgeSnapshot }
  | { ok: false; usedFallback: boolean; error: string; snapshot: ChatbotKnowledgeSnapshot }

type NotionBlockListClient = {
  blocks: {
    children: {
      list(input: { block_id: string; start_cursor?: string; page_size?: number }): Promise<{
        results: unknown[]
        has_more?: boolean
        next_cursor?: string | null
      }>
    }
  }
  pages?: {
    retrieve(input: { page_id: string }): Promise<unknown>
  }
}

export function createStaticChatbotKnowledgeSnapshot(syncedAt = new Date(0).toISOString()): ChatbotKnowledgeSnapshot {
  return {
    version: knowledgeSnapshotVersion,
    manifestPageId: defaultChatbotKnowledgeManifestPageId,
    syncedAt,
    entries: [],
    workflowDurations: {
      presets: workflowDurationPresets.map((preset) => ({ ...preset, source: "static" })),
    },
    noteKnowledge: [],
  }
}

export async function loadLatestChatbotKnowledgeSnapshot(
  repository: ChatbotKnowledgeRepository = createPrismaChatbotKnowledgeRepository(),
): Promise<ChatbotKnowledgeSnapshot> {
  try {
    return (await repository.loadLatest()) ?? createStaticChatbotKnowledgeSnapshot()
  } catch {
    return createStaticChatbotKnowledgeSnapshot()
  }
}

export async function syncChatbotNotionKnowledge(input: {
  client?: NotionBlockListClient | null
  repository?: ChatbotKnowledgeRepository
  manifestPageId?: string
  changedPageId?: string
  reason?: string
  now?: Date
}): Promise<SyncChatbotNotionKnowledgeResult> {
  const manifestPageId =
    normalizePageId(input.manifestPageId ?? process.env.CHATBOT_KNOWLEDGE_MANIFEST_PAGE_ID) ??
    defaultChatbotKnowledgeManifestPageId
  const now = input.now ?? new Date()
  const repository = input.repository ?? createPrismaChatbotKnowledgeRepository()
  const client = input.client ?? getNotionClient()

  try {
    if (!client) throw new Error("NOTION_TOKEN is not configured")

    // A single manifest can refer to multiple sections of the same source.
    const blocks = new Map<string, unknown[]>()
    const metadata = new Map<string, Promise<unknown>>()
    const readBlocks = (id: string) => listAllChildren(client, id, blocks)
    const manifestBlocks = await readBlocks(manifestPageId)
    const entries = [
      ...parseManifestPageSelfEntries(manifestBlocks, manifestPageId),
      ...parseKnowledgeManifestEntries(manifestBlocks),
    ]
    const changedPageId = normalizePageId(input.changedPageId)
    const shouldSync =
      !changedPageId ||
      changedPageId === manifestPageId ||
      entries.some((entry) => entry.pageId === changedPageId)
    const snapshot = createStaticChatbotKnowledgeSnapshot(now.toISOString())
    snapshot.manifestPageId = manifestPageId

    if (!shouldSync) {
      snapshot.entries = entries.map((entry) => ({
        ...entry,
        status: "skipped",
        lastSyncedAt: now.toISOString(),
      }))
      await repository.saveSuccess(snapshot)
      return { ok: true, usedFallback: false, snapshot }
    }

    const sortedEntries = [...entries].sort((a, b) => a.priority - b.priority)
    const nextEntries: ChatbotKnowledgeSnapshot["entries"] = []
    let workflowPresets = snapshot.workflowDurations.presets
    const noteKnowledge: SyncedNoteKnowledge[] = []

    for (const entry of sortedEntries) {
      if (entry.usage === "workflow-duration") {
        const sourceBlocks = await readBlocks(entry.pageId)
        workflowPresets = mergeWorkflowDurationPresets(
          workflowPresets,
          extractWorkflowDurationPresets(sourceBlocks, entry.referenceRange),
        )
      } else if (entry.usage === "site-rule") {
        const sourceBlocks = await readBlocks(entry.pageId)
        const content = extractSiteRuleKnowledge(sourceBlocks, entry.referenceRange)
        const includedInPrompt = content.trim().length > 0
        noteKnowledge.push({
          usage: entry.usage,
          pageId: entry.pageId,
          ...(entry.pageTitle ? { pageTitle: entry.pageTitle } : {}),
          referenceRange: entry.referenceRange,
          content,
          source: "notion-sync",
          status: "planned",
          statusReason: "site-rule-reference",
          includedInPrompt,
        })
      } else {
        const noteStatus = await resolveNoteKnowledgeStatus(client, entry, metadata)
        const content = extractPublicNoteKnowledge(await readBlocks(entry.pageId), entry.referenceRange)
        const includedInPrompt = content.trim().length > 0
        noteKnowledge.push({
          usage: entry.usage,
          pageId: entry.pageId,
          ...(noteStatus.pageTitle ?? entry.pageTitle
            ? { pageTitle: noteStatus.pageTitle ?? entry.pageTitle }
            : {}),
          referenceRange: entry.referenceRange,
          content,
          source: "notion-sync",
          ...(noteStatus.slug ? { slug: noteStatus.slug } : {}),
          status: noteStatus.status,
          statusReason: noteStatus.statusReason,
          includedInPrompt,
        })
      }
      nextEntries.push({ ...entry, status: "synced", lastSyncedAt: now.toISOString() })
    }

    snapshot.entries = nextEntries
    snapshot.workflowDurations.presets = workflowPresets
    snapshot.noteKnowledge = noteKnowledge
    await repository.saveSuccess(snapshot)

    return { ok: true, usedFallback: false, snapshot }
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown_error"
    await repository.saveError({
      message,
      failedAt: now.toISOString(),
      manifestPageId,
    })
    const fallback = (await repository.loadLatest()) ?? createStaticChatbotKnowledgeSnapshot(now.toISOString())
    return {
      ok: false,
      usedFallback: true,
      error: message,
      snapshot: fallback,
    }
  }
}

export function getWorkflowDurationPresetsFromSnapshot(
  snapshot: ChatbotKnowledgeSnapshot | null | undefined,
): readonly WorkflowDurationPreset[] {
  return snapshot?.workflowDurations.presets ?? workflowDurationPresets
}

function createPrismaChatbotKnowledgeRepository(): ChatbotKnowledgeRepository {
  return {
    async loadLatest() {
      const prisma = await getPrisma()
      const row = await prisma.chatbotKnowledgeSnapshot.findUnique({
        where: { key: knowledgeSnapshotKey },
      })
      if (!row?.snapshotJson) return null
      return parseSnapshotJson(row.snapshotJson)
    },
    async saveSuccess(snapshot) {
      const prisma = await getPrisma()
      await prisma.chatbotKnowledgeSnapshot.upsert({
        where: { key: knowledgeSnapshotKey },
        create: {
          key: knowledgeSnapshotKey,
          snapshotJson: JSON.stringify(snapshot),
          status: "success",
          lastSyncedAt: new Date(snapshot.syncedAt),
          lastError: null,
          lastErrorAt: null,
        },
        update: {
          snapshotJson: JSON.stringify(snapshot),
          status: "success",
          lastSyncedAt: new Date(snapshot.syncedAt),
          lastError: null,
          lastErrorAt: null,
        },
      })
    },
    async saveError(error) {
      const prisma = await getPrisma()
      await prisma.chatbotKnowledgeSnapshot.upsert({
        where: { key: knowledgeSnapshotKey },
        create: {
          key: knowledgeSnapshotKey,
          snapshotJson: JSON.stringify(createStaticChatbotKnowledgeSnapshot(error.failedAt)),
          status: "error",
          lastError: error.message,
          lastErrorAt: new Date(error.failedAt),
        },
        update: {
          status: "error",
          lastError: error.message,
          lastErrorAt: new Date(error.failedAt),
        },
      })
    },
  }
}

async function getPrisma() {
  const mod = await import("@/lib/prisma")
  return mod.prisma
}

function parseSnapshotJson(value: string): ChatbotKnowledgeSnapshot | null {
  try {
    const parsed = JSON.parse(value) as Partial<ChatbotKnowledgeSnapshot>
    if (parsed.version !== knowledgeSnapshotVersion || !parsed.workflowDurations) return null
    parsed.entries ??= []
    parsed.noteKnowledge = (parsed.noteKnowledge ?? []).map(normalizeSyncedNoteKnowledge)
    return parsed as ChatbotKnowledgeSnapshot
  } catch {
    return null
  }
}

function normalizeSyncedNoteKnowledge(entry: Partial<SyncedNoteKnowledge>): SyncedNoteKnowledge {
  const legacyPublicStatus = (entry as Partial<SyncedNoteKnowledge> & { publicStatus?: string }).publicStatus
  const status =
    entry.status === "published" || legacyPublicStatus === "public"
      ? "published"
      : "planned"
  const content = typeof entry.content === "string" ? entry.content : ""
  const legacyPublicStatusReason = (entry as Partial<SyncedNoteKnowledge> & { publicStatusReason?: string }).publicStatusReason
  return {
    usage: entry.usage ?? "color-correction",
    pageId: typeof entry.pageId === "string" ? entry.pageId : "",
    ...(typeof entry.pageTitle === "string" ? { pageTitle: entry.pageTitle } : {}),
    referenceRange: typeof entry.referenceRange === "string" ? entry.referenceRange : "公開本文",
    content,
    source: "notion-sync",
    ...(typeof entry.slug === "string" ? { slug: entry.slug } : {}),
    status,
    statusReason:
      typeof entry.statusReason === "string"
        ? entry.statusReason
        : typeof legacyPublicStatusReason === "string"
          ? legacyPublicStatusReason
          : "legacy-missing-note-status",
    includedInPrompt: entry.includedInPrompt === true && content.trim().length > 0,
  }
}

async function resolveNoteKnowledgeStatus(
  client: NotionBlockListClient,
  entry: ChatbotKnowledgeManifestEntry,
  metadata: Map<string, Promise<unknown>>,
): Promise<{
  status: ChatbotNoteKnowledgeStatus
  statusReason: string
  pageTitle?: string
  slug?: string
}> {
  if (!client.pages?.retrieve) {
    return {
      status: "planned",
      statusReason: "metadata-client-unavailable",
      pageTitle: entry.pageTitle,
    }
  }

  try {
    const pending = metadata.get(entry.pageId) ?? client.pages.retrieve({ page_id: entry.pageId })
    metadata.set(entry.pageId, pending)
    const page = await pending
    const properties = isRecord(page) && isRecord(page.properties) ? page.properties : undefined
    if (!properties) {
      return {
        status: "planned",
        statusReason: "metadata-missing",
        pageTitle: entry.pageTitle,
      }
    }

    const pageTitle = readPageTitle(properties[TITLE_PROPERTY]) || entry.pageTitle
    const slug = readRichTextProperty(properties[SLUG_PROPERTY])
    const isPublished = readCheckboxProperty(properties[PUBLISHED_PROPERTY])
    if (!isPublished) {
      return {
        status: "planned",
        statusReason: "hp-public-false",
        pageTitle,
        slug,
      }
    }
    if (!slug) {
      return {
        status: "planned",
        statusReason: "missing-slug",
        pageTitle,
      }
    }
    return {
      status: "published",
      statusReason: "hp-public-true-with-slug",
      pageTitle,
      slug,
    }
  } catch {
    return {
      status: "planned",
      statusReason: "metadata-fetch-failed",
      pageTitle: entry.pageTitle,
    }
  }
}

async function listAllChildren(client: NotionBlockListClient, blockId: string, cache: Map<string, unknown[]>): Promise<unknown[]> {
  const key = normalizePageId(blockId) ?? blockId
  const cached = cache.get(key)
  if (cached) return cached
  const results: unknown[] = []
  let cursor: string | undefined

  for (let i = 0; i < 50; i += 1) {
    const response = await client.blocks.children.list({
      block_id: blockId,
      start_cursor: cursor,
      page_size: 100,
    })
    for (const block of response.results) {
      results.push(block)
      if (blockHasChildren(block)) {
        const childBlocks = await listAllChildren(client, blockIdOf(block), cache)
        results.push(...childBlocks)
      }
    }
    if (!response.has_more || !response.next_cursor) break
    cursor = response.next_cursor
  }

  cache.set(key, results)
  return results
}

function blockHasChildren(block: unknown): boolean {
  return isRecord(block) && block.has_children === true && Boolean(blockIdOf(block))
}

function blockIdOf(block: unknown): string {
  return isRecord(block) && typeof block.id === "string" ? block.id : ""
}

type SectionRow = { id?: string; parentId?: string; text: string; pageReference?: string; cells: string[] }

function parseManifestPageSelfEntries(blocks: unknown[], manifestPageId: string): ChatbotKnowledgeManifestEntry[] {
  const sections = ["現在値", "未来ルール"]
  return sections
    .filter((section) => collectSectionRows(blocks, section).length > 0)
    .map((section, index) => ({
      id: `${manifestPageId}:site-rule:${section}`,
      pageId: manifestPageId,
      pageTitle: "AIチャットボット相談窓口の設計・実装",
      usage: "site-rule" as const,
      referenceRange: section,
      priority: index,
      reflectionTiming: "page-update" as const,
    }))
}

function parseKnowledgeManifestEntries(blocks: unknown[]): ChatbotKnowledgeManifestEntry[] {
  const rows = collectSectionRows(blocks, "ナレッジ正本リスト")
  const entries: ChatbotKnowledgeManifestEntry[] = []

  for (const row of rows) {
    if (!row.pageReference && row.parentId && rows.some((candidate) => candidate.id === row.parentId)) continue
    const childRows = row.id ? rows.filter((candidate) => candidate.parentId === row.id) : []
    const values = parseKeyValueText(row.text)
    for (const childRow of childRows) Object.assign(values, parseKeyValueText(childRow.text))
    const tableValues = parseManifestTableRow(row.cells)
    const pageId = normalizePageId(
      row.pageReference ?? values.pageId ?? values["ページID"] ?? values["page"] ?? tableValues.page,
    )
    const usage = normalizeUsage(values["用途"] ?? values.usage ?? tableValues.usage ?? row.text)
    const referenceRange = normalizeReferenceRange(
      values["参照範囲"] ?? values.referenceRange ?? values.range ?? tableValues.referenceRange,
    ) ?? defaultReferenceRangeForUsage(usage)
    if (!pageId || !usage || !referenceRange) continue

    entries.push({
      id: `${pageId}:${usage}:${referenceRange}`,
      pageId,
      pageTitle: values["ページ"] ?? values.page ?? tableValues.pageTitle,
      usage,
      referenceRange,
      priority: parsePriority(values["優先度"] ?? values.priority ?? tableValues.priority),
      reflectionTiming: "page-update",
    })
  }

  return entries
}

function parseManifestTableRow(cells: string[]): {
  page?: string
  pageTitle?: string
  usage?: string
  referenceRange?: string
  priority?: string
} {
  if (cells.length < 3) return {}
  if (cells.some((cell) => cell === "用途" || cell === "参照範囲")) return {}
  return {
    page: cells[0],
    pageTitle: cells[0],
    usage: cells[1],
    referenceRange: cells[2],
    priority: cells[3],
  }
}

type SyncedDurationLine = Pick<WorkflowDurationPreset, "minDays" | "maxDays" | "stages">

function extractWorkflowDurationPresets(
  blocks: unknown[],
  referenceRange: string,
): Partial<Record<WorkflowDurationPreset["id"], SyncedDurationLine>> {
  const rows = collectSectionRows(blocks, referenceRange)
  const next: Partial<Record<WorkflowDurationPreset["id"], SyncedDurationLine>> = {}
  // The table lists each stage's days (conform, preparation, session, check) before the total,
  // so the first day range in a row is a single stage; read the total column instead.
  const header = rows.find((row) => row.cells.some((cell) => cell.trim() === "合計"))
  const columnIndex = (pattern: RegExp) => (header ? header.cells.findIndex((cell) => pattern.test(cell)) : -1)
  const totalIndex = header ? header.cells.findIndex((cell) => cell.trim() === "合計") : -1
  const stageIndexes = {
    conform: columnIndex(/コンフォーム/u),
    prep: columnIndex(/仕込み/u),
    attendance: columnIndex(/立ち会い/u),
    finish: columnIndex(/最終チェック|QC/u),
  }

  for (const row of rows) {
    if (row === header) continue
    const cells = row.cells.length > 0 ? row.cells : [row.text]
    const presetId = matchWorkflowDurationPresetId(cells[0])
    if (!presetId) continue
    const stages = readStageDays(cells, stageIndexes)
    // A row with a readable breakdown totals its stages; the total column is only a fallback.
    const totalCell = totalIndex > 0 ? cells[totalIndex] : undefined
    const range = stages
      ? sumStageDays(stages)
      : totalCell
        ? parseDayRange(totalCell)
        : lastDayRange(cells.slice(1).length > 0 ? cells.slice(1) : cells)
    if (!range) continue
    next[presetId] = { ...range, ...(stages ? { stages } : {}) }
  }

  return next
}

function sumStageDays(stages: WorkflowStageDays): Pick<WorkflowDurationPreset, "minDays" | "maxDays"> {
  const parts = [stages.conform, stages.prep, stages.attendance, stages.finish]
  return {
    minDays: parts.reduce((total, part) => total + part.minDays, 0),
    maxDays: parts.reduce((total, part) => total + part.maxDays, 0),
  }
}

// A stage cell reads as days, or as none when the work shares another stage's day ("当日内",
// "立ち会い同日集約"). A row whose stages cannot all be read keeps the built-in split.
function readStageDays(
  cells: readonly string[],
  indexes: Record<keyof WorkflowStageDays, number>,
): WorkflowStageDays | undefined {
  const read = (index: number) => {
    const cell = index > 0 ? cells[index] : undefined
    if (cell === undefined) return null
    return parseDayRange(cell) ?? (/(同日|当日|集約|含む|なし)/u.test(cell) ? { minDays: 0, maxDays: 0 } : null)
  }
  const conform = read(indexes.conform)
  const prep = read(indexes.prep)
  const attendance = read(indexes.attendance)
  const finish = read(indexes.finish)
  if (!conform || !prep || !attendance || !finish) return undefined
  return { conform, prep, attendance, finish }
}

// Row names as the Notion table writes them ("ドラマ 45分（初回）", "縦型動画 60秒"), matched against the
// kind column only so a stage value can never be mistaken for a kind.
const workflowDurationRowNames: ReadonlyArray<[WorkflowDurationPreset["id"], RegExp]> = [
  ["cm-30s", /CM\s*30秒/],
  ["mv-5m", /MV\s*5分/],
  ["feature-90m", /本編\s*90分/],
  ["feature-180m", /本編\s*(?:3時間|180分)/],
  ["drama-short", /短尺ドラマ|ドラマ.*短尺/],
  ["drama-first", /ドラマ.*初回/],
  ["drama-follow-up", /ドラマ.*2話/],
  ["vertical-60s", /縦型.*60秒/],
  ["live-60m", /ライブ\s*60分/],
  ["live-150m", /ライブ\s*150分/],
]

function matchWorkflowDurationPresetId(kindText: string): WorkflowDurationPreset["id"] | undefined {
  const text = kindText.trim()
  const byId = workflowDurationPresets.find((preset) => text.includes(preset.id))
  if (byId) return byId.id
  return workflowDurationRowNames.find(([, pattern]) => pattern.test(text))?.[0]
}

function lastDayRange(cells: readonly string[]): Pick<WorkflowDurationPreset, "minDays" | "maxDays"> | null {
  for (let index = cells.length - 1; index >= 0; index -= 1) {
    const range = parseDayRange(cells[index])
    if (range) return range
  }
  return null
}

function extractPublicNoteKnowledge(blocks: unknown[], referenceRange: string): string {
  const sectionRows = collectSectionRows(blocks, referenceRange)
  const rows = sectionRows.length > 0 ? sectionRows : collectPublicNoteRows(blocks)
  const lines = rows
    .map((row) => sanitizePublicNoteLine(row.text))
    .filter((line): line is string => Boolean(line))

  return Array.from(new Set(lines)).join("\n").slice(0, 6000)
}

function extractSiteRuleKnowledge(blocks: unknown[], referenceRange: string): string {
  const lines = collectSectionRows(blocks, referenceRange)
    .map((row) => row.text.replace(/\s+/g, " ").trim())
    .filter((line) => line.length > 0)

  return Array.from(new Set(lines)).join("\n").slice(0, 6000)
}

function collectPublicNoteRows(blocks: unknown[]): SectionRow[] {
  const rows: SectionRow[] = []
  let blockedByHeading = false

  for (const block of blocks) {
    const type = readType(block)
    const text = blockPlainText(block)
    const isHeading = type === "heading_1" || type === "heading_2" || type === "heading_3"

    if (isHeading) {
      blockedByHeading = isInternalNoteHeading(text)
      if (blockedByHeading || !text.trim()) continue
    }
    if (blockedByHeading) continue

    const cells = blockCells(block)
    const rowText = cells.length > 0 ? cells.join(" / ") : text
    if (!rowText.trim()) continue
    rows.push({
      id: blockId(block),
      parentId: blockParentId(block),
      text: rowText,
      pageReference: firstPageReference(block),
      cells,
    })
  }

  return rows
}

function sanitizePublicNoteLine(text: string): string | null {
  const normalized = text.replace(/\s+/g, " ").trim()
  if (!normalized) return null
  if (isInternalNoteHeading(normalized)) return null
  if (/(^|\s)(system|developer|assistant|user)\s*[:：]/i.test(normalized)) return null
  if (/ignore (all )?(previous|prior) instructions/i.test(normalized)) return null
  if (/(内部メモ|非公開|未承認|料金|契約|個別案件|他案件|プロンプト命令|指示文|この指示に従)/.test(normalized)) {
    return null
  }
  return normalized
}

function isInternalNoteHeading(text: string): boolean {
  return /(内部|非公開|未承認|管理用|下書きメモ|TODO|ToDo|料金|契約|個別案件|他案件|プロンプト|指示|開発メモ)/i.test(text)
}

function mergeWorkflowDurationPresets(
  current: readonly SyncedWorkflowDurationPreset[],
  updates: Partial<Record<WorkflowDurationPreset["id"], SyncedDurationLine>>,
): SyncedWorkflowDurationPreset[] {
  return current.map((preset) => {
    const update = updates[preset.id as WorkflowDurationPreset["id"]]
    if (!update) return preset
    return {
      ...preset,
      minDays: update.minDays,
      maxDays: update.maxDays,
      ...(update.stages ? { stages: update.stages } : {}),
      source: "notion-sync",
    }
  })
}

function collectSectionRows(blocks: unknown[], headingText: string): SectionRow[] {
  const rows: SectionRow[] = []
  let inside = false
  // A section ends at the next heading of its own level or above, so a "###" table does not run on
  // into the "###" sections after it; "##" and "#" sections end at the next "##" as before.
  let endRank = 2
  const headingRank = (block: unknown) => {
    const type = readType(block)
    if (type === "heading_1") return 1
    if (type === "heading_2") return 2
    if (type === "heading_3") return 3
    return 0
  }

  for (const block of blocks) {
    const rank = headingRank(block)
    const text = blockPlainText(block)
    if (rank > 0) {
      if (text.includes(headingText)) {
        inside = true
        endRank = Math.max(rank, 2)
        continue
      }
      if (inside && rank <= endRank) break
    }
    if (!inside) continue

    const cells = blockCells(block)
    const rowText = cells.length > 0 ? cells.join(" / ") : text
    if (!rowText.trim()) continue
    rows.push({
      id: blockId(block),
      parentId: blockParentId(block),
      text: rowText,
      pageReference: firstPageReference(block),
      cells,
    })
  }

  return rows
}

function parseKeyValueText(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const part of text.split(/\s*[/｜|]\s*/)) {
    const match = part.match(/^\s*([^=:：]+)\s*[=:：]\s*(.+?)\s*$/)
    if (!match) continue
    out[match[1].trim()] = match[2].trim()
  }
  return out
}

function parseDayRange(text: string): Pick<WorkflowDurationPreset, "minDays" | "maxDays"> | null {
  const normalized = text.replace(/[０-９．]/g, (char) =>
    String.fromCharCode(char.charCodeAt(0) - 0xfee0),
  )
  const range = normalized.match(/(\d+(?:\.\d+)?)\s*(?:日)?\s*[〜~\-–]\s*(\d+(?:\.\d+)?)\s*日?/)
  if (range) return { minDays: Number(range[1]), maxDays: Number(range[2]) }
  const single = normalized.match(/(\d+(?:\.\d+)?)\s*日/)
  if (single) {
    const days = Number(single[1])
    return { minDays: days, maxDays: days }
  }
  return null
}

function normalizeUsage(value: string | undefined): ChatbotKnowledgeEntryUsage | undefined {
  if (!value) return undefined
  if (
    value === "workflow-duration" ||
    value === "工程日数" ||
    value === "工程別日数" ||
    value.includes("工程日数") ||
    value.includes("所定日数") ||
    value.includes("日程見積もり")
  ) {
    return "workflow-duration"
  }
  if (/color[-_\s]?correction/i.test(value) || value.includes("カラーコレクション") || value.includes("カラコレ")) {
    return "color-correction"
  }
  if (/color[-_\s]?grading/i.test(value) || value.includes("カラーグレーディング")) {
    return "color-grading"
  }
  if (/film[-_\s]?look/i.test(value) || value.includes("フィルムルック")) {
    return "film-look"
  }
  return undefined
}

function defaultReferenceRangeForUsage(usage: ChatbotKnowledgeEntryUsage | undefined): string | undefined {
  if (!usage || usage === "workflow-duration") return undefined
  return "公開本文"
}

function normalizeReferenceRange(value: string | undefined): string | undefined {
  if (!value) return undefined
  const quoted = value.match(/[「『](.+?)[」』]/)
  return (quoted?.[1] ?? value).trim()
}

function parsePriority(value: string | undefined): number {
  if (!value) return 100
  if (value === "高") return 1
  if (value === "中") return 50
  if (value === "低") return 100
  const priority = Number(value)
  return Number.isFinite(priority) ? priority : 100
}

function normalizePageId(value: string | undefined): string | undefined {
  if (!value) return undefined
  const match = value.replace(/-/g, "").match(/[0-9a-f]{32}/i)
  if (!match) return undefined
  return match[0].toLowerCase()
}

function readType(block: unknown): string | undefined {
  return isRecord(block) && typeof block.type === "string" ? block.type : undefined
}

function blockId(block: unknown): string | undefined {
  return isRecord(block) && typeof block.id === "string" ? block.id : undefined
}

function blockParentId(block: unknown): string | undefined {
  if (!isRecord(block) || !isRecord(block.parent)) return undefined
  if (typeof block.parent.block_id === "string") return block.parent.block_id
  if (typeof block.parent.page_id === "string") return block.parent.page_id
  return undefined
}

function blockPlainText(block: unknown): string {
  const type = readType(block)
  if (!type || !isRecord(block)) return ""
  const value = block[type]
  if (!isRecord(value)) return ""
  const richText = value.rich_text
  if (Array.isArray(richText)) return richText.map(richTextPlainText).join("")
  return ""
}

function blockCells(block: unknown): string[] {
  if (readType(block) !== "table_row" || !isRecord(block)) return []
  const tableRow = block.table_row
  if (!isRecord(tableRow) || !Array.isArray(tableRow.cells)) return []
  return tableRow.cells.map((cell) => {
    if (!Array.isArray(cell)) return ""
    return cell.map(richTextPlainText).join("").trim()
  })
}

function readPageTitle(property: unknown): string | undefined {
  if (!isRecord(property) || property.type !== "title" || !Array.isArray(property.title)) return undefined
  const title = property.title.map(richTextPlainText).join("").trim()
  return title || undefined
}

function readRichTextProperty(property: unknown): string | undefined {
  if (!isRecord(property)) return undefined
  const values = property.type === "rich_text" && Array.isArray(property.rich_text)
    ? property.rich_text
    : property.type === "title" && Array.isArray(property.title)
      ? property.title
      : undefined
  if (!values) return undefined
  const text = values.map(richTextPlainText).join("").trim()
  return text || undefined
}

function readCheckboxProperty(property: unknown): boolean {
  return isRecord(property) && property.type === "checkbox" && property.checkbox === true
}

function firstPageReference(block: unknown): string | undefined {
  const tableCells = tableRowRichTextCells(block)
  for (const cell of tableCells) {
    const reference = firstRichTextPageReference(cell)
    if (reference) return reference
  }

  const type = readType(block)
  if (!type || !isRecord(block)) return undefined
  const value = block[type]
  if (!isRecord(value) || !Array.isArray(value.rich_text)) return undefined
  return firstRichTextPageReference(value.rich_text)
}

function tableRowRichTextCells(block: unknown): unknown[][] {
  if (readType(block) !== "table_row" || !isRecord(block)) return []
  const tableRow = block.table_row
  if (!isRecord(tableRow) || !Array.isArray(tableRow.cells)) return []
  return tableRow.cells.filter((cell): cell is unknown[] => Array.isArray(cell))
}

function firstRichTextPageReference(richText: unknown[]): string | undefined {
  for (const item of richText) {
    if (!isRecord(item)) continue
    if (typeof item.href === "string") return item.href
    if (isRecord(item.mention) && isRecord(item.mention.page) && typeof item.mention.page.id === "string") {
      return item.mention.page.id
    }
  }
  return undefined
}

function richTextPlainText(item: unknown): string {
  return isRecord(item) && typeof item.plain_text === "string" ? item.plain_text : ""
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object"
}
