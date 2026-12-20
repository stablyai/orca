// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { useEffect, useRef, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createNativeChatSteerChordPreviewHook,
  NATIVE_CHAT_STEER_CHORD_HOLD_MS
} from './use-native-chat-steer-chord-preview'

const useSteerChordPreview = createNativeChatSteerChordPreviewHook({
  useEffect,
  useRef,
  useState
})

function createComposerDom() {
  const root = document.createElement('div')
  const editor = document.createElement('div')
  editor.setAttribute('data-native-chat-prompt-editor', 'true')
  editor.tabIndex = 0
  const toolbarButton = document.createElement('button')
  root.append(editor, toolbarButton)
  document.body.append(root)
  return { root, editor, toolbarButton }
}

function keyEvent(type: 'keydown' | 'keyup', init: KeyboardEventInit) {
  return new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
})

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('createNativeChatSteerChordPreviewHook', () => {
  it('scopes preview to the prompt editor and avoids re-renders when idle while still clearing spent', () => {
    const { root, editor, toolbarButton } = createComposerDom()
    const rootRef = { current: root }
    const steerHead = vi.fn(() => true)
    const sendAlternate = vi.fn()
    let renders = 0

    const initialProps: { enabled: boolean; chordKey: 'Meta' | 'Control' } = {
      enabled: false,
      chordKey: 'Meta'
    }
    const { result, rerender } = renderHook(
      ({ enabled, chordKey }: { enabled: boolean; chordKey: 'Meta' | 'Control' }) => {
        renders += 1
        return useSteerChordPreview(
          rootRef,
          {
            alternateSend: enabled ? 'queue' : undefined,
            hasDraft: false,
            chordSteersHead: enabled
          },
          enabled ? steerHead : undefined,
          sendAlternate,
          false,
          chordKey
        )
      },
      { initialProps }
    )

    // Idle composer: Meta/Control chords trigger 0 extra re-renders, while spent still clears unconditionally.
    const idleRenders = renders
    act(() => {
      result.current.hold.spend()
      editor.dispatchEvent(keyEvent('keydown', { key: 'Meta', metaKey: true }))
    })
    act(() => {
      vi.advanceTimersByTime(NATIVE_CHAT_STEER_CHORD_HOLD_MS + 50)
    })
    act(() => {
      editor.dispatchEvent(keyEvent('keydown', { key: 'c', metaKey: true }))
    })
    act(() => {
      editor.dispatchEvent(keyEvent('keyup', { key: 'Meta' }))
    })
    expect(result.current.hold.spent()).toBe(false)
    expect(result.current.preview).toBeNull()
    expect(renders).toBe(idleRenders)

    rerender({ enabled: false, chordKey: 'Control' })
    const idleCtrlRenders = renders
    act(() => {
      result.current.hold.spend()
      editor.dispatchEvent(keyEvent('keydown', { key: 'Control', ctrlKey: true }))
    })
    act(() => {
      vi.advanceTimersByTime(NATIVE_CHAT_STEER_CHORD_HOLD_MS + 50)
    })
    act(() => {
      editor.dispatchEvent(keyEvent('keyup', { key: 'Control' }))
    })
    expect(result.current.hold.spent()).toBe(false)
    expect(renders).toBe(idleCtrlRenders)

    // Enabled composer: toolbar never previews; prompt editor previews; non-editor keydown releases.
    rerender({ enabled: true, chordKey: 'Meta' })
    act(() => {
      toolbarButton.dispatchEvent(keyEvent('keydown', { key: 'Meta', metaKey: true }))
    })
    act(() => {
      vi.advanceTimersByTime(NATIVE_CHAT_STEER_CHORD_HOLD_MS + 50)
    })
    expect(result.current.preview).toBeNull()

    act(() => {
      editor.dispatchEvent(keyEvent('keydown', { key: 'Meta', metaKey: true }))
    })
    act(() => {
      vi.advanceTimersByTime(NATIVE_CHAT_STEER_CHORD_HOLD_MS)
    })
    expect(result.current.preview).toBe('steer-queued')

    act(() => {
      toolbarButton.dispatchEvent(keyEvent('keydown', { key: 'Meta', metaKey: true }))
    })
    expect(result.current.preview).toBeNull()

    // Disabling while held clears preview and returns to 0 extra re-renders on subsequent presses.
    act(() => {
      editor.dispatchEvent(keyEvent('keydown', { key: 'Meta', metaKey: true }))
    })
    act(() => {
      vi.advanceTimersByTime(NATIVE_CHAT_STEER_CHORD_HOLD_MS)
    })
    expect(result.current.preview).toBe('steer-queued')
    rerender({ enabled: false, chordKey: 'Meta' })
    expect(result.current.preview).toBeNull()
    const rendersAfterDisable = renders
    act(() => {
      editor.dispatchEvent(keyEvent('keydown', { key: 'Meta', metaKey: true }))
    })
    act(() => {
      vi.advanceTimersByTime(NATIVE_CHAT_STEER_CHORD_HOLD_MS + 50)
    })
    act(() => {
      editor.dispatchEvent(keyEvent('keyup', { key: 'Meta' }))
    })
    expect(renders).toBe(rendersAfterDisable)
  })

  it('preserves spent across Enter and composition-reset blur, and clears it on every hold-ending boundary', () => {
    const { root, editor, toolbarButton } = createComposerDom()
    const rootRef = { current: root }

    const { result, unmount } = renderHook(() =>
      useSteerChordPreview(
        rootRef,
        { alternateSend: 'queue', hasDraft: false, chordSteersHead: true },
        () => true,
        () => {},
        false,
        'Meta'
      )
    )

    const { hold } = result.current
    const spend = () =>
      act(() => {
        hold.spend()
      })

    // Survives Enter (which hides preview), repeat modifier, composition-reset blur, and toolbar keyup.
    act(() => {
      editor.dispatchEvent(keyEvent('keydown', { key: 'Meta', metaKey: true }))
    })
    act(() => {
      vi.advanceTimersByTime(NATIVE_CHAT_STEER_CHORD_HOLD_MS)
    })
    expect(result.current.preview).toBe('steer-queued')

    act(() => {
      hold.spend()
      editor.dispatchEvent(keyEvent('keydown', { key: 'Enter', metaKey: true }))
      editor.dispatchEvent(keyEvent('keydown', { key: 'Meta', metaKey: true, repeat: true }))
      editor.setAttribute('data-native-chat-composition-reset', 'true')
      editor.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
      editor.removeAttribute('data-native-chat-composition-reset')
      toolbarButton.dispatchEvent(keyEvent('keyup', { key: 'Meta' }))
    })
    expect(result.current.preview).toBeNull()
    expect(hold.spent()).toBe(true)

    // Clears on field keyup, real field focusout, window blur, document hidden, fresh press, and unmount.
    const boundaries: (() => void)[] = [
      () => editor.dispatchEvent(keyEvent('keyup', { key: 'Meta' })),
      () => editor.dispatchEvent(new FocusEvent('focusout', { bubbles: true })),
      () => {
        editor.dispatchEvent(keyEvent('keydown', { key: 'Enter', metaKey: true }))
        window.dispatchEvent(new Event('blur'))
      },
      () => {
        const hiddenSpy = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
        document.dispatchEvent(new Event('visibilitychange'))
        hiddenSpy.mockRestore()
      },
      () => editor.dispatchEvent(keyEvent('keydown', { key: 'Meta', metaKey: true, repeat: false }))
    ]
    for (const endHold of boundaries) {
      spend()
      expect(hold.spent()).toBe(true)
      act(endHold)
      expect(hold.spent()).toBe(false)
    }

    spend()
    expect(hold.spent()).toBe(true)
    unmount()
    expect(hold.spent()).toBe(false)
  })

  it('spends the hold and ends the preview when the previewed Queue is clicked, but not Steer', () => {
    const { root, editor } = createComposerDom()
    const rootRef = { current: root }
    const sendAlternate = vi.fn()
    const steerHead = vi.fn(() => true)
    const initialProps: { alternateSend: 'queue' | 'steer'; hasDraft: boolean } = {
      alternateSend: 'queue',
      hasDraft: true
    }
    const { result, rerender } = renderHook(
      ({ alternateSend, hasDraft }: { alternateSend: 'queue' | 'steer'; hasDraft: boolean }) =>
        useSteerChordPreview(
          rootRef,
          { alternateSend, hasDraft, chordSteersHead: !hasDraft },
          steerHead,
          sendAlternate,
          false,
          'Meta'
        ),
      { initialProps }
    )
    act(() => {
      editor.dispatchEvent(keyEvent('keydown', { key: 'Meta', metaKey: true }))
    })
    act(() => {
      vi.advanceTimersByTime(NATIVE_CHAT_STEER_CHORD_HOLD_MS)
    })
    expect(result.current.preview).toBe('queue')
    act(() => result.current.runPreview())
    rerender({ alternateSend: 'queue', hasDraft: false })
    expect(sendAlternate).toHaveBeenCalledTimes(1)
    expect(result.current.preview).toBeNull()
    expect(result.current.hold.spent()).toBe(true)
    // Cmd+Enter on the emptied draft while the same hold continues must not steer.
    act(() => {
      editor.dispatchEvent(keyEvent('keydown', { key: 'Meta', metaKey: true, repeat: true }))
    })
    act(() => {
      vi.advanceTimersByTime(NATIVE_CHAT_STEER_CHORD_HOLD_MS)
    })
    expect(result.current.preview).toBeNull()
    act(() => result.current.runPreview())
    expect(steerHead).not.toHaveBeenCalled()

    act(() => {
      editor.dispatchEvent(keyEvent('keyup', { key: 'Meta' }))
      editor.dispatchEvent(keyEvent('keydown', { key: 'Meta', metaKey: true }))
    })
    act(() => {
      vi.advanceTimersByTime(NATIVE_CHAT_STEER_CHORD_HOLD_MS)
    })
    expect(result.current.preview).toBe('steer-queued')

    rerender({ alternateSend: 'steer', hasDraft: true })
    expect(result.current.preview).toBe('steer')
    act(() => result.current.runPreview())
    expect(result.current.hold.spent()).toBe(false)
  })

  it('requires both primary modifier and Shift when chordShift is enabled, and releases on either keyup', () => {
    const { root, editor } = createComposerDom()
    const rootRef = { current: root }
    const { result } = renderHook(() =>
      useSteerChordPreview(
        rootRef,
        { alternateSend: 'queue', hasDraft: true, chordSteersHead: true },
        () => true,
        () => {},
        false,
        'Meta',
        true
      )
    )

    // Holding Meta alone does not preview when Mod+Enter is the normal send key.
    act(() => {
      editor.dispatchEvent(keyEvent('keydown', { key: 'Meta', metaKey: true }))
    })
    act(() => {
      vi.advanceTimersByTime(NATIVE_CHAT_STEER_CHORD_HOLD_MS + 50)
    })
    expect(result.current.preview).toBeNull()

    // Adding Shift arms the Mod+Shift preview; releasing Shift clears it.
    act(() => {
      editor.dispatchEvent(keyEvent('keydown', { key: 'Shift', metaKey: true, shiftKey: true }))
    })
    act(() => {
      vi.advanceTimersByTime(NATIVE_CHAT_STEER_CHORD_HOLD_MS)
    })
    expect(result.current.preview).toBe('queue')

    act(() => {
      editor.dispatchEvent(keyEvent('keyup', { key: 'Shift', metaKey: true }))
    })
    expect(result.current.preview).toBeNull()

    // Pressing Shift first and then Meta also arms the preview.
    act(() => {
      editor.dispatchEvent(keyEvent('keydown', { key: 'Shift', shiftKey: true }))
      editor.dispatchEvent(keyEvent('keydown', { key: 'Meta', metaKey: true, shiftKey: true }))
    })
    act(() => {
      vi.advanceTimersByTime(NATIVE_CHAT_STEER_CHORD_HOLD_MS)
    })
    expect(result.current.preview).toBe('queue')
  })

  it('previews steer-queued in chordShift mode when idle with a draft and a queued head card', () => {
    const { root, editor } = createComposerDom()
    const rootRef = { current: root }
    const steerHead = vi.fn(() => true)
    const sendAlternate = vi.fn()
    const { result } = renderHook(() =>
      useSteerChordPreview(
        rootRef,
        { alternateSend: undefined, hasDraft: true, chordSteersHead: false },
        steerHead,
        sendAlternate,
        false,
        'Meta',
        true
      )
    )

    act(() => {
      editor.dispatchEvent(keyEvent('keydown', { key: 'Meta', metaKey: true }))
      editor.dispatchEvent(keyEvent('keydown', { key: 'Shift', metaKey: true, shiftKey: true }))
    })
    act(() => {
      vi.advanceTimersByTime(NATIVE_CHAT_STEER_CHORD_HOLD_MS)
    })
    expect(result.current.preview).toBe('steer-queued')

    act(() => result.current.runPreview())
    expect(steerHead).toHaveBeenCalledTimes(1)
    expect(sendAlternate).not.toHaveBeenCalled()
  })
})
