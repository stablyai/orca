import { describe, expect, it } from 'vitest'
import { isPersonTypedTerminalInput } from './terminal-untyped-input'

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
  })
})
