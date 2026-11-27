import { describe, expect, it } from 'vitest'
import { formatKeybindingList } from './formatting'

describe('formatKeybindingList', () => {
  it('keeps the Shift glyph by default on every platform', () => {
    expect(formatKeybindingList(['Mod+Shift+J'], 'win32')).toBe('Ctrl+⇧+J')
    expect(formatKeybindingList(['Mod+Shift+J'], 'darwin')).toBe('⌘⇧J')
  })

  it('spells Shift out off macOS when asked, for labels read inside sentences', () => {
    const options = { spellShiftOffMac: true }
    expect(formatKeybindingList(['Mod+Shift+J'], 'win32', options)).toBe('Ctrl+Shift+J')
    expect(formatKeybindingList(['Mod+Shift+J'], 'linux', options)).toBe('Ctrl+Shift+J')
    expect(formatKeybindingList(['Mod+Shift+J'], 'darwin', options)).toBe('⌘⇧J')
    expect(formatKeybindingList(['Mod+K'], 'win32', options)).toBe('Ctrl+K')
  })
})
