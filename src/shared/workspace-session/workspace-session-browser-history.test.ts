import { expect, it } from 'vitest'
import { normalizeBrowserHistoryEntries } from './workspace-session-browser-history'

it('keeps a path and its trailing-slash form as separate rows, but not the bare origin', () => {
  const entry = (url: string, lastVisitedAt: number) => ({
    url,
    normalizedUrl: '',
    title: url,
    lastVisitedAt,
    visitCount: 1
  })
  const rows = normalizeBrowserHistoryEntries([
    entry('https://example.com/docs', 4),
    entry('https://example.com/docs/', 3),
    entry('https://Example.com/', 2),
    entry('https://example.com', 1),
    entry('https://example.com/?', 0.5)
  ])
  expect(rows.map((row) => [row.url, row.normalizedUrl])).toEqual([
    ['https://example.com/docs', 'https://example.com/docs'],
    ['https://example.com/docs/', 'https://example.com/docs/'],
    ['https://Example.com/', 'https://example.com'],
    ['https://example.com/?', 'https://example.com/?']
  ])
})
