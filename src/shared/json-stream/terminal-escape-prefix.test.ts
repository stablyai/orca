import { describe, expect, it } from 'vitest'
import { withoutTerminalEscapePrefix } from './terminal-escape-prefix'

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

  it('cuts a run of escapes under the prefix bound and keeps a longer one', () => {
    const titles = '\u001b]0;{t}\u0007'.repeat(2 * 1024)
    const colors = '\u001b[0m'.repeat(8 * 1024)
    const megabyte = '\u001b[0m'.repeat(256 * 1024) + RECORD

    expect(withoutTerminalEscapePrefix(titles + colors + RECORD)).toBe(RECORD)
    expect(withoutTerminalEscapePrefix(megabyte)).toBe(megabyte)
  })
})
