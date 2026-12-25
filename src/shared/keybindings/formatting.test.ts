import { expect, it } from 'vitest'
import { findKeybindingConflicts, formatKeybindingList } from './formatting'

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

it.each([
  ['darwin', 'Mod+D'],
  ['linux', 'Ctrl+Shift+D'],
  ['win32', 'Ctrl+Shift+D']
] as const)(
  'warns about terminal split collisions without reserving Shift+Tab on %s',
  (platform, occupied) => {
    const plan = 'chat.toggleCodexPlanMode'
    const conflicts = findKeybindingConflicts(platform, { [plan]: [occupied] })
    expect(
      conflicts.some(
        ({ actionIds }) => actionIds.includes(plan) && actionIds.includes('terminal.splitRight')
      )
    ).toBe(true)
    expect(
      findKeybindingConflicts(platform, { [plan]: ['Shift+Tab'] }).some(({ actionIds }) =>
        actionIds.includes(plan)
      )
    ).toBe(false)
  }
)
