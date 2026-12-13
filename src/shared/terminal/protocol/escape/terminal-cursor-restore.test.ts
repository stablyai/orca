import { describe, expect, it } from 'vitest'
import { containsCursorVisibilityToggle } from './terminal-cursor-restore'

describe('containsCursorVisibilityToggle', () => {
  it('finds a hide or show and ignores other ?25 parameters', () => {
    expect(containsCursorVisibilityToggle('a\x1b[?25lb')).toBe(true)
    expect(containsCursorVisibilityToggle('a\x1b[?25hb')).toBe(true)
    expect(containsCursorVisibilityToggle('\x1b[?250h\x1b[30;3H')).toBe(false)
  })
})
