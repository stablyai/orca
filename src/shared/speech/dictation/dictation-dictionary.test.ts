import { describe, expect, it } from 'vitest'
import { dictationTermsFor, normalizeDictationTerms } from './dictation-dictionary'

describe('dictation terms cap at 100 code units without splitting emoji', () => {
  it('keeps a term well-formed when an emoji straddles the cap', () => {
    const term = 'a'.repeat(99) + '😀tail'
    const [normalized] = normalizeDictationTerms([{ term }]) ?? []
    expect(normalized?.term.isWellFormed()).toBe(true)
  })

  it('keeps a heardAs alias well-formed when an emoji straddles the cap', () => {
    const [normalized] =
      normalizeDictationTerms([{ term: 'ok', heardAs: 'a'.repeat(99) + '😀tail' }]) ?? []
    expect(normalized?.heardAs?.isWellFormed()).toBe(true)
  })

  it('keeps the repo name hint well-formed when an emoji straddles the cap', () => {
    const terms = dictationTermsFor(
      { dictationRepoNameHint: true },
      { displayName: 'a'.repeat(99) + '😀tail' }
    )
    const hint = terms.find((t) => t.hint)
    expect(hint?.term.isWellFormed()).toBe(true)
  })

  it('keeps short terms unchanged', () => {
    const [normalized] = normalizeDictationTerms([{ term: 'orca', heardAs: 'orka' }]) ?? []
    expect(normalized?.term).toBe('orca')
    expect(normalized?.heardAs).toBe('orka')
  })
})
