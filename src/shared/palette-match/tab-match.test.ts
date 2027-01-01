import { describe, expect, it } from 'vitest'
import { buildPaletteTabDocument } from './tab-document'
import { matchPaletteTabDocument, preparePaletteTabQuery } from './tab-match'

function match(
  query: string,
  paths: { secondary: string[]; container: string[] },
  title = 'app.ts'
) {
  const prepared = preparePaletteTabQuery(query)
  if (!prepared) {
    throw new Error(`query "${query}" did not prepare`)
  }
  const document = buildPaletteTabDocument({
    id: 'tab-1',
    title,
    secondaryTexts: paths.secondary,
    containerSecondaryTexts: paths.container,
    worktreeName: 'Notification revamp',
    branch: 'demo/notification-revamp',
    repoName: 'acme/orca'
  })
  return matchPaletteTabDocument(document, prepared)
}

describe('editor tab titles with a Turkish İ', () => {
  const NO_PATHS = { secondary: [], container: [] }

  it.each([
    ['ist', 'İstanbul.md', 3],
    ['İst', 'istanbul.md', 3],
    ['bil', 'BİLGİ.md', 3]
  ])('matches %s against the Turkish title %s', (query, title, end) => {
    expect(match(query, NO_PATHS, title)?.titleRanges).toEqual([{ start: 0, end }])
  })
})

describe('tab titles with an acronym', () => {
  const NO_PATHS = { secondary: [], container: [] }

  it.each([
    ['server', 'MCPServer.ts', 'exact-visible', 3, 9],
    ['serber', 'MCPServer.ts', 'fuzzy-evidence', 3, 9],
    ['état', 'MCPE\u0301tat.ts', 'exact-visible', 3, 8],
    ['urks', 'Fix URLs', 'fuzzy-evidence', 4, 8],
    ['oath', 'Fix OAuth login', 'fuzzy-evidence', 4, 9],
    ['oauth', 'OAuthClient.ts', 'exact-visible', 0, 5]
  ])('matches %s against %s', (query, title, qualityClass, start, end) => {
    expect(match(query, NO_PATHS, title)).toMatchObject({
      qualityClass,
      titleRanges: [{ start, end }]
    })
  })
})

it('finds a tab by a typed title with a standalone dash', () => {
  // Why: the lone `-` token matched no field, so typing the exact title found nothing.
  const NO_PATHS = { secondary: [], container: [] }
  expect(match('Release Notes - Q4.md', NO_PATHS, 'Release Notes - Q4.md')).not.toBeNull()
  expect(match('-', NO_PATHS, 'Release Notes - Q4.md')).toBeNull()
})
