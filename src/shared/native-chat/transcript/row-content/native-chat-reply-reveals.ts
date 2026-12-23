// Which replies an open transcript is still drawing, and how far each has got.

import type { NativeChatTextReveal } from './native-chat-text-reveal'

/** Per-transcript reveal state: legacy live-row keys repeat across chats. */
export type NativeChatReplyReveals = {
  /** Tail replies first seen while the transcript was open; exclude history already written before opening. */
  begun: Set<string>
  /** How much of a row was drawn when it left the window, so returning does not replay it. */
  drawn: Map<string, NativeChatTextReveal>
}

export type NativeChatReplyRevealTracker = {
  reveals: NativeChatReplyReveals
  rowKeys: readonly string[]
  loadedMessageIds: ReadonlySet<string> | null
  known: Set<string>
  heldDrawnCount?: number
}

export function createNativeChatReplyRevealTracker(): NativeChatReplyRevealTracker {
  return {
    reveals: { begun: new Set(), drawn: new Map() },
    rowKeys: [],
    loadedMessageIds: null,
    known: new Set()
  }
}

/** A tracker held for one transcript scope, replaced when a reused surface shows another one. */
export type ScopedNativeChatReplyRevealTracker = {
  scopeKey: string
  tracker: NativeChatReplyRevealTracker
}

export function createScopedNativeChatReplyRevealTracker(
  scopeKey: string
): ScopedNativeChatReplyRevealTracker {
  return { scopeKey, tracker: createNativeChatReplyRevealTracker() }
}

/** Starts fresh when the scope changes, so another transcript's rows cannot begin this one's tail. */
export function nativeChatReplyRevealTrackerFor(
  held: ScopedNativeChatReplyRevealTracker,
  scopeKey: string
): NativeChatReplyRevealTracker {
  if (held.scopeKey !== scopeKey) {
    held.scopeKey = scopeKey
    held.tracker = createNativeChatReplyRevealTracker()
  }
  return held.tracker
}

/** Update once per row/message change during render so first paint sees correct reveal state; idempotent. */
export function trackNativeChatReplyRows(
  state: NativeChatReplyRevealTracker,
  rowKeys: readonly string[],
  // Null means the loaded IDs match the row keys exactly.
  loadedMessageIds: ReadonlySet<string> | null,
  heldDrawnCount = 0
): NativeChatReplyReveals {
  const caughtUp = state.heldDrawnCount !== undefined && state.heldDrawnCount !== heldDrawnCount
  if (state.rowKeys !== rowKeys || state.loadedMessageIds !== loadedMessageIds || caughtUp) {
    const lastKey = rowKeys.at(-1)
    const { begun, drawn } = state.reveals
    const loaded = loadedMessageIds ?? new Set(rowKeys)
    // Progress belongs to the row that made it: a later row carrying the key starts its own.
    // A reply can be both begun and drawn. Build an index only for more than two lookups.
    const present =
      loadedMessageIds === null ? loaded : begun.size + drawn.size > 2 ? new Set(rowKeys) : null
    for (const key of begun) {
      if (present ? !present.has(key) : !rowKeys.includes(key)) {
        begun.delete(key)
      }
    }
    for (const key of drawn.keys()) {
      if (present ? !present.has(key) : !rowKeys.includes(key)) {
        drawn.delete(key)
      }
    }
    // Remember loaded rows across section collapse/reopen so returning history cannot begin a new reveal.
    // Rows arriving on a held-drawn catch-up pass also start fully shown instead of pacing from char 0.
    if (!caughtUp && lastKey !== undefined && !state.known.has(lastKey) && state.known.size > 0) {
      begun.add(lastKey)
    }
    // Only message rows reveal, and only loaded ones can return, so nothing else is kept.
    for (const key of state.known) {
      if (!loaded.has(key)) {
        state.known.delete(key)
      }
    }
    for (const key of rowKeys) {
      state.known.add(key)
    }
    state.rowKeys = rowKeys
    state.loadedMessageIds = loadedMessageIds
    state.heldDrawnCount = heldDrawnCount
  } else if (state.heldDrawnCount === undefined) {
    state.heldDrawnCount = heldDrawnCount
  }
  return state.reveals
}

/** Keeps only `key`'s reveal, for an owner that draws one block at a time, so blocks it has moved
 *  past are released. */
export function keepOnlyNativeChatReveal(
  reveals: NativeChatReplyReveals,
  key: string | undefined
): NativeChatReplyReveals {
  for (const held of [...reveals.begun, ...reveals.drawn.keys()]) {
    if (held !== key) {
      reveals.begun.delete(held)
      reveals.drawn.delete(held)
    }
  }
  return reveals
}
