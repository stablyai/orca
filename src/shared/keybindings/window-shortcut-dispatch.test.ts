import { describe, expect, it } from 'vitest'
import {
  resolveWindowShortcutDispatch,
  type WindowShortcutDispatchContext
} from './window-shortcut-dispatch'
import type { WindowShortcutAction } from './window-shortcut-policy'

const base: WindowShortcutDispatchContext = {
  input: { key: 'k', code: 'KeyK', metaKey: true },
  isAutoRepeat: false,
  floatingTerminalInputFocused: false,
  floatingPanelFocused: false,
  voice: { enabled: true, dictationMode: 'toggle', dictationHoldToRecord: false }
}

describe('resolveWindowShortcutDispatch', () => {
  it('dispatches ordinary window actions, repeats included', () => {
    expect(resolveWindowShortcutDispatch({ type: 'toggleWorktreePalette' }, base)).toBe('dispatch')
    expect(
      resolveWindowShortcutDispatch({ type: 'openSettings' }, { ...base, isAutoRepeat: true })
    ).toBe('dispatch')
  })

  it('swallows held index jumps, Go to File and quick commands', () => {
    const held = { ...base, isAutoRepeat: true }
    expect(resolveWindowShortcutDispatch({ type: 'jumpToTabIndex', index: 0 }, held)).toBe(
      'consume'
    )
    expect(resolveWindowShortcutDispatch({ type: 'toggleQuickOpen' }, held)).toBe('consume')
    expect(resolveWindowShortcutDispatch({ type: 'toggleQuickCommandsMenu' }, held)).toBe('consume')
  })

  it('leaves floating-panel chords to the panel', () => {
    expect(
      resolveWindowShortcutDispatch(
        { type: 'jumpToWorktreeIndex', index: 1 },
        { ...base, floatingPanelFocused: true }
      )
    ).toBe('pass')
    expect(
      resolveWindowShortcutDispatch(
        { type: 'toggleLeftSidebar' },
        { ...base, floatingTerminalInputFocused: true }
      )
    ).toBe('pass')
  })

  it('routes dictation toggles and double-tap hold starts by mode and frame isolation', () => {
    const dictation: WindowShortcutAction = { type: 'dictationKeyDown' }
    const doubleTapDictation: WindowShortcutAction = {
      type: 'dictationKeyDown',
      doubleTapModifier: 'Cmd'
    }
    expect(resolveWindowShortcutDispatch(dictation, base)).toBe('dispatch')
    expect(
      resolveWindowShortcutDispatch(doubleTapDictation, {
        ...base,
        input: { doubleTapModifier: 'Cmd' }
      })
    ).toBe('dispatch')
    expect(resolveWindowShortcutDispatch(dictation, { ...base, voice: undefined })).toBe('pass')

    const auto: WindowShortcutDispatchContext = {
      ...base,
      voice: { enabled: true, dictationMode: 'toggle', dictationHoldToRecord: true }
    }
    const hold: WindowShortcutDispatchContext = {
      ...base,
      voice: { enabled: true, dictationMode: 'hold', dictationHoldToRecord: false }
    }
    expect(resolveWindowShortcutDispatch(dictation, auto)).toBe('pass')
    expect(resolveWindowShortcutDispatch(dictation, hold)).toBe('pass')
    expect(
      resolveWindowShortcutDispatch(doubleTapDictation, {
        ...auto,
        input: { doubleTapModifier: 'Cmd' }
      })
    ).toBe('dispatch-pass')
    expect(
      resolveWindowShortcutDispatch(doubleTapDictation, {
        ...hold,
        input: { doubleTapModifier: 'Cmd' }
      })
    ).toBe('dispatch-pass')
    expect(
      resolveWindowShortcutDispatch(doubleTapDictation, {
        ...auto,
        input: { doubleTapModifier: 'Cmd' },
        sandboxedFrameFocused: true
      })
    ).toBe('dispatch')
    expect(
      resolveWindowShortcutDispatch(doubleTapDictation, {
        ...hold,
        input: { doubleTapModifier: 'Cmd' },
        sandboxedFrameFocused: true
      })
    ).toBe('pass')
  })
})
