import { describe, expect, it } from 'vitest'
import {
  withoutLeadingTerminalEscapes,
  withoutTerminalEscapePrefix
} from './terminal-escape-prefix'

const RECORD = '{"id":1}'

describe('withoutTerminalEscapePrefix', () => {
  it.each([
    ['an OSC title holding a brace', '\u001b]0;proj {dev}\u0007'],
    ['an ST-ended OSC', '\u001b]0;t\u001b\\'],
    [
      'a tmux DCS passthrough of two BEL-ended OSCs',
      '\u001bPtmux;\u001b\u001b]0;a\u0007\u001b\u001b]0;b\u0007\u001b\\'
    ],
    ['CSI and short escapes', '\u001b[0m\u001b[?25h\u001b7\u001b(B']
  ])('cuts %s before the record', (_name, prefix) => {
    expect(withoutTerminalEscapePrefix(prefix + RECORD)).toBe(RECORD)
  })

  it.each([
    ['text after the escapes', `\u001b[0mnot json ${RECORD}`],
    ['an unterminated OSC', `\u001b]0;title${RECORD}`],
    ['an unfinished CSI', `\u001b[0;${RECORD}`],
    ['a record that starts the line', RECORD]
  ])('keeps the line with %s', (_name, line) => {
    expect(withoutTerminalEscapePrefix(line)).toBe(line)
  })

  it('cuts a run of escapes under the prefix bound and keeps a longer one', () => {
    const titles = '\u001b]0;{t}\u0007'.repeat(2 * 1024)
    const colors = '\u001b[0m'.repeat(8 * 1024)
    const megabyte = '\u001b[0m'.repeat(256 * 1024) + RECORD

    expect(withoutTerminalEscapePrefix(titles + colors + RECORD)).toBe(RECORD)
    expect(withoutTerminalEscapePrefix(megabyte)).toBe(megabyte)
  })
})

describe('withoutLeadingTerminalEscapes', () => {
  it('cuts complete leading escapes before a plain-text listing', () => {
    expect(withoutLeadingTerminalEscapes('\u001b]0;agent\u0007\u001b[0mgpt-5\n')).toBe('gpt-5\n')
  })

  it.each([
    ['an unterminated OSC', '\u001b]0;title gpt-5\n'],
    ['a CSI cut off at the end', '\u001b[0;']
  ])('returns the text unchanged with %s', (_name, text) => {
    expect(withoutLeadingTerminalEscapes(text)).toBe(text)
  })
})
