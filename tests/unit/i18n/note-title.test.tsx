import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { generateMetadata } from '@/app/i18n/[locale]/[[...path]]/page'
import { getLocalizedDocument } from '@/lib/i18n/documents'
import { readTranslation } from '@/lib/i18n/service'
import { SITE_BRAND_NAME_EN, SITE_DESCRIPTION, SITE_TAGLINE } from '@/lib/site-brand'

vi.mock('server-only', () => ({}))
vi.mock('@/app/(ja)/page', () => ({ default: () => null }))
vi.mock('@/app/(ja)/privacy/page', () => ({ default: () => null, metadata: {} }))
vi.mock('@/app/(ja)/terms/page', () => ({ default: () => null, metadata: {} }))
vi.mock('@/app/(ja)/notes/[slug]/page', async () => {
  const { JsonLd, buildNoteJsonLd } = await import('@/lib/hp/structured-data')
  return { default: async ({ params }: { params: Promise<{ slug: string }> }) => {
    const { slug } = await params
    return slug === 'json-ld'
      ? <JsonLd data={buildNoteJsonLd({ slug, title: 'ノートの見出し', description: '抜粋', lastEditedTime: '2026-10-10T07:33:00.000Z' })} />
      : <h1>ノートの見出し</h1>
  } }
})
vi.mock('@/lib/notion/server/fetch-note', () => ({
  getPublishedNoteBySlug: async () => ({ title: 'ノートの見出し', blocks: [] }),
}))
vi.mock('@/lib/i18n/redis', () => ({ translationStore: () => ({}) }))
vi.mock('@/lib/i18n/service', () => ({ readTranslation: vi.fn() }))

it('uses the existing heading translation for all localized note titles', async () => {
  vi.mocked(readTranslation).mockResolvedValue({
    ready: true,
    missing: [],
    dictionary: {
      'ノートの見出し': 'Translated heading',
      'ノートの見出し | のりかね映像設計室': 'Old separately translated title',
    },
  })

  const document = await getLocalizedDocument('en', '/notes/correction')
  const metadata = await generateMetadata({ params: Promise.resolve({ locale: 'en', path: ['notes', 'correction'] }) })
  const title = `Translated heading | ${SITE_BRAND_NAME_EN}`

  expect(renderToStaticMarkup(document?.tree)).toBe('<h1>Translated heading</h1>')
  expect(metadata).toMatchObject({ title: { absolute: title }, openGraph: { title }, twitter: { title } })
  expect(vi.mocked(readTranslation).mock.calls[0][0].segments).not.toContain('ノートの見出し | のりかね映像設計室')
})

it('uses the displayed Japanese heading while an unpublished translation is incomplete', async () => {
  vi.mocked(readTranslation).mockResolvedValue({
    ready: false,
    missing: [],
    dictionary: { 'ノートの見出し': 'Translated heading' },
  })

  const document = await getLocalizedDocument('en', '/notes/correction')

  expect(renderToStaticMarkup(document?.tree)).toBe('<h1>ノートの見出し</h1>')
  expect(document?.title).toBe(`ノートの見出し | ${SITE_BRAND_NAME_EN}`)
})

it('gives structured data the absolute URL of the localized note', async () => {
  vi.mocked(readTranslation).mockResolvedValue({ ready: true, missing: [], dictionary: { 'ノートの見出し': 'Translated heading' } })

  const document = await getLocalizedDocument('en', '/notes/json-ld')
  const data = JSON.parse(renderToStaticMarkup(document?.tree).replace(/<[^>]+>/g, ''))

  expect(data).toMatchObject({
    headline: 'Translated heading',
    url: 'https://norikane.studio/en/notes/json-ld',
    mainEntityOfPage: 'https://norikane.studio/en/notes/json-ld',
    author: { url: 'https://norikane.studio' },
  })
})

it('uses the search description for the localized home page and keeps the tagline on share cards', async () => {
  vi.mocked(readTranslation).mockResolvedValue({ ready: true, missing: [], dictionary: { [SITE_DESCRIPTION]: 'Search text', [SITE_TAGLINE]: 'Tagline' } })

  const metadata = await generateMetadata({ params: Promise.resolve({ locale: 'en' }) })

  expect(metadata).toMatchObject({ description: 'Search text', openGraph: { description: 'Tagline' }, twitter: { description: 'Tagline' } })
})
