import { afterEach, expect, it } from 'vitest'
import { keybindingFromInput, keybindingFromInputForAction, keyTokenFromInput } from './input'
import {
  setDefaultKeyboardLayoutKeyMapReader,
  type KeyboardLayoutKeyMap
} from './keyboard-layout-snapshot'
import { keybindingMatchesAction, keybindingMatchesInput } from './matching'
import { resolveWindowShortcutAction } from './window-shortcut-policy'

afterEach(() => {
  setDefaultKeyboardLayoutKeyMapReader(null)
})

it('records a Cmd+Ctrl chord with both modifiers named on every platform', () => {
  const input = { key: 'k', code: 'KeyK', meta: true, control: true, alt: false, shift: false }
  expect(keybindingFromInput(input, 'darwin')).toEqual({ ok: true, value: 'Cmd+Ctrl+K' })
  expect(keybindingFromInput(input, 'win32')).toEqual({ ok: true, value: 'Cmd+Ctrl+K' })
})

it('records Home and End chords like the other navigation keys', () => {
  const home = { key: 'Home', code: 'Home', control: true }
  const end = { key: 'End', code: 'End', control: true, shift: true }
  expect(keybindingFromInput(home, 'linux')).toEqual({ ok: true, value: 'Mod+Home' })
  expect(keybindingFromInput(end, 'win32')).toEqual({ ok: true, value: 'Mod+Shift+End' })
})

it('reads a non-Latin Ctrl+letter by its physical key only on Windows and Linux', () => {
  const russianCtrlV = { key: 'м', code: 'KeyV', ctrlKey: true }
  expect(keyTokenFromInput(russianCtrlV, 'win32')).toBe('V')
  expect(keyTokenFromInput(russianCtrlV, 'linux')).toBe('V')
  expect(keyTokenFromInput({ ...russianCtrlV, ctrlKey: false, metaKey: true }, 'darwin')).toBeNull()
  // Dvorak: physical KeyV types k, so the logical letter wins.
  expect(keyTokenFromInput({ key: 'k', code: 'KeyV', ctrlKey: true }, 'win32')).toBe('K')
  // AltGr arrives as Ctrl+Alt and types text.
  expect(keyTokenFromInput({ ...russianCtrlV, altKey: true }, 'win32')).toBeNull()
})

it('records and matches a non-Latin Alt+letter by its physical key', () => {
  const russianAltW = { key: 'ц', code: 'KeyW', altKey: true }
  expect(keyTokenFromInput(russianAltW, 'win32')).toBe('W')
  expect(keybindingFromInput(russianAltW, 'win32')).toEqual({ ok: true, value: 'Alt+W' })
  expect(keybindingMatchesInput('Alt+W', russianAltW, 'win32')).toBe(true)
  // AZERTY Alt+& is the physical Digit1, so the default Alt+1 tab shortcut fires.
  expect(keybindingMatchesInput('Alt+1', { key: '&', code: 'Digit1', altKey: true }, 'win32')).toBe(
    true
  )
})

it('records and matches macOS Shift+digit chords whose key is the shifted symbol', () => {
  const shiftedTwo = { key: '@', code: 'Digit2', control: true, shift: true }
  const focusList = { key: ')', code: 'Digit0', meta: true, shift: true }
  expect(keybindingFromInput(shiftedTwo, 'darwin')).toEqual({ ok: true, value: 'Ctrl+Shift+2' })
  expect(keybindingMatchesAction('sidebar.focusWorktreeList', focusList, 'darwin')).toBe(true)
  const germanEqual = { key: '=', code: 'Digit0', meta: true, shift: true }
  expect(keybindingMatchesAction('sidebar.focusWorktreeList', germanEqual, 'darwin')).toBe(false)
  // Shift alone types the symbol; it must not become a Shift-only binding (Shift+@ is text).
  const typedAt = { key: '@', code: 'Digit2', shift: true }
  expect(keybindingFromInputForAction('terminal.switchInputSource', typedAt, 'darwin').ok).toBe(
    false
  )
})

const JIS_LAYOUT: KeyboardLayoutKeyMap = {
  Minus: { unmodified: '-', shifted: '=' },
  Semicolon: { unmodified: ';', shifted: '+' },
  Equal: { unmodified: '^', shifted: '~' },
  Digit0: { unmodified: '0', shifted: null },
  Digit7: { unmodified: '7', shifted: "'" }
}

const US_LAYOUT: KeyboardLayoutKeyMap = {
  Equal: { unmodified: '=', shifted: '+' },
  Minus: { unmodified: '-', shifted: '_' }
}

const GERMAN_LAYOUT: KeyboardLayoutKeyMap = {
  Digit0: { unmodified: '0', shifted: '=' },
  Digit7: { unmodified: '7', shifted: '/' },
  Comma: { unmodified: ',', shifted: ';' },
  Period: { unmodified: '.', shifted: ':' }
}

it('rebuilds macOS Cmd+Shift keys from the active keyboard layout without breaking raw recording', () => {
  const jisCmdEqual = { key: '-', code: 'Minus', meta: true, shift: true }
  const jisCmdShiftPlus = { key: ';', code: 'Semicolon', meta: true, shift: true }

  setDefaultKeyboardLayoutKeyMapReader(() => JIS_LAYOUT)
  expect(resolveWindowShortcutAction(jisCmdEqual, 'darwin')).toEqual({
    type: 'zoom',
    direction: 'in'
  })
  expect(resolveWindowShortcutAction(jisCmdShiftPlus, 'darwin')).toEqual({
    type: 'zoom',
    direction: 'in'
  })
  // Unshifted chords, non-matching shifted keys, and stale snapshots must not falsely zoom.
  expect(
    resolveWindowShortcutAction({ key: '-', code: 'Minus', meta: true, shift: false }, 'darwin')
  ).toEqual({ type: 'zoom', direction: 'out' })
  expect(
    resolveWindowShortcutAction({ key: '^', code: 'Equal', meta: true, shift: true }, 'darwin')
  ).toBeNull()
  expect(
    resolveWindowShortcutAction({ key: '?', code: 'Minus', meta: true, shift: true }, 'darwin')
  ).toBeNull()
  expect(
    resolveWindowShortcutAction(jisCmdEqual, 'darwin', undefined, { keyboardLayout: US_LAYOUT })
  ).toBeNull()

  // German Period shifts to ':', which must not remap into US Semicolon; recording keeps raw digit/comma tokens.
  setDefaultKeyboardLayoutKeyMapReader(() => GERMAN_LAYOUT)
  expect(
    keybindingMatchesAction(
      'fileExplorer.toggleDotfiles',
      { key: '.', code: 'Period', meta: true, shift: true },
      'darwin'
    )
  ).toBe(true)
  expect(
    keybindingMatchesInput(
      'Mod+Shift+Semicolon',
      { key: '.', code: 'Period', meta: true, shift: true },
      'darwin'
    )
  ).toBe(false)
  expect(
    keybindingFromInputForAction(
      'workspace.selectByIndex',
      { key: '7', code: 'Digit7', meta: true, shift: true },
      'darwin'
    )
  ).toEqual({ ok: true, value: 'Mod+Shift+1' })
  expect(
    keybindingFromInput({ key: ',', code: 'Comma', meta: true, shift: true }, 'darwin')
  ).toEqual({ ok: true, value: 'Mod+Shift+Comma' })
})

it('yields shifted-= and layout-rebuilt zoom.in to custom overrides and raw default chords', () => {
  const germanOverride = { 'sidebar.focusWorktreeList': ['Mod+Shift+Equal'] }

  // Linux/Windows JIS and German layouts report '=' with Shift directly.
  expect(
    resolveWindowShortcutAction({ key: '=', code: 'Minus', control: true, shift: true }, 'linux')
  ).toEqual({ type: 'zoom', direction: 'in' })
  expect(
    resolveWindowShortcutAction({ key: '=', code: 'Digit0', control: true, shift: true }, 'win32')
  ).toEqual({ type: 'zoom', direction: 'in' })

  // Explicit Mod+Shift+Equal overrides win over zoom.in on every platform and layout.
  expect(
    resolveWindowShortcutAction(
      { key: '=', code: 'Digit0', meta: true, shift: true },
      'darwin',
      germanOverride,
      { keyboardLayout: GERMAN_LAYOUT }
    )
  ).toBeNull()
  expect(
    resolveWindowShortcutAction(
      { key: '-', code: 'Minus', meta: true, shift: true },
      'darwin',
      germanOverride,
      { keyboardLayout: JIS_LAYOUT }
    )
  ).toBeNull()
  expect(
    resolveWindowShortcutAction(
      { key: '=', code: 'Digit0', control: true, shift: true },
      'linux',
      germanOverride
    )
  ).toBeNull()

  // German macOS unshifted '0' keeps matching Mod+Shift+0 (sidebar.focusWorktreeList), not zoom.in.
  expect(
    resolveWindowShortcutAction(
      { key: '0', code: 'Digit0', meta: true, shift: true },
      'darwin',
      undefined,
      { keyboardLayout: GERMAN_LAYOUT }
    )
  ).toBeNull()
  expect(
    keybindingMatchesAction(
      'sidebar.focusWorktreeList',
      { key: '0', code: 'Digit0', meta: true, shift: true },
      'darwin',
      undefined,
      { keyboardLayout: GERMAN_LAYOUT }
    )
  ).toBe(true)

  // Raw overrides win over competing reconstructed actions, while disjoint leaf scopes do not block each other.
  expect(
    resolveWindowShortcutAction(
      { key: ';', code: 'Semicolon', meta: true, shift: true },
      'darwin',
      { 'zoom.in': ['Mod+Equal', 'Mod+Shift+Plus'], 'editor.save': ['Mod+Shift+Semicolon'] },
      { keyboardLayout: JIS_LAYOUT }
    )
  ).toBeNull()
  expect(
    resolveWindowShortcutAction(
      { key: '-', code: 'Minus', meta: true, shift: true },
      'darwin',
      { 'app.forceReload': ['Mod+Shift+Equal'], 'sidebar.right.toggle': ['Mod+Shift+Minus'] },
      { keyboardLayout: JIS_LAYOUT }
    )
  ).toEqual({ type: 'toggleRightSidebar' })
  expect(
    keybindingMatchesAction(
      'fileExplorer.toggleDotfiles',
      { key: ';', code: 'Period', meta: true, shift: true },
      'darwin',
      { 'editor.toggleChangesView': ['Mod+Shift+Semicolon'] },
      { keyboardLayout: { Period: { unmodified: ';', shifted: '.' } } }
    )
  ).toBe(true)
  expect(
    resolveWindowShortcutAction(
      { key: '-', code: 'Minus', meta: true, shift: true },
      'darwin',
      { 'zoom.in': [] },
      { keyboardLayout: JIS_LAYOUT }
    )
  ).toBeNull()
})
