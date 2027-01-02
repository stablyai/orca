import { describe, expect, it } from 'vitest'
import {
  endsWithTypedEnter,
  isPersonTypedTerminalInput,
  questionKeyKind,
  typedTerminalKeys
} from './terminal-untyped-input'

const ESC = String.fromCharCode(0x1b)

describe('isPersonTypedTerminalInput', () => {
  it('ignores coalesced query replies, focus reports, and pointer reports while detecting real keystrokes', () => {
    expect(isPersonTypedTerminalInput('')).toBe(false)
    expect(isPersonTypedTerminalInput(`${ESC}[I`)).toBe(false)
    expect(isPersonTypedTerminalInput(`${ESC}[1;1R${ESC}[?62;c`)).toBe(false)
    expect(isPersonTypedTerminalInput(`${ESC}[I${ESC}[<35;10;20M${ESC}[O`)).toBe(false)
    expect(isPersonTypedTerminalInput(`${ESC}[I${ESC}[1;1R${ESC}[M !#`)).toBe(false)

    expect(isPersonTypedTerminalInput('a')).toBe(true)
    expect(isPersonTypedTerminalInput(`${ESC}[A`)).toBe(true)
    expect(isPersonTypedTerminalInput(`${ESC}[Ihello`)).toBe(true)
    expect(isPersonTypedTerminalInput(`${ESC}[<35;10;20M\r`)).toBe(true)

    // Flag-proven keyboard streams keep modified F3 (byte-identical to CPR) as typing while still filtering focus/pointer reports.
    expect(isPersonTypedTerminalInput(`${ESC}[1;2R`, { excludeQueryReplies: false })).toBe(true)
    expect(
      isPersonTypedTerminalInput(`${ESC}[I${ESC}[<35;10;20M`, { excludeQueryReplies: false })
    ).toBe(false)
  })
})

// A key misread here holds mail until the next Enter, or sends a person's unsent text.
describe('typedTerminalKeys, endsWithTypedEnter and questionKeyKind', () => {
  it('drops what no person typed and keeps real keys', () => {
    expect(typedTerminalKeys(`\r${ESC}[107;1:3u`)).toBe('\r')
    expect(typedTerminalKeys(`${ESC}[I${ESC}[<0;5;5M${ESC}]11;rgb:0/0/0${ESC}\\`)).toBe('')
    expect(typedTerminalKeys(`${ESC}[Ihi${ESC}[O`)).toBe('hi')
    // Volume up, Menu, and Shift held alone.
    expect(typedTerminalKeys(`${ESC}[57439u${ESC}[57363u${ESC}[57441;2u`)).toBe('')
    expect(typedTerminalKeys(`${ESC}[57400u`)).toBe(`${ESC}[57400u`)
  })

  it('tells Enter from a new line in every key mode', () => {
    for (const enter of ['hi\r', `${ESC}[13u`, `${ESC}[13;1:2u`, `${ESC}[57414;1:1u`]) {
      expect(endsWithTypedEnter(enter)).toBe(true)
    }
    expect(endsWithTypedEnter(`${ESC}\r`)).toBe(false)
    expect(endsWithTypedEnter(`${ESC}[13;2u`)).toBe(false)
  })

  it('tells an answer from a move and from text', () => {
    for (const answer of ['1', 'N', `${ESC}[B\r`, `${ESC}[57400u${ESC}[57400;1:2u`]) {
      expect(questionKeyKind(answer)).toBe('answer')
    }
    expect(questionKeyKind(`${ESC}[1;1:2B`)).toBe('move')
    expect(questionKeyKind('o')).toBe('character')
    expect(questionKeyKind(ESC)).toBeNull()
    expect(questionKeyKind('draft')).toBeNull()
  })
})
