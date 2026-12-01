import { describe, expect, it } from 'vitest'
import { normalizePaletteText } from './normalized-text'
import { buildPaletteTabDocument } from './tab-document'
import { matchPaletteTabDocument, preparePaletteTabQuery } from './tab-match'

function matchTab(query: string, title: string) {
  const prepared = preparePaletteTabQuery(query)
  if (!prepared) {
    throw new Error(`query "${query}" did not prepare`)
  }
  const document = buildPaletteTabDocument({
    id: 'tab-1',
    title,
    secondaryTexts: [`docs/${title}`],
    containerSecondaryTexts: [],
    worktreeName: 'notes',
    branch: 'main',
    repoName: 'acme/notes'
  })
  return matchPaletteTabDocument(document, prepared)
}

describe('normalizePaletteText', () => {
  it.each(['café', 'ガイド', '회의록'])('folds decomposed %s to the composed form', (text) => {
    expect(normalizePaletteText(text.normalize('NFD')).normalized).toBe(text.normalize('NFC'))
  })

  it('maps each composed Hangul syllable back to its decomposed source range', () => {
    const source = '회의록'.normalize('NFD')
    const text = normalizePaletteText(source)
    expect(Array.from(text.starts ?? [])).toEqual([0, 2, 4])
    expect(Array.from(text.ends ?? [])).toEqual([2, 4, 7])
  })
})

describe('tab palette with a Hangul file name stored decomposed', () => {
  it('matches a decomposed title from a composed query', () => {
    expect(matchTab('회의록', '회의록.md'.normalize('NFD'))).not.toBeNull()
  })

  it('matches a composed title from a decomposed query', () => {
    expect(matchTab('회의록'.normalize('NFD'), '회의록.md')).not.toBeNull()
  })
})
