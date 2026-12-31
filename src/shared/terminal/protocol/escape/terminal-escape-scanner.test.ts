import { describe, expect, it } from 'vitest'
import { createTerminalEscapeScanner } from './terminal-escape-scanner'

function scan(...chunks: string[]): { text: string; csiCalls: [string, string, string][] } {
  const csiCalls: [string, string, string][] = []
  let text = ''
  const scanner = createTerminalEscapeScanner({
    onCsi: (privateMarker, params, final) => {
      csiCalls.push([privateMarker, params, final])
    },
    onText: (chunk) => {
      text += chunk
    }
  })
  for (const chunk of chunks) {
    scanner.observe(chunk)
  }
  return { text, csiCalls }
}

describe('createTerminalEscapeScanner', () => {
  it('consumes intermediate ESC sequences whole, including across chunks', () => {
    expect(scan('before\x1b(B \x1b $', 'Bafter').text).toBe('before after')
  })

  it('consumes CSI sequences with colon subparameters without leaking them into text', () => {
    expect(scan('\x1b[4:3munderlined\x1b[4:0m \x1b[38:2::255:85:85mred\x1b[0m')).toEqual({
      text: 'underlined red',
      csiCalls: [
        ['', '4:3', 'm'],
        ['', '4:0', 'm'],
        ['', '38:2::255:85:85', 'm'],
        ['', '0', 'm']
      ]
    })
  })

  it('carries split colon-subparameter CSI sequences across chunks', () => {
    expect(scan('before\x1b[38:2::255:', '85:85mafter')).toEqual({
      text: 'beforeafter',
      csiCalls: [['', '38:2::255:85:85', 'm']]
    })
  })

  it('treats BEL as a terminator for OSC only, keeping non-OSC control strings until ST', () => {
    expect(
      scan('a\x1b]0;title\x07b\x1bPdevice\x07payload\x1b\\c\x1b_apc\x07hidden\x1b', '', '\\d')
    ).toEqual({
      text: 'abcd',
      csiCalls: []
    })
  })

  it('ends control strings on C1 ST, CAN, SUB, and interrupting ESC without dropping following CSI or text', () => {
    expect(
      scan(
        '\x1b]0;codex\x9c\x1b[31mA\x1bPdev\x18B\x1b_apc\x1aC\x1b]0;cut\x1b',
        '[32mD\x1bPdbl\x1b',
        '\x1b[1mE'
      )
    ).toEqual({
      text: 'ABCDE',
      csiCalls: [
        ['', '31', 'm'],
        ['', '32', 'm'],
        ['', '1', 'm']
      ]
    })
  })

  it('keeps ESC pending across executable control bytes and DEL, including across chunks', () => {
    expect(scan('\x1b]old\x1b\t', ']secret\x07visible')).toEqual({
      text: 'visible',
      csiCalls: []
    })
    expect(scan('A\x1b\x7f', '[31mB\x1b\t\x18[32mC')).toEqual({
      text: 'AB[32mC',
      csiCalls: [['', '31', 'm']]
    })
    expect(scan('A\x1b\r\n', '7B\x1b\n', '[31mC')).toEqual({
      text: 'A\nB\nC',
      csiCalls: [['', '31', 'm']]
    })
    expect(scan('\x1b\t\x1b', ']0;hidden\x07visible\x1b\t\x1b', '[31m!')).toEqual({
      text: 'visible!',
      csiCalls: [['', '31', 'm']]
    })
  })
})
