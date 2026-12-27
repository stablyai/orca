import { describe, expect, it } from 'vitest'
import { toComposedSearchQuery } from '../../../quick-open/quick-open-path-search'
import { getMatchRank } from './native-chat-picker-match-rank'

describe('getMatchRank', () => {
  it('matches NFC queries against decomposed (NFD) skill descriptions', () => {
    const item = {
      name: 'coffee-helper',
      description: 'Review cafe\u0301 menu notes'
    }

    expect(getMatchRank(item, toComposedSearchQuery('caf\u00e9'), true)).toBe(4)
    expect(getMatchRank(item, toComposedSearchQuery('caf\u00e9'), false)).toBeNull()
  })

  it('matches decomposed (NFD) queries against NFC descriptions', () => {
    const item = {
      name: 'resume-review',
      description: 'Polish r\u00e9sum\u00e9 drafts for roles'
    }

    expect(getMatchRank(item, toComposedSearchQuery('re\u0301sume\u0301'), true)).toBe(4)
  })

  it('keeps plain ASCII description matching and non-matching behavior unchanged', () => {
    const item = {
      name: 'coffee-helper',
      description: 'Review cafe\u0301 menu notes'
    }

    expect(getMatchRank(item, toComposedSearchQuery('cafe'), true)).toBe(4)
    expect(getMatchRank(item, toComposedSearchQuery('espresso'), true)).toBeNull()
  })
})
