import { describe, expect, it } from 'vitest'
import { copyNameCandidate } from './import-copy-name'

describe('copyNameCandidate', () => {
  it('shortens a multibyte stem to keep the copy within 255 UTF-8 bytes', () => {
    expect(copyNameCandidate(`${'한'.repeat(83)}x.txt`, 1)).toBe(`${'한'.repeat(82)} copy.txt`)
  })

  it('clamps the whole name when an oversized extension leaves no room for the stem', () => {
    const originalName = `a.${'x'.repeat(252)}`

    expect(copyNameCandidate(originalName, 1)).toBe(`a.${'x'.repeat(248)} copy`)
    expect(copyNameCandidate(originalName, 2)).toBe(`a.${'x'.repeat(246)} copy 2`)
  })

  it('keeps a name already over 255 bytes whole when it fits in 255 characters', () => {
    expect(copyNameCandidate(`${'한'.repeat(170)}.txt`, 1)).toBe(`${'한'.repeat(170)} copy.txt`)
  })
})
