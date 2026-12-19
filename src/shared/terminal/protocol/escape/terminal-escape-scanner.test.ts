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
})
