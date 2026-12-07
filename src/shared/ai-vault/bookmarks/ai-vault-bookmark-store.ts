// The client-side bookmark list shared by the desktop renderer and the mobile app; no DOM or React here.
import {
  aiVaultBookmarkKey,
  mutateAiVaultBookmarkState,
  normalizeAiVaultBookmarkState,
  type AiVaultBookmark,
  type AiVaultBookmarkMutation,
  type AiVaultBookmarkRef,
  type AiVaultBookmarkState
} from './ai-vault-bookmarks'

/**
 * The host that keeps the list: the desktop over IPC, or a paired client's host over RPC. Replies
 * are the host's raw list; the store normalizes them, so a newer host's extra fields never break it.
 */
export type AiVaultBookmarkBackend = {
  read: () => Promise<unknown>
  mutate: (mutation: AiVaultBookmarkMutation) => Promise<unknown>
  /** Whether a failed call means the host predates bookmarks, rather than a passing outage. */
  isUnsupported: (error: unknown) => boolean
  /** Names the host now answering; a different host starts from an empty list. */
  hostKey?: () => string
  /**
   * Hands over the host's list whenever it may have changed, e.g. another client's edit. `onStale`
   * says it may have changed without a list to hand over, so the store reads it again.
   */
  subscribe?: (onState: (state: unknown) => void, onStale: () => void) => () => void
}

/**
 * `error`: the first read failed for a passing reason, so clients offer a retry.
 * `unavailable`: the host is too old to keep bookmarks, so clients hide the controls.
 */
export type AiVaultBookmarkStatus = 'idle' | 'loading' | 'ready' | 'error' | 'unavailable'

export type AiVaultBookmarkSnapshot = {
  status: AiVaultBookmarkStatus
  bookmarks: readonly AiVaultBookmark[]
  keys: ReadonlySet<string>
}

export type AiVaultBookmarkStore = {
  subscribe: (listener: () => void) => () => void
  getSnapshot: () => AiVaultBookmarkSnapshot
  refresh: () => Promise<void>
  /** `note` on an add restores a removed bookmark's note, as Undo does. */
  setBookmarked: (
    session: AiVaultBookmarkRef & { cwd?: string | null; note?: string },
    bookmarked: boolean
  ) => Promise<void>
  /** Sets or, with an empty note, clears the note on a bookmarked session. */
  setNote: (session: AiVaultBookmarkRef, note: string) => Promise<void>
}

const EMPTY: AiVaultBookmarkState = { bookmarks: [] }

function snapshotOf(
  status: AiVaultBookmarkStatus,
  state: AiVaultBookmarkState
): AiVaultBookmarkSnapshot {
  return {
    status,
    bookmarks: state.bookmarks,
    keys: new Set(state.bookmarks.map((bookmark) => aiVaultBookmarkKey(bookmark)))
  }
}

// Shown while another host's list is still in the store, before the new host has answered.
const HOST_CHANGED = snapshotOf('idle', EMPTY)

function sameBookmarks(a: readonly AiVaultBookmark[], b: readonly AiVaultBookmark[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (bookmark, index) =>
        aiVaultBookmarkKey(bookmark) === aiVaultBookmarkKey(b[index]) &&
        bookmark.cwd === b[index].cwd &&
        bookmark.bookmarkedAt === b[index].bookmarkedAt &&
        bookmark.note === b[index].note
    )
  )
}

/** Applies a change if it still fits: one that no longer does is refused by the host anyway. */
function applyIfFits(state: AiVaultBookmarkState, mutation: AiVaultBookmarkMutation) {
  try {
    return mutateAiVaultBookmarkState(state, mutation)
  } catch {
    return state
  }
}

/** `acked`: the acknowledgement count when the host answered it, or null while it hasn't. */
type LocalChange = { mutation: AiVaultBookmarkMutation; acked: number | null }

/**
 * Shows the host's last confirmed list with this client's own changes on top. A change applies
 * the same way to a list that already has it, so any newer host list can take the place of the
 * confirmed one. Every confirmed list bumps `generation`; a read or reply that started before a
 * newer list arrived is dropped. A change the host has acknowledged stays on top until a read that
 * started after the acknowledgement replaces it, and the store reads again once its writes settle.
 */
export function createAiVaultBookmarkStore(
  backend: AiVaultBookmarkBackend | null
): AiVaultBookmarkStore {
  let status: AiVaultBookmarkStatus = backend ? 'idle' : 'unavailable'
  let confirmed: AiVaultBookmarkState = EMPTY
  let host = backend?.hostKey?.()
  let generation = 0
  const changes: LocalChange[] = []
  let acks = 0
  let reconcileWhenSettled = false
  let reading: {
    host: string | undefined
    generation: number
    acks: number
    done: Promise<void>
  } | null = null
  let snapshot = snapshotOf(status, confirmed)
  const listeners = new Set<() => void>()
  let unsubscribeBackend: (() => void) | null = null

  const currentHost = (): string | undefined => backend?.hostKey?.()

  const publish = (): void => {
    const shown = changes.reduce((state, change) => applyIfFits(state, change.mutation), confirmed)
    if (status === snapshot.status && sameBookmarks(shown.bookmarks, snapshot.bookmarks)) {
      return
    }
    snapshot = snapshotOf(status, shown)
    for (const listener of listeners) {
      listener()
    }
  }

  /** `readAfterAcks`: a read that began after that many acknowledgements, which it therefore holds. */
  const confirm = (state: unknown, readAfterAcks?: number): void => {
    confirmed = normalizeAiVaultBookmarkState(state)
    status = 'ready'
    generation += 1
    if (readAfterAcks !== undefined) {
      // The host applies changes in the order they were sent, so a covered change also covers
      // every change sent before it, answered or not.
      const covered = changes.findLastIndex(
        (change) => change.acked !== null && change.acked <= readAfterAcks
      )
      changes.splice(0, covered + 1)
    }
    publish()
  }

  // Another host's list, and changes sent to it, are not this host's.
  const adoptCurrentHost = (): void => {
    const next = currentHost()
    if (next === host) {
      return
    }
    host = next
    confirmed = EMPTY
    status = 'idle'
    changes.length = 0
    reconcileWhenSettled = false
    generation += 1
    publish()
  }

  const read = async (
    readHost: string | undefined,
    startedAt: number,
    startedAcks: number
  ): Promise<void> => {
    if (status === 'idle' || status === 'error') {
      status = 'loading'
      publish()
    }
    try {
      const state = await backend!.read()
      if (currentHost() !== readHost) {
        void refresh()
      } else if (generation === startedAt) {
        confirm(state, startedAcks)
      } else if (changes.some((change) => change.acked !== null)) {
        // A newer list made this read stale before it could retire answered changes: read again.
        void refresh()
      }
    } catch (error) {
      if (currentHost() !== readHost || generation !== startedAt) {
        return
      }
      if (backend!.isUnsupported(error)) {
        confirmed = EMPTY
        status = 'unavailable'
        changes.length = 0
        publish()
      } else if (status === 'loading') {
        // A passing outage: keep any list already shown, else offer a retry.
        status = 'error'
        publish()
      }
    }
  }

  // One read per host, list and acknowledgement: the panel opening and its first subscriber both
  // ask for one, but a read begun before an acknowledgement can't stand in for one after it.
  const refresh = (): Promise<void> => {
    if (!backend) {
      return Promise.resolve()
    }
    adoptCurrentHost()
    if (
      !reading ||
      reading.host !== host ||
      reading.generation !== generation ||
      reading.acks !== acks
    ) {
      const current = { host, generation, acks, done: Promise.resolve() }
      current.done = read(host, generation, acks).finally(() => {
        if (reading === current) {
          reading = null
        }
      })
      reading = current
    }
    return reading.done
  }

  const applyPushed = (state: unknown): void => {
    if (status === 'ready' && currentHost() === host) {
      confirm(state)
    }
  }

  const writable = () => backend !== null && status === 'ready' && currentHost() === host

  /** Shows the change at once; a refused change drops out, leaving the host's list. */
  const send = async (mutation: AiVaultBookmarkMutation): Promise<void> => {
    if (!backend) {
      return
    }
    // Throws at the cap before anything is sent or shown.
    mutateAiVaultBookmarkState(snapshot, mutation)
    const writeHost = host
    const startedAt = generation
    const change: LocalChange = { mutation, acked: null }
    changes.push(change)
    publish()
    try {
      const state = await backend.mutate(mutation)
      const index = changes.indexOf(change)
      if (currentHost() !== writeHost || index === -1) {
        return
      }
      if (generation === startedAt) {
        // The host applies changes in the order they were sent, so this reply holds the earlier ones too.
        changes.splice(0, index + 1)
        confirm(state)
      } else {
        // A newer list arrived first, so this reply may predate it: keep the change shown.
        acks += 1
        change.acked = acks
        reconcileWhenSettled = true
      }
    } catch (error) {
      const index = changes.indexOf(change)
      if (currentHost() === writeHost && backend.isUnsupported(error)) {
        // A host that refuses the methods keeps no bookmarks, even after a successful read.
        confirmed = EMPTY
        status = 'unavailable'
        changes.length = 0
        publish()
      } else if (currentHost() === writeHost && index !== -1) {
        changes.splice(index, 1)
        reconcileWhenSettled = true
        publish()
      }
      throw error
    } finally {
      const settled = changes.every((pending) => pending.acked !== null)
      if (settled && reconcileWhenSettled && currentHost() === writeHost) {
        reconcileWhenSettled = false
        void refresh()
      }
    }
  }

  return {
    subscribe: (listener) => {
      listeners.add(listener)
      if (listeners.size === 1 && backend) {
        unsubscribeBackend =
          backend.subscribe?.(applyPushed, () => {
            void refresh()
          }) ?? null
        void refresh()
      }
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) {
          unsubscribeBackend?.()
          unsubscribeBackend = null
        }
      }
    },
    getSnapshot: () => (currentHost() === host ? snapshot : HOST_CHANGED),
    refresh,
    setBookmarked: async (session, bookmarked) => {
      if (!writable() || snapshot.keys.has(aiVaultBookmarkKey(session)) === bookmarked) {
        return
      }
      const note = session.note?.trim()
      await send(
        bookmarked
          ? {
              kind: 'add',
              bookmark: {
                agent: session.agent,
                sessionId: session.sessionId,
                cwd: session.cwd || null,
                ...(note ? { note } : {})
              }
            }
          : { kind: 'remove', agent: session.agent, sessionId: session.sessionId }
      )
    },
    setNote: async (session, note) => {
      const key = aiVaultBookmarkKey(session)
      const current = snapshot.bookmarks.find((bookmark) => aiVaultBookmarkKey(bookmark) === key)
      const next = note.trim() || null
      if (!writable() || !current || (current.note ?? null) === next) {
        return
      }
      await send({ kind: 'note', agent: session.agent, sessionId: session.sessionId, note: next })
    }
  }
}
