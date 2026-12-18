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

  it('toggles dictation only when the shortcut mode toggles on keydown', () => {
    const dictation: WindowShortcutAction = { type: 'dictationKeyDown' }
    expect(resolveWindowShortcutDispatch(dictation, base)).toBe('dispatch')
    expect(
      resolveWindowShortcutDispatch(dictation, {
        ...base,
        input: { doubleTapModifier: 'Shift' }
      })
    ).toBe('dispatch')
    expect(resolveWindowShortcutDispatch(dictation, { ...base, voice: undefined })).toBe('pass')
    const auto: WindowShortcutDispatchContext = {
      ...base,
      voice: { enabled: true, dictationMode: 'toggle', dictationHoldToRecord: true }
    }
    expect(resolveWindowShortcutDispatch(dictation, auto)).toBe('pass')
    expect(
      resolveWindowShortcutDispatch(dictation, {
        ...auto,
        input: { doubleTapModifier: 'Shift' }
      })
    ).toBe('pass')
    const hold: WindowShortcutDispatchContext = {
      ...base,
      voice: { enabled: true, dictationMode: 'hold', dictationHoldToRecord: false }
    }
    expect(
      resolveWindowShortcutDispatch(dictation, {
        ...hold,
        input: { doubleTapModifier: 'Shift' }
      })
    ).toBe('pass')
  })

  it('dispatches Auto double-tap dictation while a sandboxed frame has focus', () => {
    const dictation: WindowShortcutAction = { type: 'dictationKeyDown' }
    const auto: WindowShortcutDispatchContext = {
      ...base,
      voice: { enabled: true, dictationMode: 'toggle', dictationHoldToRecord: true }
    }
    const hold: WindowShortcutDispatchContext = {
      ...base,
      voice: { enabled: true, dictationMode: 'hold', dictationHoldToRecord: false }
    }

    expect(
      resolveWindowShortcutDispatch(dictation, {
        ...auto,
        input: { doubleTapModifier: 'Shift' },
        sandboxedFrameFocused: true
      })
    ).toBe('dispatch')
    expect(
      resolveWindowShortcutDispatch(dictation, {
        ...auto,
        input: { doubleTapModifier: 'Shift' },
        sandboxedFrameFocused: true,
        isAutoRepeat: true
      })
    ).toBe('consume')
    expect(
      resolveWindowShortcutDispatch(dictation, {
        ...auto,
        sandboxedFrameFocused: true
      })
    ).toBe('pass')
    expect(
      resolveWindowShortcutDispatch(dictation, {
        ...hold,
        input: { doubleTapModifier: 'Shift' },
        sandboxedFrameFocused: true
      })
    ).toBe('pass')
    expect(
      resolveWindowShortcutDispatch(dictation, {
        ...auto,
        input: { doubleTapModifier: 'Shift' },
        sandboxedFrameFocused: false
      })
    ).toBe('pass')
  })
})
