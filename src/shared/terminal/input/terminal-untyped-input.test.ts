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

describe('typedTerminalKeys, endsWithTypedEnter and questionKeyKind', () => {
  it('strips key releases, focus/pointer reports and query replies while keeping real keys', () => {
    expect(typedTerminalKeys('hello')).toBe('hello')
    expect(typedTerminalKeys(`${ESC}[107;1:3u`)).toBe('')
    expect(typedTerminalKeys(`\r${ESC}[107;1:3u`)).toBe('\r')
    expect(typedTerminalKeys(`\r${ESC}[O`)).toBe('\r')
    expect(typedTerminalKeys(`${ESC}[I${ESC}[<0;5;5M${ESC}[<0;5;5m`)).toBe('')
    expect(typedTerminalKeys(`${ESC}[?1;2c${ESC}]11;rgb:0/0/0${ESC}\\${ESC}[12;1R`)).toBe('')
    expect(typedTerminalKeys(`${ESC}[Ihi${ESC}[O`)).toBe('hi')
  })

  it('counts plain, Kitty and keypad Enter as Enter but not Shift+Enter', () => {
    expect(endsWithTypedEnter('\r')).toBe(true)
    expect(endsWithTypedEnter('hi\r')).toBe(true)
    expect(endsWithTypedEnter(`${ESC}[13u`)).toBe(true)
    expect(endsWithTypedEnter(`${ESC}[57414u`)).toBe(true)
    expect(endsWithTypedEnter(`${ESC}[57414;1:1u`)).toBe(true)
    expect(endsWithTypedEnter(`${ESC}\r`)).toBe(false)
    expect(endsWithTypedEnter('hi')).toBe(false)
  })

  it('classifies question answers, menu moves, single characters and draft text', () => {
    expect(questionKeyKind('1')).toBe('answer')
    expect(questionKeyKind('y')).toBe('answer')
    expect(questionKeyKind('N')).toBe('answer')
    expect(questionKeyKind(' ')).toBe('answer')
    expect(questionKeyKind('\r')).toBe('answer')
    expect(questionKeyKind(`${ESC}[B\r`)).toBe('answer')
    expect(questionKeyKind(`${ESC}[B`)).toBe('move')
    expect(questionKeyKind(`${ESC}[1;1:2B`)).toBe('move')
    expect(questionKeyKind('\t')).toBe('move')
    expect(questionKeyKind(`${ESC}[Z`)).toBe('move')
    expect(questionKeyKind('o')).toBe('character')
    expect(questionKeyKind(ESC)).toBeNull()
    expect(questionKeyKind('\x03')).toBeNull()
    expect(questionKeyKind('draft')).toBeNull()
  })
})
