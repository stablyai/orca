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
  it('only previews when the chord modifier targets the prompt editor, never toolbar buttons', () => {
    const { root, editor, toolbarButton } = createComposerDom()
    const rootRef = { current: root }
    const steerHead = vi.fn(() => true)
    const sendAlternate = vi.fn()

    const { result } = renderHook(() =>
      useSteerChordPreview(
        rootRef,
        { alternateSend: 'queue', hasDraft: false, chordSteersHead: true },
        steerHead,
        sendAlternate,
        false,
        'Meta'
      )
    )

    // Holding Cmd while a toolbar button has focus must never yield a preview.
    act(() => {
      toolbarButton.dispatchEvent(keyEvent('keydown', { key: 'Meta', metaKey: true }))
    })
    act(() => {
      vi.advanceTimersByTime(NATIVE_CHAT_STEER_CHORD_HOLD_MS + 50)
    })
    expect(result.current.preview).toBeNull()

    // Holding Cmd in the prompt editor previews after the hold delay.
    act(() => {
      editor.dispatchEvent(keyEvent('keydown', { key: 'Meta', metaKey: true }))
    })
    act(() => {
      vi.advanceTimersByTime(NATIVE_CHAT_STEER_CHORD_HOLD_MS)
    })
    expect(result.current.preview).toBe('steer-queued')

    // A keydown targeted at a non-field control releases the active preview.
    act(() => {
      toolbarButton.dispatchEvent(keyEvent('keydown', { key: 'Meta', metaKey: true }))
    })
    expect(result.current.preview).toBeNull()
  })

  it('tracks spent across Enter and composition-reset blur, and clears on keyup, focusout, blur, hidden, and fresh press', () => {
    const { root, editor, toolbarButton } = createComposerDom()
    const rootRef = { current: root }
    const steerHead = vi.fn(() => true)
    const sendAlternate = vi.fn()

    const { result, unmount } = renderHook(() =>
      useSteerChordPreview(
        rootRef,
        { alternateSend: 'queue', hasDraft: false, chordSteersHead: true },
        steerHead,
        sendAlternate,
        false,
        'Meta'
      )
    )

    const hold = result.current.hold
    expect(hold.spent()).toBe(false)

    // Spend survives Enter (which hides the preview), repeat modifier keydown, and a composition-reset blur.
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
    })
    expect(result.current.preview).toBeNull()
    expect(hold.spent()).toBe(true)

    act(() => {
      editor.dispatchEvent(keyEvent('keydown', { key: 'Meta', metaKey: true, repeat: true }))
    })
    expect(hold.spent()).toBe(true)

    // Synthetic composition-reset blur must not end the hold.
    act(() => {
      editor.setAttribute('data-native-chat-composition-reset', 'true')
      editor.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
      editor.removeAttribute('data-native-chat-composition-reset')
    })
    expect(hold.spent()).toBe(true)

    // Toolbar keyup does not clear the field's spent state; field keyup does.
    act(() => {
      toolbarButton.dispatchEvent(keyEvent('keyup', { key: 'Meta' }))
    })
    expect(hold.spent()).toBe(true)

    act(() => {
      editor.dispatchEvent(keyEvent('keyup', { key: 'Meta' }))
    })
    expect(hold.spent()).toBe(false)

    // Real field focusout clears spent.
    act(() => {
      hold.spend()
      editor.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    })
    expect(hold.spent()).toBe(false)

    // Window blur clears spent even when preview was already hidden by Enter (Cmd+Tab case).
    act(() => {
      hold.spend()
      editor.dispatchEvent(keyEvent('keydown', { key: 'Enter', metaKey: true }))
      window.dispatchEvent(new Event('blur'))
    })
    expect(hold.spent()).toBe(false)

    // Document hidden clears spent.
    const hiddenSpy = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    act(() => {
      hold.spend()
      document.dispatchEvent(new Event('visibilitychange'))
    })
    hiddenSpy.mockRestore()
    expect(hold.spent()).toBe(false)

    // Fresh non-repeat chord modifier press in the field clears spent.
    act(() => {
      hold.spend()
      editor.dispatchEvent(keyEvent('keydown', { key: 'Meta', metaKey: true, repeat: false }))
    })
    expect(hold.spent()).toBe(false)

    // Effect cleanup clears spent.
    act(() => {
      hold.spend()
    })
    expect(hold.spent()).toBe(true)
    unmount()
    expect(hold.spent()).toBe(false)
  })
})
