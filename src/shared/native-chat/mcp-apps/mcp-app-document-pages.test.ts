import { expect, it } from 'vitest'
import { mcpAppDocumentPage, readMcpAppPages } from './mcp-app-document-pages'

it('round trips escaped HTML without splitting a pair or mixing revisions', async () => {
  const html = `${'\\'.repeat(128 * 1024 - 1)}\u{1f30d}${'\u0001'.repeat(200000)}`
  const snapshot = { html, input: { id: 1 }, result: { content: [] } }
  const page = (offset = 0) => mcpAppDocumentPage(snapshot, 'v1', offset)
  expect(page(1)).toEqual({ ok: false, reason: 'gone' })
  expect(page(128 * 1024)).toEqual({ ok: false, reason: 'gone' })
  const first = page()
  expect(first.ok && first.snapshot.html.endsWith('\\')).toBe(true)
  expect(await readMcpAppPages('v1', async ({ htmlOffset }) => page(htmlOffset))).toEqual(snapshot)
  expect(
    await readMcpAppPages('v1', async ({ htmlOffset }) =>
      htmlOffset ? mcpAppDocumentPage(snapshot, 'v2', htmlOffset) : page()
    )
  ).toBeNull()
})

it('bounds decoded UTF-8 bytes and accepts unversioned replies only for legacy rows', async () => {
  const snapshot = { html: '漢'.repeat(1_500_000), input: null, result: null }
  const read = (offset = 0) => mcpAppDocumentPage(snapshot, 'v1', offset)
  expect(await readMcpAppPages('v1', async ({ htmlOffset }) => read(htmlOffset))).toBeNull()

  const legacy = { ...snapshot, html: '<p>legacy</p>' }
  const unversioned = async () => ({ ok: true as const, snapshot: legacy })
  expect(await readMcpAppPages('v1', unversioned)).toBeNull()
  expect(await readMcpAppPages(undefined, unversioned)).toEqual(legacy)
})
