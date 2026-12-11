import { describe, expect, it } from 'vitest'
import { dropEscapeSplitByTailCut } from './terminal-tail-cut-escape'

describe('dropEscapeSplitByTailCut', () => {
  it.each([
    ['inside an SGR', 'line 40\r\n\x1b[38;2;4', '1;31;21mline 41', 'line 41'],
    ['right after ESC', 'line 40\x1b', '[31mline 41', 'line 41'],
    ['inside an OSC', '\x1b]8;;https://exa', 'mple.com\x07link', 'link'],
    ['inside an OSC ST', '\x1b]0;title\x1b', '\\after', 'after'],
    ['inside a DCS', '\x1bPq#0;2;0', ';0;0#0~~\x1b\\after', 'after']
  ])('drops the leftover of a sequence cut %s', (_case, beforeCut, tail, expected) => {
    expect(dropEscapeSplitByTailCut(beforeCut, tail)).toBe(expected)
  })

  it.each([
    ['after plain text', 'elapsed: ', '12m 3s'],
    ['after a whole SGR', 'elapsed: \x1b[31m', '12m 3s'],
    ['at a new ESC', 'line 40\x1b[38;2;4', '\x1b[0mline 41'],
    ['at the start', '', '1;31;21m']
  ])('keeps a tail cut %s', (_case, beforeCut, tail) => {
    expect(dropEscapeSplitByTailCut(beforeCut, tail)).toBe(tail)
  })

  it('drops a tail that never leaves the cut sequence', () => {
    expect(dropEscapeSplitByTailCut('\x1b]52;c;', 'QUJD'.repeat(1000))).toBe('')
  })
})
