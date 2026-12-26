import { expect, it } from 'vitest'
import {
  MAX_DICTATION_TERMS,
  MAX_DICTATION_TERM_LENGTH,
  addDictationAliases
} from './dictation-dictionary'

it('adds distinct nonempty aliases as separate dictionary entries within a scope', () => {
  const terms = [{ term: 'Orca', heardAs: 'orka' }]

  expect(addDictationAliases(terms, ' Orca ', ' orka, orcha, ,\r\nawka, orcha ')).toEqual({
    status: 'added',
    terms: [
      { term: 'Orca', heardAs: 'orka' },
      { term: 'Orca', heardAs: 'orcha' },
      { term: 'Orca', heardAs: 'awka' }
    ]
  })
})

it('rejects aliases longer than the per-term limit instead of truncating', () => {
  const overlong = 'a'.repeat(MAX_DICTATION_TERM_LENGTH + 1)

  expect(addDictationAliases([], 'Orca', `orka, ${overlong}`)).toEqual({
    status: 'alias_too_long',
    maxLength: 100
  })
})

it('rejects batches exceeding remaining capacity and allows batches that fit', () => {
  const existing = Array.from({ length: MAX_DICTATION_TERMS - 1 }, (_, index) => ({
    term: `term-${index}`
  }))

  expect(addDictationAliases(existing, 'Orca', 'orka, orcha')).toEqual({
    status: 'limit_exceeded',
    remaining: 1,
    maxTerms: 500
  })

  const added = addDictationAliases(existing, 'Orca', 'orka, orka')
  expect(added.status).toBe('added')
  if (added.status === 'added') {
    expect(added.terms).toHaveLength(500)
    expect(added.terms.at(-1)).toEqual({ term: 'Orca', heardAs: 'orka' })
  }
})
