import { expect, it } from 'vitest'
import {
  aiVaultTitleMatchesTerms,
  aiVaultTitleSearchTerms,
  aiVaultTitleTermStartsWords
} from './ai-vault-search-title-match'

const matches = (title: string, query: string): boolean =>
  aiVaultTitleMatchesTerms(title, aiVaultTitleSearchTerms(query))

it('matches a title that has every query word at a word start', () => {
  expect(matches('Legal and Security review', 'sec legal')).toBe(true)
  expect(matches('Legal and Security review', 'legal billing')).toBe(false)
  expect(matches('Email digest', 'ai')).toBe(false)
  expect(matches('fix(session-search): title_match', 'search match')).toBe(true)
  expect(matches('Legal and Security review', '"and security"')).toBe(true)
  // Punctuation typed around a word is not part of it.
  expect(matches('Security review', 'security? (review)')).toBe(true)
  expect(matches('Learn C++ basics', 'c++')).toBe(true)
  // Operators filter sessions; they are not title words.
  expect(matches('Security review', 'repo:orca security')).toBe(true)
  expect(matches('Security review', 'repo:orca')).toBe(false)
  // No spaces between words: any position starts one.
  expect(matches('修复登录问题', '登录')).toBe(true)
  expect(matches('ÜBER uns', 'über')).toBe(true)
  // A letter outside the BMP before the term is still a letter.
  expect(matches('𐐀ai', 'ai')).toBe(false)
})

it('sends a term to the word index only when the index can narrow it', () => {
  expect(['a', 'sec', 'session-search', '#64355'].map(aiVaultTitleTermStartsWords)).toEqual([
    true,
    true,
    true,
    true
  ])
  // One letter beside symbols looks up that letter alone; unspaced scripts have no word starts.
  expect(['c++', '#1', '登录', '修复bug', '\uFE0F'].map(aiVaultTitleTermStartsWords)).toEqual([
    false,
    false,
    false,
    false,
    false
  ])
})
