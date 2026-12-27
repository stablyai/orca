import { describe, expect, it } from 'vitest'
import { normalizePaletteText } from './normalized-text'
import { buildPaletteTabDocument } from './tab-document'
import { matchPaletteTabDocument, preparePaletteTabQuery } from './tab-match'
import { segmentPaletteText } from './text-segments'

function wordsOf(text: string): string[] {
  return segmentPaletteText(normalizePaletteText(text)).words.map((word) => word.text)
}

function matchTab(title: string, query: string) {
  const prepared = preparePaletteTabQuery(query)
  if (!prepared) {
    throw new Error(`query "${query}" did not prepare`)
  }
  const document = buildPaletteTabDocument({
    id: 'tab-1',
    title,
    secondaryTexts: [],
    worktreeName: 'main',
    branch: 'main',
    repoName: 'acme/orca'
  })
  return matchPaletteTabDocument(document, prepared)
}

describe('segmentPaletteText', () => {
  it('splits acronym-prefixed PascalCase identifiers at the trailing word boundary', () => {
    expect(wordsOf('MCPServer.ts')).toEqual(['mcp', 'server', 'ts'])
    expect(wordsOf('HTTPClient')).toEqual(['http', 'client'])
    expect(wordsOf('getHTTPResponse')).toEqual(['get', 'http', 'response'])
    expect(wordsOf('XMLHttpRequest')).toEqual(['xml', 'http', 'request'])
  })

  it('keeps all-uppercase acronyms, standard camelCase, and digit boundaries intact', () => {
    expect(wordsOf('MCP')).toEqual(['mcp'])
    expect(wordsOf('README.md')).toEqual(['readme', 'md'])
    expect(wordsOf('camelCaseWord')).toEqual(['camel', 'case', 'word'])
    expect(wordsOf('UTF8Decoder')).toEqual(['utf', '8', 'decoder'])
  })

  it('splits acronym boundaries accurately with non-ASCII letters', () => {
    expect(wordsOf('MCP\u0130stanbul')).toEqual(['mcp', 'istanbul'])
    expect(wordsOf('BI\u0307LGI\u0307')).toEqual(['bilgi'])
  })
})

describe('palette tab matching for acronym-prefixed PascalCase titles', () => {
  it('matches the trailing word as exact-visible instead of partial-evidence', () => {
    const match = matchTab('MCPServer.ts', 'server')
    expect(match?.qualityClass).toBe('exact-visible')
    expect(match?.titleRanges).toEqual([{ start: 3, end: 9 }])
  })

  it('matches the leading acronym as exact-visible and still matches the full identifier', () => {
    const acronymMatch = matchTab('MCPServer.ts', 'mcp')
    expect(acronymMatch?.qualityClass).toBe('exact-visible')
    expect(acronymMatch?.titleRanges).toEqual([{ start: 0, end: 3 }])

    const fullMatch = matchTab('MCPServer.ts', 'mcpserver')
    expect(fullMatch?.qualityClass).toBe('visible-prefix')
    expect(fullMatch?.titleRanges).toEqual([{ start: 0, end: 9 }])
  })

  it('matches single-letter prefix and one-edit typo queries on the trailing word', () => {
    const singleChar = matchTab('MCPServer.ts', 's')
    expect(singleChar?.qualityClass).toBe('visible-prefix')
    expect(singleChar?.titleRanges).toEqual([{ start: 3, end: 4 }])

    const typo = matchTab('MCPServer.ts', 'serber')
    expect(typo?.qualityClass).toBe('fuzzy-evidence')
    expect(typo?.titleRanges).toEqual([{ start: 3, end: 9 }])
  })
})
