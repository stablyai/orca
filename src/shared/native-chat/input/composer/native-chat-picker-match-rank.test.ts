import { expect, it } from 'vitest'
import { toComposedSearchQuery } from '../../../quick-open/quick-open-path-search'
import { getMatchRank } from './native-chat-picker-match-rank'

it('matches provider command aliases regardless of case and Unicode normalization', () => {
  const item = { name: 'coffee-helper', description: 'Coffee helper', aliases: ['Café'] }
  expect(getMatchRank(item, toComposedSearchQuery('café'), true)).toBe(0.5)
  expect(getMatchRank(item, toComposedSearchQuery('cafe\u0301'), true)).toBe(0.5)
})

it('keeps provider-name matches ahead of alias matches and unrelated queries empty', () => {
  const item = { name: 'café', aliases: ['Café'] }
  expect(getMatchRank(item, toComposedSearchQuery('cafe\u0301'), true)).toBe(0)
  expect(
    getMatchRank({ name: 'coffee-helper', aliases: ['Café'] }, toComposedSearchQuery('zzz'), true)
  ).toBeNull()
})
