import { expect, it } from 'vitest'
import { formatKeybindingList } from './formatting'

it('labels the Meta key Super on Linux, Win on Windows and ⌘ on macOS', () => {
  expect(formatKeybindingList(['Cmd+Shift+K'], 'linux')).toBe('Super+⇧+K')
  expect(formatKeybindingList(['Cmd+Shift+K'], 'win32')).toBe('Win+⇧+K')
  expect(formatKeybindingList(['Cmd+Shift+K'], 'darwin')).toBe('⌘⇧K')
})

it('labels a double-tapped Meta key the same way', () => {
  expect(formatKeybindingList(['DoubleTap+Cmd'], 'linux')).toBe('Super Super')
  expect(formatKeybindingList(['DoubleTap+Cmd'], 'win32')).toBe('Win Win')
  expect(formatKeybindingList(['DoubleTap+Cmd'], 'darwin')).toBe('⌘ ⌘')
})

it('spells Shift out off macOS only when asked, for labels read inside sentences', () => {
  const options = { spellShiftOffMac: true }
  expect(formatKeybindingList(['Mod+Shift+J'], 'win32')).toBe('Ctrl+⇧+J')
  expect(formatKeybindingList(['Mod+Shift+J'], 'win32', options)).toBe('Ctrl+Shift+J')
  expect(formatKeybindingList(['Mod+Shift+J'], 'linux', options)).toBe('Ctrl+Shift+J')
  expect(formatKeybindingList(['Mod+Shift+J'], 'darwin', options)).toBe('⌘⇧J')
})
