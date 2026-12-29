import { describe, expect, it } from 'vitest'
import { pluginChatLinkPatternProblem } from './plugin-chat-link-contribution'

describe('pluginChatLinkPatternProblem', () => {
  it('accepts id patterns and refuses any whose backtracking is not small and bounded', () => {
    for (const safe of [
      'Q\\d{1,5}',
      'T\\d{1,5}(?:\\.\\d{1,3})?',
      '[MKA]\\d{1,5}[a-z]?',
      '(?:R|D|P)\\d{1,5}',
      'TASK-\\d{1,4}',
      '[A-Z][A-Z0-9]{1,9}-\\d{1,6}',
      '(?:AB){1,3}\\d{1,4}',
      'Q(1){22}',
      'Q(\\x31){22}',
      'Q(\\u0031){22}',
      'Q\\cJ?\\d{1,5}'
    ]) {
      expect(pluginChatLinkPatternProblem(safe), safe).toBeNull()
    }
    for (const unsafe of [
      '(a+)+b',
      '((a|aa))+b',
      'a+a+a+a+a+b',
      '(a|ab)*c',
      'Q\\d+',
      '\\d{2,}',
      '\\w{1,32}\\w{1,32}x',
      '((a|aa)){1,20}b',
      '\\d{1,100}',
      '(a)\\1',
      'Q(?=\\d)',
      '^Q\\d{1,5}',
      '\\d{0,5}',
      '([',
      'Q(1){64}',
      'Q(\\x31){64}'
    ]) {
      expect(pluginChatLinkPatternProblem(unsafe), unsafe).not.toBeNull()
    }
  })

  it('refuses, without throwing or running it, a pattern too big to check', () => {
    for (const hostile of [
      '(?:a?){1000000000}',
      `${'('.repeat(5_000)}a${')'.repeat(5_000)}`,
      '(?:|){30}a',
      // Zero-width groups add matching work without adding match length.
      `(?:|){10}${'(?:\\b)'.repeat(12)}x`,
      '(?:\\b){1000000}a'
    ]) {
      expect(pluginChatLinkPatternProblem(hostile), hostile.slice(0, 40)).not.toBeNull()
    }
  })

  it('counts the match length in UTF-16 units, as the matcher does', () => {
    for (const safe of [
      '😀{32}',
      '[A-Z]{64}',
      '[RDP]\\d{1,5}',
      '[\\w.-]{64}',
      '[^a]{32}',
      '\\u{41}{64}'
    ]) {
      expect(pluginChatLinkPatternProblem(safe), safe).toBeNull()
    }
    for (const tooLong of [
      '(?:😀{50}|😀{31})',
      '\\uD83D\\uDE00{33}',
      '\\u{1F600}{33}',
      '.{33}',
      '[^a]{33}',
      '[😀]{33}',
      '\\D{33}',
      '\\p{L}{33}'
    ]) {
      expect(pluginChatLinkPatternProblem(tooLong), tooLong).not.toBeNull()
    }
  })
})
