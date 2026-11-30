import { describe, expect, it } from 'vitest'
import { containsCursorVisibilityToggle } from './terminal-cursor-restore'

describe('containsCursorVisibilityToggle', () => {
  it('finds a hide or show and ignores other ?25 parameters', () => {
    expect(containsCursorVisibilityToggle('a\x1b[?25lb')).toBe(true)
    expect(containsCursorVisibilityToggle('a\x1b[?25hb')).toBe(true)
    expect(containsCursorVisibilityToggle('\x1b[?250h\x1b[30;3H')).toBe(false)
  })

  it('finds a toggle split across chunks through the carried tail', () => {
    expect(containsCursorVisibilityToggle('5l...', '...\x1b[?2')).toBe(true)
    expect(containsCursorVisibilityToggle('l...', '\x1b[?25')).toBe(true)
    expect(containsCursorVisibilityToggle('0h...', '\x1b[?25')).toBe(false)
  })
})
