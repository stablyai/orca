import { describe, expect, it } from 'vitest'
import {
  NATIVE_CHAT_ESCAPE_CONFIRM_MS,
  decideNativeChatEscapeStop,
  nativeChatEscapeStopBehavior
} from './native-chat-escape-stop'

describe('nativeChatEscapeStopBehavior', () => {
  it('defaults unset and invalid values to single-press stop', () => {
    expect(nativeChatEscapeStopBehavior(undefined)).toBe('stop')
    expect(nativeChatEscapeStopBehavior({})).toBe('stop')
    expect(nativeChatEscapeStopBehavior({ nativeChatEscapeToStop: 'unknown' })).toBe('stop')
    expect(nativeChatEscapeStopBehavior({ nativeChatEscapeToStop: 'confirm' })).toBe('confirm')
    expect(nativeChatEscapeStopBehavior({ nativeChatEscapeToStop: 'ignore' })).toBe('ignore')
  })
})

describe('decideNativeChatEscapeStop', () => {
  const base = {
    repeated: false,
    needsConfirmation: true,
    pending: null,
    scopeKey: 'pane-1',
    draft: 'hello',
    now: 1_000
  }

  it('interrupts immediately in stop mode except on held repeat', () => {
    expect(decideNativeChatEscapeStop({ ...base, behavior: 'stop' })).toEqual({
      action: 'interrupt',
      pending: null
    })
    expect(decideNativeChatEscapeStop({ ...base, behavior: 'stop', repeated: true })).toEqual({
      action: 'ignore',
      pending: null
    })
  })

  it('never interrupts in ignore mode', () => {
    expect(decideNativeChatEscapeStop({ ...base, behavior: 'ignore' })).toEqual({
      action: 'ignore',
      pending: null
    })
    expect(
      decideNativeChatEscapeStop({ ...base, behavior: 'ignore', needsConfirmation: false })
    ).toEqual({
      action: 'ignore',
      pending: null
    })
  })

  it('requires a second distinct press within the confirmation window in confirm mode', () => {
    const first = decideNativeChatEscapeStop({ ...base, behavior: 'confirm', now: 1_000 })
    expect(first).toEqual({
      action: 'arm',
      pending: { scopeKey: 'pane-1', draft: 'hello', at: 1_000 }
    })

    const held = decideNativeChatEscapeStop({
      ...base,
      behavior: 'confirm',
      repeated: true,
      pending: first.pending,
      now: 1_200
    })
    expect(held).toEqual({ action: 'ignore', pending: null })

    const afterHeld = decideNativeChatEscapeStop({
      ...base,
      behavior: 'confirm',
      pending: held.pending,
      now: 1_500
    })
    expect(afterHeld).toEqual({
      action: 'arm',
      pending: { scopeKey: 'pane-1', draft: 'hello', at: 1_500 }
    })

    const expired = decideNativeChatEscapeStop({
      ...base,
      behavior: 'confirm',
      pending: first.pending,
      now: 1_000 + NATIVE_CHAT_ESCAPE_CONFIRM_MS + 1
    })
    expect(expired).toEqual({
      action: 'arm',
      pending: { scopeKey: 'pane-1', draft: 'hello', at: 1_000 + NATIVE_CHAT_ESCAPE_CONFIRM_MS + 1 }
    })

    const changedDraft = decideNativeChatEscapeStop({
      ...base,
      behavior: 'confirm',
      draft: 'edited',
      pending: first.pending,
      now: 1_500
    })
    expect(changedDraft).toEqual({
      action: 'arm',
      pending: { scopeKey: 'pane-1', draft: 'edited', at: 1_500 }
    })

    const changedScope = decideNativeChatEscapeStop({
      ...base,
      behavior: 'confirm',
      scopeKey: 'pane-2',
      pending: first.pending,
      now: 1_500
    })
    expect(changedScope).toEqual({
      action: 'arm',
      pending: { scopeKey: 'pane-2', draft: 'hello', at: 1_500 }
    })

    const confirmed = decideNativeChatEscapeStop({
      ...base,
      behavior: 'confirm',
      pending: first.pending,
      now: 1_000 + NATIVE_CHAT_ESCAPE_CONFIRM_MS
    })
    expect(confirmed).toEqual({ action: 'interrupt', pending: null })
  })

  it('does not arm confirmation when nothing is running or pending', () => {
    expect(
      decideNativeChatEscapeStop({ ...base, behavior: 'confirm', needsConfirmation: false })
    ).toEqual({
      action: 'interrupt',
      pending: null
    })
  })
})
