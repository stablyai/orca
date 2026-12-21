import { describe, expect, it } from 'vitest'
import { pluginChatLinkPatternProblem } from './plugin-chat-link-contribution'

describe('pluginChatLinkPatternProblem', () => {
  it('accepts id patterns and refuses ones that can backtrack catastrophically', () => {
    for (const safe of ['Q\\d{1,5}', 'T\\d+(?:\\.\\d+)?', '[MKA]\\d+[a-z]?', '(?:R|D|P)\\d+']) {
      expect(pluginChatLinkPatternProblem(safe), safe).toBeNull()
    }
    for (const unsafe of [
      '(a+)+b',
      '(?:\\d+)*x',
      '(a|ab)*c',
      '(\\w+\\s?){2,}',
      '(a)\\1',
      'Q(?=\\d)',
      '^Q\\d+',
      '\\d*',
      '(['
    ]) {
      expect(pluginChatLinkPatternProblem(unsafe), unsafe).not.toBeNull()
    }
  })
})
