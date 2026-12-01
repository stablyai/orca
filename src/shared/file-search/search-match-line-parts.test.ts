import { describe, expect, it } from 'vitest'
import { searchMatchLineParts } from './search-match-line-parts'

function partsFor(lineContent: string, match: string) {
  const column = lineContent.indexOf(match) + 1
  return searchMatchLineParts({ lineContent, column, matchLength: match.length })
}

describe('searchMatchLineParts', () => {
  it('keeps a short prefix whole', () => {
    expect(partsFor('const value = TOKEN', 'TOKEN')).toEqual({
      before: 'const value = ',
      match: 'TOKEN',
      after: ''
    })
  })

  it('does not open the shortened prefix on half of an emoji', () => {
    const { before } = partsFor(`a ${'🎉'.repeat(13)} TOKEN here`, 'TOKEN')
    expect(before).toBe(`…${'🎉'.repeat(12)} `)
  })

  it('does not open the shortened prefix on an accent cut from its letter', () => {
    const line = `${'x'.repeat(10)}é${'y'.repeat(24)} TOKEN`
    const { before } = partsFor(line, 'TOKEN')
    expect(before).toBe(`…${'y'.repeat(24)} `)
  })
})
